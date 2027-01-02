import { basename, dirname, join } from 'node:path';
import { LeadTree } from '../../config/lead-tree.ts';
import type { Roster } from '../../config/roster.ts';
import { ownerAsk } from '../../config/tree.ts';
import type { BudgetConfig, KitConfig } from '../../config/types.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { burstFloorOf, withBurst } from '../../budget/burst.ts';
import { activeBurst, RUSH_STOP_REASON, rushPastStop } from '../../budget/burst-record.ts';
import { surplusHintOf } from '../../budget/burst-lines.ts';
import { BurstLog } from '../../budget/burst-log.ts';
import { activeCut, CutLog } from '../../budget/cut.ts';
import { activeLift, LiftLog } from '../../budget/lift.ts';
import { OUTSIDE_ID, outsideUsageDir } from '../../budget/measure.ts';
import { runMeter } from '../../budget/meter.ts';
import { budgetSplitOf, dailyBudgetOf, teamPartOf } from '../../budget/parts.ts';
import { fundForDay, isPaused, pausableOf } from '../../budget/pause.ts';
import { keepSessionsWeek, sessionsWeekOf } from '../../budget/session-week-file.ts';
import { unheldOf } from '../../budget/unheld.ts';
import { UsageStore, type UsageState } from '../../budget/store.ts';
import { keepTasksWeek, tasksWeekOf } from '../../budget/task-week-file.ts';
import { teamWeekOf } from '../../budget/team-week.ts';
import { keepTeamWeek, teamWeekSummaryOf } from '../../budget/team-week-file.ts';
import { weekStopOf, type BudgetFacts, type BudgetLeader } from '../../budget/holds.ts';
import { afterFreshStart, helperGate, promptWarning, stopWarning, type HelperGate } from '../../budget/warn.ts';
import { WarnStore } from '../../budget/warn-store.ts';
import { wSince } from '../../budget/week.ts';
import { cachedWork, WORK_CACHE_FILE } from '../../budget/work.ts';
import { postLine } from '../../inbox/inbox.ts';
import { heldBack } from '../../hooks/permission.ts';
import type { HookReply, TranscriptFolders } from '../../ports/host/index.ts';
import { helperLaunchReminder } from '../../rules/helper-default.ts';
import { ceilingFullText, LIGHT_START } from '../../delivery/cpu-ceiling.ts';
import { deliveryPlaces } from '../../delivery/places.ts';
import { cpuCeilingOf } from '../delivery-ports.ts';
import { accountWeekOn, otherTeamsOnAccount } from '../account-teams.ts';
import { askSourcesOf } from '../tree-asks.ts';
import { loadTree } from '../tree.ts';
import { toolCallOf, transcriptsOf, usageOf } from '../host.ts';
import { teamZone, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { peerStatesOf } from '../stored-week.ts';
import { liftNamesOf } from './budget.ts';
import { inboxDepsOf } from '../inbox-deps.ts';

/**
 * The budget's part of the hooks: a session's use today against its daily budget and the team's pace,
 * read cheaply at a hook. Only the hook's own tab is metered (its transcript and its subagents', at
 * most `budget.maxBytesPerHook` bytes); every other session's use is read as last stored. Nothing here
 * runs with the budget off or before the week's use is known.
 */

/** The team session a hook runs for. */
export interface BudgetScope {
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly roster: Roster;
  readonly id: string;
}

const TRANSCRIPT = '.jsonl';

/** A tab's subagent transcripts, `<project>/<claude session>/subagents/*.jsonl`, by name so each run reads them in the same order. */
async function subagentsOf(folders: TranscriptFolders, transcript: string): Promise<string[]> {
  const dir = join(dirname(transcript), basename(transcript, TRANSCRIPT), 'subagents');
  const entries = await folders.entries(dir);
  return entries
    .filter((entry) => !entry.folder && entry.name.endsWith(TRANSCRIPT))
    .map((entry) => join(dir, entry.name))
    .sort();
}

/** One meter run over the tab's own transcripts; a run that lost a save race is left for the next hook. */
async function meterTab(runtime: CliRuntime, store: UsageStore, id: string, transcript: string, budget: BudgetConfig): Promise<void> {
  const transcripts = { main: [transcript], subagents: await subagentsOf(runtime.transcripts, transcript) };
  await runMeter(
    { bytes: runtime.transcripts, reader: transcriptsOf(runtime), toolCall: toolCallOf(runtime), usage: usageOf(runtime), store, clock: runtime.clock },
    { session: id, transcripts, subagentWeight: budget.subagentWeight, modelWeights: budget.modelWeights, maxBytes: budget.maxBytesPerHook },
  );
}

/**
 * How far a tab's transcript runs past its stored cursor before a tool call meters it mid-turn (T3298). The Stop hook
 * meters the tab at a turn's end; a turn that runs for hours (a long chain of calls, compacted again and again)
 * reaches no Stop, so its use went uncounted until it ended. A megabyte is a few dozen calls: a busy tab's store is
 * written a few times a minute at most, and each run reads well within `budget.maxBytesPerHook`.
 */
export const MID_TURN_METER_BYTES = 1_000_000;

/**
 * Meters the tab at a tool call once its transcript has grown {@link MID_TURN_METER_BYTES} past its stored cursor, so a
 * long turn is counted as it runs; nothing with the budget off, for a missing transcript or below that growth.
 * Returns whether it metered.
 */
export async function meterTabMidTurn(runtime: CliRuntime, scope: BudgetScope, transcript: string): Promise<boolean> {
  const { kit, config, id } = scope;
  if (!config.budget.enabled) {
    return false;
  }
  const store = new UsageStore(runtime.files, kit.paths.usage);
  const cursor = (await store.load(id)).state.cursors[transcript];
  const size = await runtime.transcripts.size(transcript);
  if (size === undefined || size - (cursor?.offset ?? 0) < MID_TURN_METER_BYTES) {
    return false;
  }
  await meterTab(runtime, store, id, transcript, config.budget);
  return true;
}

/**
 * The session's budget now, after metering the tab whose transcript is given; undefined with the
 * budget off, before the week's use, W per % and reset are known, or without a daily budget for the session.
 * Its part of its team's part of the account's daily budget (the other teams on the account read each call,
 * `otherTeamsOnAccount`) is weighed by its queued work in the register, replayed only when the register
 * changed since the last reading (`cachedWork`), with the asks on its sessions from the teams below it and the exec
 * reviews they hold (src/cli/tree-asks.ts, T3143), or set by a lift; a burst the session is in raises it to at least
 * the burst's. Everyone's use today against the team's in-day pace
 * (`teamDay`) says whether a session past its part is held, unless a leader's cut of it is in force (`activeCut`):
 * then it is held past its part whatever room the team has. The lead,
 * with no burst in force, also gets the week's surplus when it is worth one. On the way, it keeps the team's week
 * summary, its sessions' week and its tasks' spend for readers that show them (budget/team-week-file.ts,
 * budget/session-week-file.ts, budget/task-week-file.ts), each written when that changes it.
 */
export async function budgetFactsOf(runtime: CliRuntime, scope: BudgetScope, transcript: string | undefined): Promise<BudgetFacts | undefined> {
  const { kit, config, roster, id } = scope;
  const { budget } = config;
  if (!budget.enabled) {
    return undefined;
  }
  const { files } = runtime;
  const team = new UsageStore(files, kit.paths.usage);
  if (transcript !== undefined) {
    await meterTab(runtime, team, id, transcript, budget);
  }
  const now = runtime.clock.now();
  const byId = new Map<string, UsageState>();
  for (const each of roster.ids) {
    byId.set(each, (await team.load(each)).state);
  }
  const outside = (await new UsageStore(files, outsideUsageDir(kit.paths.usage)).load(OUTSIDE_ID)).state;
  const account = await accountWeekOn(runtime, budget, kit.paths, now);
  const states = [...byId.values(), outside, ...(await peerStatesOf(runtime, account.peers))];
  const week = await teamWeekOf(files, account, { budget, now, statusUse: account.statusUse, states });
  const { teamDay, todayWPerPct } = week;
  if (week.usedPct === undefined || todayWPerPct === undefined || teamDay === undefined) {
    return undefined;
  }
  const { lifts } = await new LiftLog(files, kit.paths.lifts).read();
  const lift = activeLift(lifts, id, now, week.usedPct);
  const { cuts } = await new CutLog(files, kit.paths.cuts).read();
  const cut = activeCut(cuts, lifts, id, now);
  const loaded = await loadTree(runtime);
  const work = await cachedWork(files, kit.paths.events, join(kit.paths.usage, WORK_CACHE_FILE), config.register.priorities, now, askSourcesOf(loaded, kit.paths.team));
  const split = budgetSplitOf({ team: kit.paths.team, ids: roster.ids, sessions: budget.sessions, leads: config.leads, work: work.weights, asks: work.awaited, pausable: pausableOf(config, kit.paths.team, roster.ids), lifts, now, usedPct: week.usedPct });
  const others = await otherTeamsOnAccount(runtime, { team: kit.paths.team, config, usageDir: kit.paths.usage }, now, week.usedPct, loaded);
  const teams = { split, others };
  const summary = teamWeekSummaryOf({ account: account.account, window: week.window, usedPct: week.usedPct, stopUsedPct: week.stopUsedPct, wPerPct: week.usedWPerPct, targetPct: budget.targetPct, homePartPct: budget.homePartPct, states: [...byId.values()], teams, limits: week.limits, now });
  if (summary !== undefined) {
    await keepTeamWeek(files, kit.paths.teamWeek, summary);
  }
  const sessionsWeek = sessionsWeekOf({ window: week.window, wPerPct: week.usedWPerPct, byId, now });
  if (sessionsWeek !== undefined) {
    await keepSessionsWeek(files, kit.paths.sessionsWeek, sessionsWeek);
  }
  const tasksWeek = tasksWeekOf({ wPerPct: week.wPerPct, bySession: new Map([...byId, [OUTSIDE_ID, outside]]), bases: work.sizeBases, likeTasks: work.likeTasks, focus: config.priorities, now });
  if (tasksWeek !== undefined) {
    await keepTasksWeek(files, kit.paths.tasksWeek, tasksWeek);
  }
  const funded = fundForDay({ split, others }, week);
  const shared = dailyBudgetOf(week.allowancePct, id, funded.split, funded.others);
  const burstLog = new BurstLog(files, kit.paths.bursts);
  const { records: burstRecords } = await burstLog.read();
  const inForce = activeBurst(burstRecords, now, week.usedPct);
  const pastStop = rushPastStop(burstRecords, now, week.usedPct);
  if (pastStop !== undefined) {
    // openKit reads only the log, not the week (that would open every kit of the tree), so the stop % that ends a rush
    // must be written down for its overlay to end. Two hooks may both write it: a second end record changes nothing.
    await burstLog.append({ kind: 'end', burstAt: pastStop.at, reason: RUSH_STOP_REASON, by: id, at: now });
  }
  const burst = inForce !== undefined && inForce.sessions.includes(id) ? inForce : undefined;
  const budgetPct = withBurst(shared, burst === undefined ? undefined : burstFloorOf(burst, week, byId, budget, now));
  if (budgetPct === undefined) {
    return undefined;
  }
  const own = byId.get(id);
  const todayW = own === undefined ? 0 : wSince([own], week.todayFrom, now);
  const teamPartPct = teamPartOf(week.allowancePct, funded.split, funded.others);
  // The team's own use, as `teamrig budget` sums its rows: the roster's tabs, not the use outside it.
  const teamToday = teamPartPct === undefined ? undefined : { usedPct: wSince([...byId.values()], week.todayFrom, now) / todayWPerPct, partPct: teamPartPct };
  const isLead = id === config.roles.lead;
  const surplus =
    isLead && inForce === undefined
      ? surplusHintOf({
          config: config.burst,
          window: week.window,
          now,
          usedPct: week.usedPct,
          targetPct: budget.targetPct,
          // The week's spare, not a short day's cut: the teams unfunded.
          teams,
          homePartPct: budget.homePartPct,
          ownerAsk: ownerAsk(config),
        })
      : undefined;
  return {
    now,
    id,
    name: roster.nameOf(id) ?? id,
    usedTodayPct: todayW / todayWPerPct,
    todayWPerPct,
    budgetPct,
    lift,
    cut,
    cutBy: cut === undefined ? undefined : leaderNamed(config, roster, cut.by),
    ...liftNamesOf(funded, week.allowancePct, roster, id, lift),
    burst,
    paused: isPaused(funded.split, id),
    surplus,
    weekUsedPct: week.usedPct,
    pace: week.pace,
    teamDay,
    ...(teamToday === undefined ? {} : { teamToday }),
    isLead,
    unheld: unheldOf(config, kit.paths.team).has(id),
    urgent: work.urgent.get(id) ?? [],
    awaited: work.awaited.get(id) ?? [],
    blockers: work.blockers.get(id) ?? [],
    weekStop: weekStopOf(week.stopUsedPct ?? week.usedPct, budget.targetPct, week.window?.reset),
    p0Hold: week.paceHold,
    leader: budgetLeaderOf(config, roster, id),
    zone: teamZone(config, runtime),
  };
}

/**
 * The session's own leader, who gets its inbox line: the sub-lead that lists it, else the lead; undefined for the lead.
 * A session the config does not list (the tree knows only listed ones) still tells the lead.
 */
function budgetLeaderOf(config: KitConfig, roster: Roster, id: string): BudgetLeader | undefined {
  const lead = config.roles.lead;
  const leader = new LeadTree(config).leaderOf(id) ?? (id === lead ? undefined : lead);
  return leader === undefined ? undefined : leaderNamed(config, roster, leader);
}

/** A leader by its session id, with the name its lines call it by. */
function leaderNamed(config: KitConfig, roster: Roster, id: string): BudgetLeader {
  return { id, name: roster.nameOf(id) ?? id, isLead: id === config.roles.lead };
}

/** The leader's inbox line about the session; a refusal (a secret pattern, a bad id) comes back as a line for the person. */
async function tellLeader(runtime: CliRuntime, scope: BudgetScope, leader: BudgetLeader, text: string, now: number): Promise<string | undefined> {
  const { kit, config, id } = scope;
  const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), {
    to: leader.id,
    from: id,
    text,
    now: new Date(now),
  });
  return problem === undefined ? undefined : `Budget: the inbox line to ${leader.name} was not posted: ${problem}`;
}

/** The budget lines for the person at this turn's end (`stopWarning`), after metering the tab; posts its leader's inbox line when it is due. */
export async function stopBudgetLines(runtime: CliRuntime, scope: BudgetScope, transcript: string | undefined): Promise<readonly string[]> {
  const facts = await budgetFactsOf(runtime, scope, transcript);
  if (facts === undefined) {
    return [];
  }
  const store = new WarnStore(runtime.files, scope.kit.paths.warn);
  const result = stopWarning(facts, scope.config.budget, await store.read(scope.id));
  // Saved before anything goes out: an unsaved state would repeat the lines, and the leader's line, at every stop.
  await store.write(scope.id, result.state);
  const refused = result.leadLine === undefined || facts.leader === undefined ? undefined : await tellLeader(runtime, scope, facts.leader, result.leadLine, facts.now);
  return refused === undefined ? result.lines : [...result.lines, refused];
}

/** The model's line with the next prompt (`promptWarning`), from the use as last stored: the turn's end metered it. */
export async function promptBudgetLine(runtime: CliRuntime, scope: BudgetScope): Promise<string | undefined> {
  const facts = await budgetFactsOf(runtime, scope, undefined);
  if (facts === undefined) {
    return undefined;
  }
  const store = new WarnStore(runtime.files, scope.kit.paths.warn);
  const result = promptWarning(facts, scope.config.budget, await store.read(scope.id));
  if (result.line !== undefined) {
    await store.write(scope.id, result.state);
  }
  return result.line;
}

/**
 * Makes the model's budget lines due again for session `id`, whose fresh start holds none of what its old context was
 * told (T8399). Marks it cannot read or write are left as they are: a line not repeated is no reason to fail the start.
 */
export async function repeatBudgetLines(runtime: CliRuntime, kit: Kit, id: string): Promise<void> {
  const store = new WarnStore(runtime.files, kit.paths.warn);
  try {
    const state = await store.read(id);
    if (state !== undefined) {
      await store.write(id, afterFreshStart(state));
    }
  } catch {
    return;
  }
}

/**
 * The budget's say on a helper launch (`helperGate`). The budget off, or usage files it cannot read (a newer
 * teamrig wrote them), let the launch go, so the reminder beside it still arrives.
 */
async function budgetGateOf(runtime: CliRuntime, scope: BudgetScope, transcript: string | undefined): Promise<HelperGate> {
  const facts = await budgetFactsOf(runtime, scope, transcript).catch(() => undefined);
  return facts === undefined ? { kind: 'allow' } : helperGate(facts, scope.config.budget);
}

/**
 * Why the host's CPU holds a helper launch back; undefined lets it go. A hook never sleeps and never waits for the
 * admit file, as its time limit is shared with the guards: it compares one read with the stored sample, and with none
 * the launch goes.
 */
async function cpuRefusalOf(runtime: CliRuntime, { kit, config }: BudgetScope): Promise<string | undefined> {
  const ceiling = cpuCeilingOf(runtime, deliveryPlaces(config.delivery, kit.paths).hostLock, config);
  const answer = await ceiling.look(await ceiling.glance(), LIGHT_START);
  return answer.kind === 'room' ? undefined : `${ceilingFullText(answer)}. Do this part in this session, or launch the helper once the host has room: teamrig pipeline shows what runs.`;
}

/**
 * The reply at each helper launch: rule 8's helper default as model context (`helperLaunchReminder`), plus the
 * budget's refusal when it holds the launch back (what it would have asked a person about is refused too, see
 * `heldBack`), else the full host's (`cpuRefusalOf`).
 */
export async function helperGateReply(runtime: CliRuntime, scope: BudgetScope, transcript: string | undefined): Promise<HookReply> {
  const gate = await budgetGateOf(runtime, scope, transcript);
  const context = helperLaunchReminder(scope.config.budget.subagentWeight);
  if (gate.kind !== 'allow') {
    return { ...heldBack(gate.kind, gate.reason), context };
  }
  const full = await cpuRefusalOf(runtime, scope);
  return full === undefined ? { context } : { ...heldBack('deny', full), context };
}
