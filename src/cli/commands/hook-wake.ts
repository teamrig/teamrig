import { join } from 'node:path';
import { activeBurst, activeRush, type Rush } from '../../budget/burst-record.ts';
import { parseLedger } from '../../delivery/ledger.ts';
import { liveRunsOf } from '../../delivery/detached-runs.ts';
import { deliveryPlaces, detachedDirOf, hostLockOf } from '../../delivery/places.ts';
import { changedSincePoke, decideRushPoke, pokeMarkOf, queuedTasksOf, rushPokePrompt, rushPokeToast, stepRunningFor, type PokeInput, type PokeMark, type PokeNow } from '../../wake/rush-poke.ts';
import { BurstLog } from '../../budget/burst-log.ts';
import { pathsIfKnown, sessionTranscriptsIfKnown } from '../host.ts';
import { autoRestartOf } from '../../config/refresh.ts';
import type { KitConfig } from '../../config/types.ts';
import { errorMessage, stringField } from '../../core/guards.ts';
import { LockBusyError } from '../../core/lock.ts';
import { MeetingStore, phaseOf } from '../../meeting/state.ts';
import { restartStillActs } from '../../refresh/restart.ts';
import { RefreshStore } from '../../refresh/store.ts';
import { seenLinesOf, unseenLinesOf } from '../../inbox/inbox.ts';
import { dayProbeClaimLine, dayProbePath } from '../../restore/day-probe.ts';
import { DayProbeStore } from '../../restore/day-probe-store.ts';
import { LOGIN_LOCK, loginHoldsDayStart, loginMarkerPath, loginRetryLine, type LoginRetryWhy } from '../../restore/login.ts';
import { LoginStore } from '../../restore/login-store.ts';
import { apiRetryLine, claimApiRetry, decideApiRetry } from '../../restore/api-error.ts';
import { PromptMarks, promptMarksDir } from '../../restore/prompt-marks.ts';
import { claimLimitResume, decideLimitResume, limitResumeLine } from '../../restore/limit-resume.ts';
import { parseSnapshot, snapshotDirOf } from '../../budget/snapshot.ts';
import type { RateLimits } from '../../ports/host/index.ts';
import { isHostSessionId } from '../../core/host-session.ts';
import { RestoreRegistry, restoreLogPath, restoreSessionsDir } from '../../restore/registry.ts';
import type { Task } from '../../register/fold.ts';
import { unfinishedAfter, waitContext } from '../../register/waits.ts';
import { parkRulesOf } from '../../register/park.ts';
import type { TasksElsewhere } from '../../register/tree.ts';
import { askVerdictOf, asksFolderOf, asksNowOf, formatWakeAsk, handedPrompt, handedToast, parseWakeAsk, putBackAsk, WakeAsks, type WakeAsk } from '../../wake/asks.ts';
import {
  dayStartPrompt,
  dayStartToast,
  decideDayStart,
  dueMoments,
  startableTasks,
  type DayMoment,
  type DayStartInput,
  type DayStartLogin,
  type DayStartVerdict,
} from '../../wake/day-start.ts';
import { decideWake, effectivePriority, HELD_PRIORITY, isAwake, pileUpOf, wakeCost, wakeRestOf, type WakeDecision, type WakeInput, type WakeState, type WakeVerdict } from '../../wake/decide.ts';
import { isExemptFromRest, restExemptionOf } from '../../wake/exempt.ts';
import { startableUnderGate } from '../../wake/start-gate.ts';
import { apiRetryPrompt, apiRetryToast, type ApiRetryFacts } from '../../wake/api-retry.ts';
import { limitResumePrompt, limitResumeToast, type LimitResumeFacts } from '../../wake/limit-resume.ts';
import { loginRetryPrompt, loginRetryToast } from '../../wake/login-retry.ts';
import { WakePrompts } from '../../wake/prompts.ts';
import { logWake, WakeStore } from '../../wake/store.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { teamZone } from '../kit.ts';
import { startDailyRollup } from '../rollup-start.ts';
import { startWeekTrim } from '../week-trim-start.ts';
import { readStartGate } from '../start-gate.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readMeasuredTurns, readTodayWPerPct } from '../stored-week.ts';
import { teamRegister } from '../team-register.ts';
import { mayWeekStopHold } from '../../budget/team-week-file.ts';
import { BLOCKER_PRIORITY_ID } from '../../register/model.ts';
import { budgetFactsOf } from './hook-budget.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { runIdlePass } from './hook-idle-pass.ts';
import { runTreeIdlePasses } from './hook-tree-idle-pass.ts';
import { sessionFoldersOf } from './setup.ts';
import { readHookInput, readModRequest, type HookOrigin } from './hook-input.ts';
import { wakeScopeOf, type WakeScope, type WakeTarget } from './hook-wake-scope.ts';
import { armParkedRestart, lookAtHeldRestart, parkedHere, rearmDeadRestart, type HeldLook, type RearmScope } from './hook-restart.ts';
import { agedLogOf } from '../aged-logs.ts';
import { fileLockOf } from '../file-locks.ts';
import { heldWakesOf } from '../delivery-ports.ts';
import type { HeldWakes } from '../../delivery/held-wakes.ts';
import { dayStartFor } from '../day-schedule.ts';

/**
 * What `hook wake-check` answers the plugin's mod, one JSON line: submit `text` as a prompt and show `toast`; or
 * check again once a file or folder in `watch` changes or at `recheckAt` (epoch ms; null: no time set); or nothing
 * to wake for in this tab (`why`), which the mod checks again later all the same, since the config may change.
 */
export type WakeAnswer =
  | { readonly kind: 'wake'; readonly ids: readonly string[]; readonly text: string; readonly toast: string }
  | { readonly kind: 'wait'; readonly watch: readonly string[]; readonly asks: string; readonly recheckAt: number | null }
  | { readonly kind: 'off'; readonly why: string };

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

function answer(runtime: CliRuntime, value: WakeAnswer): ExitCode {
  runtime.out.stdout(JSON.stringify(value));
  return EXIT.ok;
}

/**
 * Check again at `recheckAt`, or once the register changes (work handed) or the session's asks folder does (an urgent
 * or `inbox add --wake now` line posted), so a line is seen at the mod's next look, not RECHECK_MS later. It also
 * watches `also`: a tab stuck on an expired login, or whose day's moments wait for one, the login marker and the
 * credentials file, whose change is the next sign the login works; a tab waiting for another tab's day-start probe,
 * the probe's file (a release wakes it at once) and the login marker (the probe's turn failed). `asks` names the asks
 * folder apart, which the mod watches alone while a turn runs (`hook wake-lines`, #2768). `released` is the file
 * written once the host has CPU for a held wake (`HeldWakes.releaseFileOf`), named in every answer: the mod asks once
 * more whenever the list differs, so a file named only while held would start a process per hold.
 */
function waitAnswer(scope: WakeTarget, released: string, recheckAt: number | null, also: readonly string[] = []): WakeAnswer {
  const asks = asksFolderOf(scope.kit.paths.wakeAsks, scope.id);
  return { kind: 'wait', watch: [scope.kit.paths.events, asks, released, ...also], asks, recheckAt };
}

/**
 * Where a stuck tab's retry is claimed (src/restore/login.ts): the kit home's login marker in its store, the
 * credentials file whose change tests a renewed login (none on a host that keeps the login in no file, or whose
 * folders teamrig does not know), and the restore log each retry is written to; and where the day-start probe is
 * claimed (src/restore/day-probe.ts), in its store and file.
 */
interface LoginScope {
  readonly store: LoginStore;
  readonly marker: string;
  readonly credentials: string | undefined;
  readonly log: string;
  readonly probe: DayProbeStore;
  readonly probeFile: string;
}

function loginScopeOf(runtime: CliRuntime, kitHome: string): LoginScope {
  const marker = loginMarkerPath(kitHome);
  const probeFile = dayProbePath(kitHome);
  return {
    store: new LoginStore(runtime.files, marker, fileLockOf(runtime, `${marker}.lock`, LOGIN_LOCK)),
    marker,
    credentials: pathsIfKnown(runtime)?.loginFile(runtime.userHome),
    log: restoreLogPath(kitHome),
    probe: new DayProbeStore(runtime.files, probeFile, fileLockOf(runtime, `${probeFile}.lock`, LOGIN_LOCK)),
    probeFile,
  };
}

/** When the credentials file last changed; undefined with no such file, which no renewed login can then show. */
async function credentialsAtOf(runtime: CliRuntime, login: LoginScope): Promise<number | undefined> {
  return login.credentials === undefined ? undefined : runtime.files.modifiedAt(login.credentials);
}

/** What a tab stuck on the login watches: the marker, and the credentials file where there is one. */
function loginWatchOf(login: LoginScope): string[] {
  return login.credentials === undefined ? [login.marker] : [login.marker, login.credentials];
}

/** The login as the day's moments see it before the probe: expired while the marker holds them (`loginHoldsDayStart`). */
async function dayLoginOf(runtime: CliRuntime, login: LoginScope): Promise<DayStartLogin> {
  return loginHoldsDayStart(await login.store.read(), await credentialsAtOf(runtime, login)) ? { kind: 'expired' } : { kind: 'ok' };
}

/** The W of the turn a wake would start in a tab whose last turn was at `lastTurnAt` (undefined: unknown, counted cold). */
function wakeWOf(config: KitConfig, lastTurnAt: number | undefined, now: number): number {
  return wakeCost(lastTurnAt === undefined ? undefined : now - lastTurnAt, config.messages.coldAfterMinutes, undefined, undefined).w;
}

/** The ids of the tasks a verdict wakes the session for, now or later. */
function dueIdsOf(verdict: WakeVerdict): ReadonlySet<string> {
  return new Set(verdict.kind === 'wake' ? verdict.tasks.map((task) => task.id) : verdict.kind === 'later' ? verdict.ids : []);
}

/**
 * The wake decision at the least urgent priority that wakes the session now. It decides at `input.maxPriority`
 * (`wake.priority`) and reads the budget only when a task past p0 is due: a session its budget holds (past its
 * daily budget while the team has no room today, or paused by a short day: `wakeRestOf`) wakes for p0 only, one in
 * the budget's quiet hours (unless its lift
 * exempts it) for p1 and p0, p0 alone when they block (`effectivePriority`). Then it decides again at that priority, which wakes for a part of
 * what was due, and leaves the tasks the rest cut out of what the session knows, so they wake it once the rest ends.
 * A task another session waits on is never cut by a rest that yields (`restExemptionOf`, T4948).
 */
async function restCappedDecision(runtime: CliRuntime, scope: WakeTarget, input: WakeInput): Promise<WakeDecision> {
  const { config } = scope;
  const decision = decideWake(input);
  const due = dueIdsOf(decision.verdict);
  const dueTasks = [...input.tasks.values()].filter((task) => due.has(task.id));
  if (!config.budget.enabled || dueTasks.every((task) => task.priority <= BLOCKER_PRIORITY_ID)) {
    return decision;
  }
  // Only the week's stop cuts a p0 (T5393): its one-file check spares a p0 wake the full reading.
  if (dueTasks.every((task) => task.priority <= HELD_PRIORITY) && !(await mayWeekStopHold(runtime.files, scope.kit.paths.teamWeek, config.budget.targetPct, input.now))) {
    return decision;
  }
  const facts = await budgetFactsOf(runtime, { kit: scope.kit, config, roster: scope.roster, id: scope.id }, undefined);
  const lastTurnAt = await sessionTranscriptsIfKnown(runtime)?.lastWriteOf([scope.tab]);
  const rest = wakeRestOf(facts, config.budget, input.now, wakeWOf(config, lastTurnAt, input.now));
  const maxPriority = effectivePriority(input.maxPriority, rest, config.budget.quietHours);
  // Unheld and outside quiet hours, the cap is the configured one, and a pile below it (T6895) wakes as decided. A rest
  // is read from the rest itself: quiet hours cap at p1, which may equal a configured cap and lower nothing.
  if (isAwake(rest)) {
    return decision;
  }
  const exemption = restExemptionOf(rest, input.maxPriority, input.tasks, input.elsewhere);
  const cut = new Set(dueTasks.filter((task) => task.priority > maxPriority && !isExemptFromRest(task, exemption)).map((task) => task.id));
  if (cut.size === 0) {
    return decision;
  }
  // A rest wakes for urgent work alone: no pile below the configured cap either.
  // Nor does a cleared wait wake past the cap (`clearedWaitWakes`): the cut keeps it unknown, so it wakes once awake.
  const capped = decideWake({ ...input, maxPriority, exemption, awake: false, pileUp: undefined });
  return { verdict: capped.verdict, state: { ...capped.state, known: decision.state.known.filter((id) => !cut.has(id)) } };
}

/**
 * While the owner's daily meeting is open, the lead is not woken: the meeting holds every message to the lead but a
 * CRITICAL one (src/meeting/quiet.ts), and a wake would start a turn in the middle of it. The work handed meanwhile
 * stays new, so it wakes the lead at the first check after the meeting.
 */
async function meetingHoldsWake(runtime: CliRuntime, scope: WakeTarget): Promise<boolean> {
  if (scope.roster.holderOf('lead') !== scope.id) {
    return false;
  }
  const meeting = await new MeetingStore(runtime.files, scope.kit.paths.meeting).read();
  return phaseOf(meeting, runtime.clock.now()).kind === 'open';
}

/** How soon a check that a pending restart held looks again: the restart may end meanwhile without a register change. */
export const RESTART_RECHECK_MS = MINUTE_MS;

/**
 * How long a pending restart that does not end the session holds the wake (#2996): one that fires at once is done
 * within it, so only a restart the tab keeps holding for activity (`refresh.holdAfterActivityMinutes`) is woken through.
 */
export const RESTART_WAKE_GRACE_MS = 3 * MINUTE_MS;

/** The line a wake sent through a pending restart ends with: its turn is not in the handover the fresh session reads. */
export const RESTART_NEXT_LINE = 'Your automatic restart runs when this turn ends: add what this turn did to your handover before it ends.';

/**
 * How soon a tab waiting for another tab's day-start probe looks again, at the latest. It watches the probe's file, so
 * a release wakes it at once; this backs up a watch that missed the change.
 */
export const DAY_PROBE_RECHECK_MS = MINUTE_MS;

/**
 * How the session's automatic restart bears on its wake: `held`, no wake; `through`, a wake goes on, sent through the
 * pending restart asked at `at`; `none`, no restart may act.
 */
type RestartHold = { readonly kind: 'held' } | { readonly kind: 'through'; readonly at: string } | { readonly kind: 'none' };

/**
 * While the session's automatic restart may still act (src/refresh/restart.ts `restartStillActs`), it is held: a fresh start is due, and
 * the work handed meanwhile stays new, so it wakes the fresh session. A restart still pending past
 * RESTART_WAKE_GRACE_MS, which the tab holds for activity, is woken through (#2996): the wake's prompt is marked as sent
 * through that request, so the prompt hook leaves it armed (`hook prompt`), and the restart acts once the woken turn
 * ends. One ending the session is held all along. A restart whose runner died is re-armed from this tab first
 * (`rearmDeadRestart`), and holds the wake the same way once it is.
 */
async function restartHoldOf(runtime: CliRuntime, store: RefreshStore, rearm: RearmScope): Promise<RestartHold> {
  const request = await store.restart(rearm.id);
  const now = runtime.clock.now();
  if (request !== undefined && (await restartStillActs(store, rearm.id, request, now))) {
    return request.phase === 'pending' && now - Date.parse(request.at) >= RESTART_WAKE_GRACE_MS ? { kind: 'through', at: request.at } : { kind: 'held' };
  }
  return (await rearmDeadRestart(runtime, store, rearm, request)) ? { kind: 'held' } : { kind: 'none' };
}

/**
 * What the check decided under the lock: a wake for work handed to the session or urgent lines posted for it (either
 * may be empty, not both), one for the day's moments (with the tab's last turn it read), a stuck tab's retry (`login`:
 * why, and when its turn failed), the retry of a turn that ended on a transient API error (`api`), the restart held
 * back for work armed in its place (`fresh`), or when to check again (null: no time set) and what else to watch for a
 * change (`waitAnswer`'s `also`).
 */
type PokeCheck =
  | (Extract<CheckVerdict, { kind: 'poke' }> & { readonly mark: PokeMark })
  | { readonly kind: 'none' }
  | { readonly kind: 'later'; readonly at: number };

/**
 * The rush poke (src/wake/rush-poke.ts), checked when nothing else wakes the tab: only in a rush that lists the
 * session, never for the lead (it talks with the owner, and a poke would cut into that). The ledger, a large file, is
 * read only once a poke is due: a queued step of the session running now puts the poke off by one idle span, since
 * the step's end posts a line that wakes the tab anyway. The detached runs are read then too: a task one of them is for
 * is not poked for (T3168). After a poke, another comes only once something changed for the session since
 * (`changedSincePoke`, T3407), the inbox read for that too only once a poke is due.
 */
async function pokeOf(
  runtime: CliRuntime,
  scope: WakeTarget,
  tasks: ReadonlyMap<string, Task>,
  elsewhere: TasksElsewhere,
  state: WakeState,
  now: number,
): Promise<PokeCheck> {
  const { config, kit, id, tab } = scope;
  if (id === config.roles.lead) {
    return { kind: 'none' };
  }
  const rush = activeRush((await new BurstLog(runtime.files, kit.paths.bursts).read()).records, now, undefined);
  if (rush === undefined || !rush.sessions.includes(id)) {
    return { kind: 'none' };
  }
  const zone = teamZone(config, runtime);
  const lastTurnAt = await sessionTranscriptsIfKnown(runtime)?.lastWriteOf([tab]);
  const idleMs = config.rush.pokeAfterMinutes * MINUTE_MS;
  const unGated: PokeInput = { rush, startable: startableTasks(tasks, elsewhere, id, now, zone, parkRulesOf(config)), lastTurnAt, now, idleMs, lastPokeAt: state.settled.poke, queued: new Set() };
  const first = decideRushPoke(unGated);
  if (first.kind !== 'poke') {
    return first;
  }
  // The WIP rule's gate is read only once a poke is due: a poke naming work the rule refuses at its start sends the
  // session to a refusal, then pokes it again (T6549).
  const startable = startableUnderGate(unGated.startable, tasks, elsewhere, now, zone, await readStartGate(runtime, kit.paths, config, tasks, now));
  const pokeInput: PokeInput = { ...unGated, startable };
  const due = decideRushPoke(pokeInput);
  if (due.kind !== 'poke') {
    return due;
  }
  const seen: PokeNow = {
    session: id,
    lines: ((await inboxDepsOf(runtime, kit.paths).inboxes.lines(id)) ?? []).length,
    startable,
    own: [...tasks.values()].filter((task) => task.owner === id),
  };
  if (state.settled.poke !== undefined && !changedSincePoke(state.settled.pokeMark, state.settled.poke, seen)) {
    return { kind: 'none' };
  }
  const runs = await liveRunsOf({ files: runtime.files, alive: (pid) => runtime.sessionProcesses.alive(pid) }, detachedDirOf(config.delivery, kit.paths), kit.paths.team);
  const queued = queuedTasksOf(runs, id);
  const verdict = queued.size === 0 ? due : decideRushPoke({ ...pokeInput, queued });
  if (verdict.kind !== 'poke') {
    return verdict;
  }
  if (lastTurnAt === undefined) {
    return { kind: 'none' };
  }
  const ledger = parseLedger((await runtime.files.read(deliveryPlaces(config.delivery, kit.paths).ledger)) ?? '');
  if (stepRunningFor(ledger, id, now, config.delivery.queue.maxRunMinutes * MINUTE_MS)) {
    return { kind: 'later', at: now + idleMs };
  }
  const plannedAfter = unfinishedAfter(verdict.task.after, waitContext(tasks, new Date(now), zone, elsewhere))[0];
  return { kind: 'poke', rush, task: verdict.task, idleMs: verdict.idleMs, plannedAfter, lastTurnAt, mark: pokeMarkOf(seen) };
}

type CheckVerdict =
  | { readonly kind: 'handed'; readonly tasks: readonly Task[]; readonly asks: readonly WakeAsk[] }
  | { readonly kind: 'moments'; readonly moments: readonly DayMoment[]; readonly tasks: readonly Task[]; readonly lastTurnAt: number | undefined }
  | { readonly kind: 'login'; readonly why: LoginRetryWhy; readonly failAt: number }
  | { readonly kind: 'api'; readonly retry: ApiRetryFacts }
  | { readonly kind: 'limit'; readonly resume: LimitResumeFacts }
  | { readonly kind: 'fresh' }
  | { readonly kind: 'poke'; readonly rush: Rush; readonly task: Task; readonly idleMs: number; readonly plannedAfter: string | undefined; readonly lastTurnAt: number }
  | { readonly kind: 'wait'; readonly recheckAt: number | null; readonly watch: readonly string[] };

/**
 * The day's moments checked: the verdict, the state to keep, the next day start (undefined: none set), and the files
 * whose change may free moments the login holds (`waitAnswer`'s `also`).
 */
interface MomentsCheck {
  /** Set when the host has no CPU for the wake they are due: nothing of them is settled. */
  readonly held?: HeldCheck;
  readonly verdict: DayStartVerdict;
  readonly state: WakeState;
  readonly lastTurnAt: number | undefined;
  readonly next: number | undefined;
  readonly watch: readonly string[];
}

/** What the check answers in place of a wake the host has no CPU for; undefined when the wake may start. */
type HeldCheck = Extract<CheckVerdict, { kind: 'wait' }>;

/**
 * Asks the host's CPU ceiling for a wake of `urgency` (the priority of its most urgent work), before anything of it is
 * recorded, claimed or taken, so a held wake is decided anew once it is released (T8427).
 */
type WakeGate = (urgency: number) => Promise<HeldCheck | undefined>;

/** The gate of `scope`'s wake. Another start being admitted is over in a moment, so that answers a recheck now. */
function wakeGateOf(runtime: CliRuntime, scope: WakeTarget, held: HeldWakes): WakeGate {
  return async (urgency) => {
    const start = await held.start(wakeOf(scope), urgency);
    return start === 'go' ? undefined : { kind: 'wait', recheckAt: start === 'busy' ? runtime.clock.now() : null, watch: [] };
  };
}

function wakeOf({ kit, id }: WakeTarget): { readonly team: string; readonly session: string } {
  return { team: kit.paths.team, session: id };
}

/** The most urgent priority of `tasks`, `orElse` counting too: the priority of a wake with none. */
function urgencyOf(tasks: readonly Task[], orElse: number): number {
  return Math.min(orElse, ...tasks.map((task) => task.priority));
}

/** The earliest of the times given; null with none. */
function earliest(...times: readonly (number | undefined)[]): number | null {
  const set = times.filter((time): time is number => time !== undefined);
  return set.length === 0 ? null : Math.min(...set);
}

/**
 * The day's moments (src/wake/day-start.ts), checked when no handed work wakes the session and only with a day start:
 * the tree's day schedule (src/wake/schedule.ts) for the session or its team, else `wake.dayStartUtc`. The budget, the tab's last turn and the login marker are read only once a moment is due and
 * the session has work it can start; a moments wake takes in any batch still pending, since it names all that work.
 *
 * A wake first gates on the day-start probe (src/restore/day-probe.ts), for the newest moment it wakes for: a claim
 * wakes the tab as the probe and logs it to the restore log; a hold keeps the open moments due, with no wake recorded,
 * until the probe's reply or its recheck. The claim comes before the restart check in `decide`: a restart started in
 * the wake's place is the probe all the same, since the fresh session's first answered turn releases it.
 */
async function momentsOf(
  runtime: CliRuntime,
  scope: WakeTarget,
  login: LoginScope,
  gate: WakeGate,
  tasks: ReadonlyMap<string, Task>,
  elsewhere: TasksElsewhere,
  state: WakeState,
  now: number,
): Promise<MomentsCheck> {
  const { config, kit, roster, id, tab } = scope;
  const { dayStartUtc } = config.wake;
  const dayStart = await dayStartFor(runtime, { kit, config }, id, now);
  if (dayStartUtc === undefined && dayStart.source === 'config') {
    return { verdict: { kind: 'none' }, state, lastTurnAt: undefined, next: undefined, watch: [] };
  }
  if (dayStartUtc !== undefined) {
    // Ahead of the startable gate: a day with no work to wake for still closes a day of spend. The rollup keeps the
    // team's configured day, whatever the schedule moves a session's start to.
    await startDailyRollup(runtime, kit, id, dayStartUtc, now);
    // The week trim keeps the team's day too: its card and its deadline are the team's, never one session's.
    await startWeekTrim(runtime, kit, { session: id, mode: config.budget.weekTrim, zone: teamZone(config, runtime), dayStartUtc }, now);
  }
  const { next } = dayStart;
  const none: MomentsCheck = { verdict: { kind: 'none' }, state, lastTurnAt: undefined, next, watch: [] };
  const zone = teamZone(config, runtime);
  const unGated = startableTasks(tasks, elsewhere, id, now, zone, parkRulesOf(config));
  const logged = activeBurst((await new BurstLog(runtime.files, kit.paths.bursts).read()).records, now, undefined);
  const inBurst = logged?.sessions.includes(id) === true ? logged : undefined;
  if (unGated.length === 0 || dueMoments(now, dayStart.at, inBurst, state.settled).length === 0) {
    return none;
  }
  // The WIP rule's gate is read only once a moment is due, so a pass with none costs no more reads (T6549).
  const startable = startableUnderGate(unGated, tasks, elsewhere, now, zone, await readStartGate(runtime, kit.paths, config, tasks, now));
  if (startable.length === 0) {
    return none;
  }
  const facts = await budgetFactsOf(runtime, { kit, config, roster, id }, undefined);
  const lastTurnAt = await sessionTranscriptsIfKnown(runtime)?.lastWriteOf([tab]);
  const input: DayStartInput = {
    due: dueMoments(now, dayStart.at, facts === undefined ? inBurst : facts.burst, state.settled),
    startable,
    lastTurnAt,
    rest: wakeRestOf(facts, config.budget, now, wakeWOf(config, lastTurnAt, now)),
    now,
    lastWakeAt: state.lastWakeAt,
    minGapMs: config.wake.minGapMinutes * MINUTE_MS,
    settled: state.settled,
    login: await dayLoginOf(runtime, login),
  };
  const decision = decideDayStart(input);
  if (decision.verdict.kind !== 'wake') {
    const watch = input.login.kind === 'expired' ? loginWatchOf(login) : [];
    return { verdict: decision.verdict, state: { ...state, settled: decision.settled }, lastTurnAt, next, watch };
  }
  const held = await gate(urgencyOf(decision.verdict.tasks, Number.POSITIVE_INFINITY));
  if (held !== undefined) {
    return { ...none, held };
  }
  const probe = await login.probe.claim(Math.max(...decision.verdict.moments.map((moment) => moment.at)), tab, now);
  if (probe.kind === 'claim') {
    await runtime.files.append(login.log, `${new Date(now).toISOString()} ${dayProbeClaimLine(`${kit.paths.team}/${id} (${tab})`, probe.why, probe.probe)}\n`);
  }
  if (probe.kind === 'hold') {
    // Decided again so the open moments stay unsettled: the wake decision settled them.
    const probing = decideDayStart({ ...input, login: { kind: 'probing', recheckAt: Math.min(now + DAY_PROBE_RECHECK_MS, probe.until) } });
    return { verdict: probing.verdict, state: { ...state, settled: probing.settled }, lastTurnAt, next, watch: [login.probeFile, login.marker] };
  }
  return { verdict: decision.verdict, state: { ...state, pending: undefined, lastWakeAt: now, settled: decision.settled }, lastTurnAt, next, watch: [] };
}

/**
 * The plan's windows as the tab's status line last read them (its snapshot, src/budget/snapshot.ts); null when the tab
 * has no snapshot, its host reads no windows, or its id cannot name a file. A tab stopped on the limit replies no more,
 * so this is the reading from its last good turn: it still names the window's reset.
 */
export async function tabRateLimitsOf(runtime: CliRuntime, scope: WakeTarget): Promise<RateLimits | null> {
  const { config, kit, tab } = scope;
  if (!isHostSessionId(tab)) {
    return null;
  }
  const text = await runtime.files.read(join(snapshotDirOf(config.budget, kit.paths), `${tab}.json`));
  return (text === undefined ? undefined : parseSnapshot(text))?.rateLimits ?? null;
}

/** The restart parked for the checking tab: how to arm it, and to look whether a hold on its work is over. */
interface ParkedHere {
  readonly arm: () => Promise<boolean>;
  readonly look: () => Promise<HeldLook>;
}

/**
 * Decides under the session's wake lock, so two tabs of one session never wake it twice. Urgent lines due wake it
 * with any work due as well; the asks a wake takes, and spent ones (damaged, or timed with their line seen), are
 * removed under the lock. A timed ask stays until its time. With a restart held back for work in this tab
 * (`parked`), a wake starts the session fresh instead: nothing is recorded as woken and no ask taken, so the work wakes
 * the fresh session (T1383); a restart that cannot start lets the wake go ahead. With nothing to wake for, one held
 * back by the session's rest starts it fresh once that ends (T8399).
 *
 * A tab stuck on an expired login is checked first: its retry claims the login marker and comes before all else,
 * since it sends on a turn that was already running, with nothing written to the wake state and no ask taken, so
 * handed work wakes the tab once that turn ends. The budget does not hold it (the turn was spent on before it failed),
 * and no parked restart can stand in for it: a turn that failed ran no Stop hook to park one. A tab whose turn ended
 * on a transient API error (src/restore/api-error.ts) is retried next, the same way, its retry counted in its restore
 * entry. A tab whose turn stopped on the plan's usage limit (src/restore/limit-resume.ts) is sent on once the limit
 * resets, and until then nothing else wakes it: any turn would fail on the same limit (T6892).
 *
 * Each of them asks the host's CPU ceiling first (`gate`), before its claim: a held retry keeps its count, and a held
 * wake leaves its asks and its work new. With nothing to wake for, a hold left from before ends.
 */
async function decide(
  runtime: CliRuntime,
  scope: WakeTarget,
  store: WakeStore,
  parked: ParkedHere | undefined,
  login: LoginScope,
  held: HeldWakes,
): Promise<CheckVerdict> {
  const { config, kit, id, tab } = scope;
  const { files, clock } = runtime;
  const lock = fileLockOf(runtime, store.lockOf(id), { ...config.lock, waitMs: 0 });
  const gate = wakeGateOf(runtime, scope, held);
  return lock.run(async (): Promise<CheckVerdict> => {
    const now = clock.now();
    const credentialsAt = await credentialsAtOf(runtime, login);
    let retry = await login.store.retryOf(tab, now, credentialsAt);
    if (retry.kind === 'retry') {
      const full = await gate(HELD_PRIORITY);
      if (full !== undefined) {
        return { ...full, watch: loginWatchOf(login) };
      }
      retry = await login.store.claimRetry(tab, now, credentialsAt);
    }
    if (retry.kind === 'retry') {
      return { kind: 'login', why: retry.why, failAt: retry.failAt };
    }
    const registry = new RestoreRegistry(files, restoreSessionsDir(kit.paths.kitHome));
    const apiFull = decideApiRetry(await registry.read(tab), now).kind === 'retry' ? await gate(HELD_PRIORITY) : undefined;
    if (apiFull !== undefined) {
      return apiFull;
    }
    const api = await claimApiRetry(registry, tab, now);
    if (api.kind === 'retry') {
      return { kind: 'api', retry: { code: api.code, failAt: api.failedAt, n: api.n } };
    }
    const limits = await tabRateLimitsOf(runtime, scope);
    const limitFull = decideLimitResume(await registry.read(tab), limits, now).kind === 'resume' ? await gate(HELD_PRIORITY) : undefined;
    if (limitFull !== undefined) {
      return limitFull;
    }
    const limit = await claimLimitResume(registry, tab, limits, now);
    if (limit.kind === 'resume') {
      return { kind: 'limit', resume: { code: limit.code, failAt: limit.failedAt, resetAt: limit.resetAt } };
    }
    if (limit.kind === 'later') {
      return { kind: 'wait', recheckAt: limit.at, watch: [] };
    }
    const { snapshot, elsewhere } = await teamRegister(runtime, kit.paths, config).snapshotWithElsewhere();
    const { tasks } = snapshot.state;
    const batchMs = config.wake.batchSeconds * SECOND_MS;
    const asks = new WakeAsks(files, kit.paths.wakeAsks);
    const lastTurnAt = await sessionTranscriptsIfKnown(runtime)?.lastWriteOf([tab]);
    const found = await asksNowOf(
      await asks.read(id),
      now,
      () => unseenLinesOf(inboxDepsOf(runtime, kit.paths), id),
      (notShownBy) => seenLinesOf(inboxDepsOf(runtime, kit.paths), id, notShownBy),
      lastTurnAt,
    );
    const asked = askVerdictOf(found, now, batchMs);
    const decision = await restCappedDecision(runtime, scope, {
      tasks,
      elsewhere,
      session: id,
      tab,
      now,
      zone: teamZone(config, runtime),
      maxPriority: config.wake.priority,
      awake: true,
      parking: parkRulesOf(config),
      batchMs,
      minGapMs: config.wake.minGapMinutes * MINUTE_MS,
      maxGapMs: config.wake.maxGapMinutes * MINUTE_MS,
      previous: await store.read(id),
      pileUp: pileUpOf(config.wake),
    });
    const handed = decision.verdict.kind === 'wake' || asked.kind === 'wake';
    if (handed) {
      // An urgent line is its sender's word that it cannot wait, so it goes as p0 work does.
      const full = await gate(urgencyOf(decision.verdict.kind === 'wake' ? decision.verdict.tasks : [], asked.kind === 'wake' ? HELD_PRIORITY : Number.POSITIVE_INFINITY));
      if (full !== undefined) {
        await asks.remove(id, found.spent);
        return full;
      }
    }
    const started = handed && parked !== undefined && (await parked.arm());
    await asks.remove(id, asked.kind === 'wake' && !started ? found.taken : found.spent);
    if (started) {
      return { kind: 'fresh' };
    }
    if (handed) {
      await store.write(id, decision.state);
      return { kind: 'handed', tasks: decision.verdict.kind === 'wake' ? decision.verdict.tasks : [], asks: asked.kind === 'wake' ? asked.asks : [] };
    }
    const day = await momentsOf(runtime, scope, login, gate, tasks, elsewhere, decision.state, now);
    if (day.held !== undefined) {
      await store.write(id, day.state);
      return day.held;
    }
    if (day.verdict.kind === 'wake' && parked !== undefined && (await parked.arm())) {
      return { kind: 'fresh' };
    }
    if (day.verdict.kind === 'wake') {
      await store.write(id, day.state);
      return { kind: 'moments', moments: day.verdict.moments, tasks: day.verdict.tasks, lastTurnAt: day.lastTurnAt };
    }
    const poke = await pokeOf(runtime, scope, tasks, elsewhere, day.state, now);
    const pokeFull = poke.kind === 'poke' ? await gate(poke.task.priority) : undefined;
    if (pokeFull !== undefined) {
      await store.write(id, day.state);
      return pokeFull;
    }
    if (poke.kind === 'poke' && parked !== undefined && (await parked.arm())) {
      await store.write(id, day.state);
      return { kind: 'fresh' };
    }
    await store.write(id, poke.kind === 'poke' ? { ...day.state, settled: { ...day.state.settled, poke: now, pokeMark: poke.mark } } : day.state);
    if (poke.kind === 'poke') {
      return poke;
    }
    await held.drop(wakeOf(scope));
    const look = await parked?.look();
    if (look?.kind === 'over' && (await parked?.arm()) === true) {
      return { kind: 'fresh' };
    }
    const handedAt = decision.verdict.kind === 'later' ? decision.verdict.at : undefined;
    const askedAt = asked.kind === 'later' ? asked.at : undefined;
    const retryAt = retry.kind === 'later' ? retry.at : undefined;
    const apiAt = api.kind === 'later' ? api.at : undefined;
    const pokeAt = poke.kind === 'later' ? poke.at : undefined;
    const lookAt = look?.kind === 'later' ? look.at : undefined;
    const recheckAt = earliest(handedAt, askedAt, day.verdict.kind === 'later' ? day.verdict.at : undefined, day.next, retryAt, apiAt, pokeAt, lookAt);
    const watch = new Set([...(retry.kind === 'none' ? [] : loginWatchOf(login)), ...day.watch]);
    return { kind: 'wait', recheckAt, watch: [...watch] };
  });
}

/**
 * Run by the plugin's mod while its tab is idle at the prompt: whether a turn of the tab that ended on an expired login
 * (src/restore/login.ts) or on a transient API error (src/restore/api-error.ts) should be sent again, logged to the
 * restore log too, else whether new work handed to the
 * tab's session, or an urgent line posted for it (src/wake/asks.ts), should wake it now (src/wake/decide.ts), else
 * whether the day's start or a burst should (src/wake/day-start.ts). On a
 * wake it logs the wake and its cost to the team's wake log and answers the prompt to submit, keeping its text for
 * the turn log (src/wake/prompts.ts); a busy lock (another
 * tab of the session checking) answers a recheck now. The lead is not woken while the owner's daily meeting is open,
 * nor any session while its automatic restart may still act; one whose restart died is restarted again instead, and
 * one whose restart waits for work is restarted for the work that would wake it (T1383). It also runs the team's idle
 * pass, at most once a minute across the team (hook-idle-pass.ts).
 */
export async function wakeCheck(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const scope = await wakeScopeOf(runtime, event, true);
  if (scope.kind === 'off') {
    return answer(runtime, scope);
  }
  // The pass is the team's, not this tab's wake: before the holds that keep only this session from waking.
  await teamIdlePass(runtime, scope);
  return answer(runtime, await wakeAnswerOf(runtime, scope, event?.cwd));
}

/**
 * The team's idle pass, at most once a minute across the team (hook-idle-pass.ts). A pass this call ran also runs the
 * stale passes of the tree's other teams, which may have no tab left to run their own.
 */
async function teamIdlePass(runtime: CliRuntime, scope: Extract<WakeScope, { kind: 'found' }>): Promise<void> {
  const { kit, config } = scope;
  if (await runIdlePass(runtime, kit, config, scope.roster, sessionFoldersOf(runtime, config, undefined, scope.from))) {
    await runTreeIdlePasses(runtime, kit.paths.team);
  }
}

/**
 * The team's idle pass for the hook call `origin` names, under the wake check's own gates: none outside a team
 * session or with `wake.enabled` false. For a host with no tab mod to run the wake check (hook-turn-end-pass.ts).
 */
export async function idlePassOfScope(runtime: CliRuntime, origin: HookOrigin | undefined): Promise<void> {
  const scope = await wakeScopeOf(runtime, origin, true);
  if (scope.kind === 'found') {
    await teamIdlePass(runtime, scope);
  }
}

/**
 * Whether the session of `scope` wakes now, and with what prompt, else what to watch (`wakeCheck` without its idle
 * pass). On a wake it logs the wake and its cost and keeps the prompt's text for the turn log. Shared by the plugin's
 * mod, which submits the prompt in its own tab, and a host that wakes its sessions through its own program
 * (src/cli/host-wake.ts). `cwd` is the folder the session works in, for a restart re-armed from here.
 */
export async function wakeAnswerOf(runtime: CliRuntime, scope: WakeTarget, cwd: string | undefined): Promise<WakeAnswer> {
  const { kit, config, id, tab } = scope;
  const held = heldWakesOf(runtime, hostLockOf(config.delivery.queue, kit.paths), config);
  const released = held.releaseFileOf(wakeOf(scope));
  if (await meetingHoldsWake(runtime, scope)) {
    return waitAnswer(scope, released, null);
  }
  const restarts = new RefreshStore(runtime.files, kit.paths);
  const rearm: RearmScope = { team: kit.paths.team, id, tab, refresh: { enabled: config.refresh.enabled, autoRestart: autoRestartOf(config, id) }, cwd };
  const hold = await restartHoldOf(runtime, restarts, rearm);
  if (hold.kind === 'held') {
    return waitAnswer(scope, released, runtime.clock.now() + RESTART_RECHECK_MS);
  }
  const through = hold.kind === 'through' ? hold.at : undefined;
  const record = await parkedHere(restarts, rearm);
  const parked: ParkedHere | undefined =
    record === undefined
      ? undefined
      : {
          arm: () => armParkedRestart(runtime, restarts, rearm, record),
          look: () => lookAtHeldRestart(runtime, restarts, { kit, config, roster: scope.roster, id }, record),
        };
  const store = new WakeStore(runtime.files, kit.paths.wake);
  const login = loginScopeOf(runtime, kit.paths.kitHome);
  let verdict: CheckVerdict;
  try {
    verdict = await decide(runtime, scope, store, parked, login, held);
  } catch (error) {
    if (error instanceof LockBusyError) {
      return waitAnswer(scope, released, runtime.clock.now());
    }
    throw error;
  }
  if (verdict.kind === 'wait') {
    return waitAnswer(scope, released, verdict.recheckAt, verdict.watch);
  }
  if (verdict.kind === 'fresh') {
    return waitAnswer(scope, released, runtime.clock.now() + RESTART_RECHECK_MS);
  }
  const now = runtime.clock.now();
  const last = verdict.kind === 'moments' || verdict.kind === 'poke' ? verdict.lastTurnAt : await sessionTranscriptsIfKnown(runtime)?.lastWriteOf([tab]);
  const wPerPct = await readTodayWPerPct(runtime, kit.paths, config, now);
  const measured = await readMeasuredTurns(runtime, kit.paths, id, config.sessions, now);
  const cost = wakeCost(last === undefined ? undefined : now - last, config.messages.coldAfterMinutes, wPerPct, measured);
  if (verdict.kind === 'login') {
    await logWake(agedLogOf(runtime, kit.paths, 'wakes'), { kind: 'wake', at: now, session: id, tab, ids: [], cost, retry: 'login' });
    await runtime.files.append(login.log, `${new Date(now).toISOString()} ${loginRetryLine(`${kit.paths.team}/${id} (${tab})`, verdict.why)}\n`);
    const text = loginRetryPrompt(id, verdict.failAt, verdict.why, cost, teamZone(config, runtime));
    return rememberWake(runtime, scope, through, { kind: 'wake', ids: [], text, toast: loginRetryToast(verdict.why, cost) });
  }
  if (verdict.kind === 'api') {
    const { retry } = verdict;
    await logWake(agedLogOf(runtime, kit.paths, 'wakes'), { kind: 'wake', at: now, session: id, tab, ids: [], cost, retry: 'api' });
    await runtime.files.append(login.log, `${new Date(now).toISOString()} ${apiRetryLine(`${kit.paths.team}/${id} (${tab})`, retry.code, retry.n)}\n`);
    const text = apiRetryPrompt(id, retry, cost, teamZone(config, runtime));
    return rememberWake(runtime, scope, through, { kind: 'wake', ids: [], text, toast: apiRetryToast(retry, cost) });
  }
  if (verdict.kind === 'limit') {
    const { resume } = verdict;
    await logWake(agedLogOf(runtime, kit.paths, 'wakes'), { kind: 'wake', at: now, session: id, tab, ids: [], cost, retry: 'limit' });
    await runtime.files.append(login.log, `${new Date(now).toISOString()} ${limitResumeLine(`${kit.paths.team}/${id} (${tab})`, resume.code)}\n`);
    const text = limitResumePrompt(id, resume, cost, teamZone(config, runtime));
    return rememberWake(runtime, scope, through, { kind: 'wake', ids: [], text, toast: limitResumeToast(resume, cost) });
  }
  if (verdict.kind === 'poke') {
    const { rush, task, idleMs, plannedAfter } = verdict;
    await logWake(agedLogOf(runtime, kit.paths, 'wakes'), { kind: 'wake', at: now, session: id, tab, ids: [task.id], cost, poke: true });
    return rememberWake(runtime, scope, through, { kind: 'wake', ids: [task.id], text: rushPokePrompt(id, rush, task, idleMs, cost, plannedAfter), toast: rushPokeToast(rush, task, idleMs, cost) });
  }
  const ids = verdict.tasks.map((task) => task.id);
  if (verdict.kind === 'handed') {
    const { tasks, asks } = verdict;
    await logWake(agedLogOf(runtime, kit.paths, 'wakes'), { kind: 'wake', at: now, session: id, tab, ids, cost, ...(asks.length === 0 ? {} : { asks: asks.length }) });
    const text = handedPrompt(id, tasks, asks, cost, teamZone(config, runtime));
    return rememberWake(runtime, scope, through, { kind: 'wake', ids, text, toast: handedToast(tasks, asks, cost) }, asks);
  }
  const moments = verdict.moments.map((moment) => moment.kind);
  await logWake(agedLogOf(runtime, kit.paths, 'wakes'), { kind: 'wake', at: now, session: id, tab, ids, cost, moments });
  const text = dayStartPrompt(id, scope.roster.nameOf(id) ?? id, verdict.moments, verdict.tasks, cost, teamZone(config, runtime));
  return rememberWake(runtime, scope, through, { kind: 'wake', ids, text, toast: dayStartToast(verdict.moments, verdict.tasks, cost) });
}

/**
 * A wake, its text kept first, so the prompt it submits is told teamrig's: by the turn log when it is on, always by
 * the last-typed mark a UI follows, which must not move to a woken tab (T5388), in the restart log when it cancels a
 * restart, which runs with the turn log off too, and marked as teamrig's for the tab (#921), so the turn it starts is
 * recorded as one teamrig started. The text is teamrig's own, not the person's. A mark that cannot be written is said
 * and the wake goes on: it is logged already, and an unmarked prompt only reads as the owner's, which lets `meeting
 * end` through as before. `through` is the request time of the pending restart the wake is sent through (#2996), kept
 * with the text so its prompt leaves that restart armed. Such a turn runs on the old context after the handover was
 * written, so its text says the restart comes next; the line is added before the mark and the kept copy, which must
 * match the sent prompt exactly. `asks` are the asks the wake took, kept with it for `dropWake`.
 */
async function rememberWake(
  runtime: CliRuntime,
  scope: WakeTarget,
  through: string | undefined,
  handed: Extract<WakeAnswer, { kind: 'wake' }>,
  asks: readonly WakeAsk[] = [],
): Promise<WakeAnswer> {
  const value = through === undefined ? handed : { ...handed, text: `${handed.text}\n${RESTART_NEXT_LINE}` };
  try {
    await new PromptMarks(runtime.files, promptMarksDir(scope.kit.paths.kitHome)).mark({ tab: scope.tab }, value.text, runtime.clock.now());
  } catch (error) {
    runtime.out.stderr(`WARN the wake was not marked as teamrig's, so its turn reads as the owner's: ${errorMessage(error)}`);
  }
  await new WakePrompts(runtime.files, scope.kit.paths.wake).remember(scope.id, { tab: scope.tab, text: value.text, ...(through === undefined ? {} : { throughRestart: through }) }, asks.map(formatWakeAsk));
  return value;
}

/**
 * A wake the tab's host dropped: logs it with the reason, forgets its text, so a prompt the person types later is never
 * taken for it, and puts back the asks it took, which the wake check removed before the prompt was submitted, so a
 * later check wakes the session for them. The host's report alone tells a drop: teamrig's own prompt hook runs for a
 * prompt another hook refuses too, so it may have taken the text and marked the lines as shown, before this or after.
 */
export async function dropWake(runtime: CliRuntime, { kit, id, tab }: Pick<WakeTarget, 'kit' | 'id' | 'tab'>, reason: string): Promise<void> {
  const now = runtime.clock.now();
  await logWake(agedLogOf(runtime, kit.paths, 'wakes'), { kind: 'dropped', at: now, session: id, tab, reason });
  const taken = await new WakePrompts(runtime.files, kit.paths.wake).forget(id, tab);
  const asks = new WakeAsks(runtime.files, kit.paths.wakeAsks);
  for (const text of taken) {
    const ask = parseWakeAsk(text);
    if (ask !== undefined) {
      await asks.post(id, putBackAsk(ask, now));
    }
  }
}

/** Run by the mod when Claude Code dropped a wake it submitted (a prompt hook refused it): see `dropWake`. */
export async function wakeDropped(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const request = await readModRequest(runtime);
  const scope = await wakeScopeOf(runtime, request?.event, false);
  if (scope.kind === 'off') {
    return EXIT.ok;
  }
  // The request's own reason, the mod's word for why the wake was dropped: never the event's, which is a session end's.
  const reason = (request === undefined ? undefined : stringField(request.fields, 'reason')) ?? 'no reason given';
  await dropWake(runtime, scope, reason);
  // A mark left behind matches only this wake's exact text, which a typed prompt rarely repeats: say it, end cleanly.
  await new PromptMarks(runtime.files, promptMarksDir(scope.kit.paths.kitHome))
    .forget({ tab: scope.tab })
    .catch((error: unknown) => runtime.out.stderr(`WARN the dropped wake's mark was not removed: ${errorMessage(error)}`));
  return EXIT.ok;
}
