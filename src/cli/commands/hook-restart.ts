import { mayWeekStopHold } from '../../budget/team-week-file.ts';
import { isEffortLevel, type EffortLevel, type KitConfig } from '../../config/types.ts';
import { ENV, type TeamPaths } from '../../core/home.ts';
import type { HookEvent } from '../../ports/host/index.ts';
import { CARRY_TAIL_BYTES, carryOf, type CarriedCron } from '../../refresh/carry.ts';
import { noticeOf, type NoticeDecision, type StopContext } from '../../refresh/decide.ts';
import type { SessionLookup } from '../../open/session-processes.ts';
import { restartStillActs, type RestartResult } from '../../refresh/restart.ts';
import type { ParkedRestart, RestartRequest, RestartTab } from '../../refresh/state.ts';
import type { RefreshStore } from '../../refresh/store.ts';
import type { Task } from '../../register/fold.ts';
import { BLOCKER_PRIORITY_ID } from '../../register/model.ts';
import { parkRulesOf } from '../../register/park.ts';
import type { TasksElsewhere } from '../../register/tree.ts';
import { startableTasks } from '../../wake/day-start.ts';
import { COLD_WAKE_W, effectivePriority, HELD_PRIORITY, isAwake, wakeRestOf } from '../../wake/decide.ts';
import { isExemptFromRest, restExemptionOf } from '../../wake/exempt.ts';
import { startableUnderGate } from '../../wake/start-gate.ts';
import { identityOf, isCheckedWhileIdle, transcriptsIfKept } from '../host.ts';
import { teamZone } from '../kit.ts';
import { isForkedWorker, isHandedOffJob, liveRunOf } from '../live-run.ts';
import type { CliRuntime } from '../runtime.ts';
import { readStartGate } from '../start-gate.ts';
import { hostSessionLookup } from '../session-process.ts';
import { teamRegister } from '../team-register.ts';
import { budgetFactsOf, type BudgetScope } from './hook-budget.ts';

/** What the automatic restart needs from the turn end's hook event and environment. */
export interface RestartTarget {
  readonly hostSession: string;
  readonly transcript: string;
  readonly cwd: string | null;
  /** Where a new tab opens: the folder the host says the session started in, else the session's working folder. */
  readonly project: string;
  /** The effort level the turn ran at; null when the event names none teamrig knows. */
  readonly effort: EffortLevel | null;
}

/** The restart's target; undefined when the event names no session, no transcript or no folder. */
export function restartTargetOf(runtime: CliRuntime, event: Pick<HookEvent, 'session' | 'transcript' | 'cwd' | 'effort'>): RestartTarget | undefined {
  const { session, transcript, cwd, effort } = event;
  const project = identityOf(runtime).projectDir ?? cwd;
  if (session === undefined || transcript === undefined || project === undefined) {
    return undefined;
  }
  return { hostSession: session, transcript, cwd: cwd ?? null, project, effort: isEffortLevel(effort) ? effort : null };
}

/** The session a restart is armed for. */
export interface RestartScope {
  readonly team: string;
  readonly id: string;
  readonly context: StopContext;
  readonly target: RestartTarget;
  /** The session's host process the hook runs under (`hostSessionLookup`), or why it could not be looked up. */
  readonly lookup: SessionLookup;
}

/**
 * Whether the host process `pid` the hook runs under is a fork of session `id`'s conversation outside its tab's
 * process tree (of a team whose sessions are `ids`): the host runs a /clear in such a forked worker
 * (`--fork-session --resume <the tab's session>`). A restart armed there would carry the worker's session and
 * transcript, so the runner would judge quiet on the worker's transcript and post its /clear ask under a session the
 * tab's mod never answers; signalling the worker's pid would end the worker and leave the tab. Nothing is armed or
 * noticed there: the tab's own Stop hook gives the notice and arms its own restart. That relies on the tab ending a
 * turn of its own after the worker's, as it did where this was seen (host version 2.1.322: the worker's /clear ran under
 * `--fork-session --resume <the tab's session>` outside the tab's tree, and the tab's turn then ended in the tab); a
 * tab that ends no turn after it arms no restart at all, which is safer than arming the worker. False for the
 * background job the tab handed its conversation to (`isHandedOffJob`): the job runs the session itself.
 */
export async function forkedOutsideTab(runtime: CliRuntime, paths: Pick<TeamPaths, 'sessions' | 'team'>, ids: readonly string[], id: string, pid: number | undefined): Promise<boolean> {
  if (pid === undefined) {
    return false;
  }
  const look = await liveRunOf(runtime, paths, ids, id, pid);
  // Unknown (T4041) is no fork, as before: no run to compare `pid` with, and a restart left unarmed is the tab's loss.
  if (look.kind !== 'running') {
    return false;
  }
  const live = look.run;
  if (live.tree.has(pid) || (await isHandedOffJob(runtime, live, pid))) {
    return false;
  }
  return isForkedWorker(runtime, live, pid);
}

/** Starts `restart` hidden for the request recorded at `at`, to wait until the session is idle; whether it started. */
async function startRunner(runtime: CliRuntime, team: string, id: string, at: string, project: string): Promise<boolean> {
  const started = await runtime.processes.startHidden('session-restart', {
    command: runtime.self.node,
    args: [runtime.self.script, 'restart', id, '--team', team, '--at', at, '--project', project],
    cwd: project,
    env: runtime.env,
  });
  return started.kind === 'started';
}

/** What a restart keeps of the Stop hook's tab, the process it runs under aside. */
function restartTabOf(runtime: CliRuntime, id: string, target: RestartTarget): RestartTab {
  return { hostSession: target.hostSession, transcript: target.transcript, cwd: target.cwd, supervised: runtime.env[ENV.launched] === id, effort: target.effort };
}

/** What a fresh start finds to do: work it may go on with, work its rest holds back whole, or none it can start. */
export type FollowingWork = 'work' | 'held' | 'none';

/**
 * Whether the session has work it can start now (`startableTasks`, at any priority, less what the WIP rule refuses at
 * its start: T6549) and may go on with (`isHeldBack`): a fresh start carries on with it, while one without would only
 * read its handover and sit idle until a wake, read everything again then (T1383). The rule's gate and the budget are
 * read only when there is work to judge.
 */
export async function workFollows(runtime: CliRuntime, scope: BudgetScope): Promise<FollowingWork> {
  const { config, id } = scope;
  const { paths } = scope.kit;
  const { snapshot, elsewhere } = await teamRegister(runtime, paths, config).snapshotWithElsewhere();
  const tasks = snapshot.state.tasks;
  const now = runtime.clock.now();
  const zone = teamZone(config, runtime);
  const unGated = startableTasks(tasks, elsewhere, id, now, zone, parkRulesOf(config));
  const startable = unGated.length === 0 ? [] : startableUnderGate(unGated, tasks, elsewhere, now, zone, await readStartGate(runtime, paths, config, tasks, now));
  if (startable.length === 0) {
    return 'none';
  }
  return (await isHeldBack(runtime, scope, startable, { tasks, elsewhere })) ? 'held' : 'work';
}

/**
 * Whether the session's rest (its budget's hold, the week's stop, quiet hours: `wakeRestOf`) holds back every one of
 * its `startable` tasks, by the rules that hold a wake (T8399): a fresh start then would spend its turns on work the
 * budget has stopped. No `wake.priority` applies, since it is about waking for work, not about going on with it. The
 * budget is read only when a hold could cut the most urgent task, and one that cannot be read holds nothing, as at a
 * helper's launch.
 */
async function isHeldBack(
  runtime: CliRuntime,
  scope: BudgetScope,
  startable: readonly Task[],
  register: { readonly tasks: ReadonlyMap<string, Task>; readonly elsewhere: TasksElsewhere },
): Promise<boolean> {
  const { budget } = scope.config;
  const now = runtime.clock.now();
  const mostUrgent = Math.min(...startable.map((task) => task.priority));
  if (!budget.enabled || mostUrgent <= BLOCKER_PRIORITY_ID) {
    return false;
  }
  if (mostUrgent <= HELD_PRIORITY && !(await mayWeekStopHold(runtime.files, scope.kit.paths.teamWeek, budget.targetPct, now))) {
    return false;
  }
  const facts = await budgetFactsOf(runtime, scope, undefined).catch(() => undefined);
  const rest = wakeRestOf(facts, budget, now, COLD_WAKE_W);
  if (isAwake(rest)) {
    return false;
  }
  const maxPriority = effectivePriority(Infinity, rest, budget.quietHours);
  const exemption = restExemptionOf(rest, Infinity, register.tasks, register.elsewhere);
  return startable.every((task) => task.priority > maxPriority && !isExemptFromRest(task, exemption));
}

/**
 * Arms the restart a notice announces: records the pending request for the Claude Code the hook runs
 * under, then starts `restart` hidden to wait until the session is idle. When that Claude Code is not
 * found or `restart` does not start, nothing is left armed and the notice asks for /clear instead.
 */
export async function armRestart(runtime: CliRuntime, store: RefreshStore, scope: RestartScope, notice: NoticeDecision): Promise<NoticeDecision> {
  const { team, id, context, target, lookup } = scope;
  if (lookup.kind === 'found') {
    await store.setRestart(id, { ...restartTabOf(runtime, id, target), phase: 'pending', at: context.now, pid: lookup.pid });
    if (await startRunner(runtime, team, id, context.now, target.project)) {
      return notice;
    }
    await store.clearRestart(id);
  }
  await logLookupFailure(runtime, store, id, context.now, lookup);
  return noticeOf(notice.state, context, 'clear');
}

/**
 * A restart a failed lookup of its session's process stopped before it was armed leaves a row saying why (#706): no
 * runner starts, so nothing else would log it. A log it cannot write is no reason to fail the hook.
 */
async function logLookupFailure(runtime: CliRuntime, store: RefreshStore, id: string, at: string, lookup: SessionLookup): Promise<void> {
  if (lookup.kind !== 'failed') {
    return;
  }
  const result: RestartResult = { kind: 'failed', why: "its session's process could not be looked up, so no restart was armed" };
  await store
    .restartLog()
    .record({ session: id, at, endedAt: new Date(runtime.clock.now()).toISOString(), result, lookupFailure: lookup.why })
    .catch(() => undefined);
}

/**
 * Holds back the restart a notice announces when no work it may go on with follows the handover (`workFollows`): records it parked for
 * the tab, for the wake that brings the session work to arm (`armParkedRestart`), or, with `following` held, for the
 * check that finds the hold over (`lookAtHeldRestart`), and says so in the notice.
 */
export async function parkRestart(
  runtime: CliRuntime,
  store: RefreshStore,
  scope: Omit<RestartScope, 'lookup'>,
  notice: NoticeDecision,
  following: Exclude<FollowingWork, 'work'>,
): Promise<NoticeDecision> {
  const { id, context, target } = scope;
  await store.setParked(id, { ...restartTabOf(runtime, id, target), at: context.now, ...(following === 'held' ? { heldAt: context.now } : {}) });
  return noticeOf(notice.state, context, following === 'held' ? 'held' : 'park');
}

/**
 * Whether the session's next turn comes whether or not a task wake brings it work: the lead, which the owner, its inbox
 * and its own checks wake, or a session whose transcript (at `transcript`) still has a live recurring scheduled job
 * (CronCreate, counting those an earlier /clear left in its process: `refresh/carry.ts`). A restart held back for a
 * wake (T1383) never comes for such a session: the scheduled turn goes on from the full context, which drops the
 * held-back restart, and every later fire reads that whole context again. A host whose transcripts teamrig cannot read
 * counts the lead alone. Read only at a notice, not at every stop.
 */
export async function wokenAnyway(runtime: CliRuntime, store: RefreshStore, config: KitConfig, id: string, transcript: string | undefined): Promise<boolean> {
  if (config.roles.lead === id) {
    return true;
  }
  const reader = transcriptsIfKept(runtime);
  const text = transcript === undefined || reader === undefined ? undefined : await runtime.files.readTail(transcript, CARRY_TAIL_BYTES);
  if (reader === undefined || text === undefined) {
    return false;
  }
  return carryOf(reader, text, runtime.clock.now(), await inheritedCrons(store, id, transcript)).crons.some((cron) => cron.recurring);
}

/** The jobs a /clear left live in the process of the session whose transcript is `transcript` (`CarriedJobs`). */
export async function inheritedCrons(store: RefreshStore, id: string, transcript: string | undefined): Promise<readonly CarriedCron[]> {
  const record = await store.carried(id);
  return record !== undefined && transcript !== undefined && record.transcript === transcript ? record.crons : [];
}

/**
 * Arms the restart a notice announces when work follows the handover (`workFollows`) for the session in `budget`, or
 * when the session is woken anyway (`wokenAnyway`); else parks it for the wake that brings the session work (T1383), or
 * for the end of the hold on it (T8399). Only a check of the idle session finds that end (`lookAtHeldRestart`), so where
 * none runs (`isCheckedWhileIdle`) a held restart is armed: parked, it would wait for a prompt.
 */
export async function restartOrPark(
  runtime: CliRuntime,
  store: RefreshStore,
  scope: RestartScope,
  notice: NoticeDecision,
  budget: BudgetScope,
): Promise<NoticeDecision> {
  const following = await workFollows(runtime, budget);
  const goesOn = following === 'work' || (following === 'held' && !isCheckedWhileIdle(runtime, budget.config));
  if (goesOn || (await wokenAnyway(runtime, store, budget.config, scope.id, scope.target.transcript))) {
    return armRestart(runtime, store, scope, notice);
  }
  return parkRestart(runtime, store, scope, notice, following);
}

/** The tab a dead or parked restart is armed from (`rearmDeadRestart`, `armParkedRestart`). */
export interface RearmScope {
  readonly team: string;
  readonly id: string;
  /** The Claude Code session of the tab checking: only the tab the request was made for re-arms it. */
  readonly tab: string;
  /** The team's refresh as it applies to this session: the automatic restart resolved (`autoRestartOf`). */
  readonly refresh: { readonly enabled: boolean; readonly autoRestart: boolean };
  /** The tab's working folder, as Claude Code gave it; undefined when it gave none. */
  readonly cwd: string | undefined;
}

/**
 * Records a pending restart for `tab` from now, for the Claude Code the check runs under, and starts its `restart`;
 * whether one started. One that cannot start leaves no request.
 */
async function armFromTab(runtime: CliRuntime, store: RefreshStore, scope: RearmScope, tab: RestartTab): Promise<boolean> {
  const { team, id, cwd } = scope;
  // Looked up on this rare path only: each look at a process starts a PowerShell on Windows.
  const lookup = await hostSessionLookup(runtime);
  const project = identityOf(runtime).projectDir ?? tab.cwd ?? cwd;
  const at = new Date(runtime.clock.now()).toISOString();
  if (lookup.kind === 'found' && project !== undefined) {
    await store.setRestart(id, { ...tab, phase: 'pending', at, pid: lookup.pid });
    if (await startRunner(runtime, team, id, at, project)) {
      return true;
    }
  }
  await store.clearRestart(id);
  await logLookupFailure(runtime, store, id, at, lookup);
  return false;
}

/**
 * The restart parked for this tab that a wake bringing work may arm (`armParkedRestart`); undefined when none is, the
 * automatic restart being off or the record another tab's. One left after the session was refreshed some other way
 * (by hand, or a compaction that started its count over) is cleared.
 */
export async function parkedHere(store: RefreshStore, scope: RearmScope): Promise<ParkedRestart | undefined> {
  const { id, tab, refresh } = scope;
  const parked = await store.parked(id);
  if (parked === undefined || parked.hostSession !== tab || !refresh.enabled || !refresh.autoRestart) {
    return undefined;
  }
  if ((await store.state(id))?.phase !== 'ready') {
    await store.clearParked(id);
    return undefined;
  }
  return parked;
}

/**
 * Arms the restart parked for this tab (`parkedHere`) now that a wake brings the session work: the fresh start comes
 * first, and the work, left new, wakes the fresh session (T1383). The parked record is spent either way, so a restart
 * that cannot start leaves the wake to go ahead with the context; whether one started.
 */
export async function armParkedRestart(runtime: CliRuntime, store: RefreshStore, scope: RearmScope, parked: ParkedRestart): Promise<boolean> {
  await store.clearParked(scope.id);
  const { hostSession, transcript, cwd, supervised, effort } = parked;
  return armFromTab(runtime, store, scope, { hostSession, transcript, cwd, supervised, effort });
}

/** How often a check asks whether the hold on a parked restart's work is over: each look may read the whole budget. */
export const HELD_LOOK_MS = 10 * 60_000;

/** What a check found of the hold on a parked restart: it is over, to look again at `at`, or nothing to look for. */
export type HeldLook = { readonly kind: 'over' } | { readonly kind: 'later'; readonly at: number } | { readonly kind: 'none' };

/**
 * Looks whether the rest still holds the work behind a restart `parked` for this tab (T8399), at most once per
 * `HELD_LOOK_MS`. The end of a hold writes nothing to the register and hands no work, so no wake would come for it and
 * the session would sit with its restart parked. Work gone meanwhile leaves the record waiting for new work alone. A
 * record a prompt dropped or a turn end replaced during the look is left as it is now.
 */
export async function lookAtHeldRestart(runtime: CliRuntime, store: RefreshStore, scope: BudgetScope, parked: ParkedRestart): Promise<HeldLook> {
  if (parked.heldAt === undefined) {
    return { kind: 'none' };
  }
  const dueAt = Date.parse(parked.heldAt) + HELD_LOOK_MS;
  // A time that does not parse compares false, so a damaged one is looked at now.
  if (runtime.clock.now() < dueAt) {
    return { kind: 'later', at: dueAt };
  }
  const following = await workFollows(runtime, scope);
  if ((await store.parked(scope.id))?.at !== parked.at) {
    return { kind: 'none' };
  }
  if (following === 'work') {
    return { kind: 'over' };
  }
  const { heldAt: _looked, ...waiting } = parked;
  if (following === 'none') {
    await store.setParked(scope.id, waiting);
    return { kind: 'none' };
  }
  const now = runtime.clock.now();
  await store.setParked(scope.id, { ...waiting, heldAt: new Date(now).toISOString() });
  return { kind: 'later', at: now + HELD_LOOK_MS };
}

/**
 * Re-arms a restart whose runner died (T1088): a runner that gives up or is cancelled clears its request, so a
 * request no runner may act on any more (`restartStillActs`) was left by one that ended without a word, and the
 * session sits with its handover written and no fresh start. When that request was made for this tab and the
 * session still waits for its fresh start ('ready'), it is recorded again from now for the Claude Code the check
 * runs under, and a new `restart` is started for it; whether one started. One that cannot start clears the request,
 * so a failing re-arm is tried once, and a runner that dies again is re-armed at most once per give-up window.
 */
export async function rearmDeadRestart(runtime: CliRuntime, store: RefreshStore, scope: RearmScope, request: RestartRequest | undefined): Promise<boolean> {
  const { id, tab, refresh } = scope;
  if (request === undefined || request.hostSession !== tab || !refresh.enabled || !refresh.autoRestart) {
    return false;
  }
  if (await restartStillActs(store, id, request, runtime.clock.now())) {
    return false;
  }
  if ((await store.state(id))?.phase !== 'ready') {
    return false;
  }
  return armFromTab(runtime, store, scope, request);
}
