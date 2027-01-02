import type { BudgetConfig, OverAction, QuietHours } from '../config/types.ts';
import { KIT_NAME } from '../core/home.ts';
import { formatUtcDay } from '../core/time.ts';
import { budgetMarkOf, burstPromptLines, burstStopLines, type BurstMarks } from './burst-lines.ts';
import { cutClause } from './cut.ts';
import { formatEndTime, formatPct, noRoomText } from './format.ts';
import { budgetUsePct, isHeld, isPastDailyBudget, sessionQuietSpan, type BudgetFacts, type BudgetLeader, type QuietSpan, type WeekStop } from './holds.ts';
import { liftedLine } from './lift.ts';
import type { PaceHold } from './p0-hold.ts';

/**
 * The live budget warning, pure: from a session's use today and the team's pace, which line its
 * person sees at a turn's end, which line the model gets with the next prompt, whether its leader gets
 * an inbox line, and whether a helper launch goes ahead, asks the person or is refused. Lines come
 * only at crossings, each once, so a session sees a few a day and none on most turns. A burst's lines
 * (`burst-lines.ts`) come the same way: at its start and end, and the lead's surplus line once a week.
 */

/** Past the last warning level, a line at every further step of this many % of the daily budget. */
export const WARN_STEP_PCT = 25;

const BUDGET_COMMAND = `${KIT_NAME} budget`;

export const MORE = `More: ${BUDGET_COMMAND}`;

export type WarnBudget = Pick<BudgetConfig, 'warnAtPct' | 'overAction' | 'escalate' | 'quietHours'>;

/** What a session was already shown, so each line shows once; the burst marks cross midnight. */
export interface WarnState extends BurstMarks {
  /** The UTC day the marks below count for; a new day starts them over. */
  readonly day: string;
  /** The highest warning level (in % of the daily budget) shown today; 0 for none. */
  readonly level: number;
  /** The level at which the model was last told it is past budget; 0 for never today. */
  readonly modelLevel: number;
  /** The team was ahead of its pace line at the last turn's end. */
  readonly ahead: boolean;
  /** The session was held (`isHeld`) at the last turn's end. */
  readonly held: boolean;
  /** The session had escalated (held, and the team ahead, escalating on the session alone or a leader's cut) at the last turn's end. */
  readonly escalated: boolean;
  /** The session's leader got today's inbox line about it (the lead's, before sub-leads, hence the name). */
  readonly leadTold: boolean;
  /** The session was under the week's stop at the last turn's end, so the person saw its line today. */
  readonly weekStopped: boolean;
  /** The model got the week stop's line today. */
  readonly modelWeekStopped: boolean;
  /** The session was under the pace hold at the last turn's end, so the person saw its line: a hold that begins again shows it again. */
  readonly p0Held: boolean;
  /** The model got the line of the pace hold in force; cleared once a turn ends with none. */
  readonly modelP0Held: boolean;
  /** When the quiet hours whose line was shown began, epoch ms. */
  readonly quietFrom: number | undefined;
  /** The `at` of the lift whose line was shown; undefined once its end was shown. */
  readonly liftAt: number | undefined;
}

export function emptyWarnState(day: string): WarnState {
  return { day, level: 0, modelLevel: 0, ahead: false, held: false, escalated: false, leadTold: false, weekStopped: false, modelWeekStopped: false, p0Held: false, modelP0Held: false, quietFrom: undefined, liftAt: undefined, burstAt: undefined, modelBurstAt: undefined, surplusShown: undefined };
}

/**
 * `state` once the model's context was cleared for a fresh start: the lines that tell it to start nothing new were in
 * the old one, so each is due again. The burst and surplus lines hold nothing back and are not repeated.
 */
export function afterFreshStart(state: WarnState): WarnState {
  return { ...state, modelLevel: 0, modelWeekStopped: false, modelP0Held: false };
}

/** The state for `now`'s day: a new day keeps only the quiet-hours, lift and burst marks, which cross midnight. */
function stateFor(state: WarnState | undefined, now: number): WarnState {
  const day = formatUtcDay(new Date(now));
  if (state === undefined) {
    return emptyWarnState(day);
  }
  if (state.day === day) {
    return state;
  }
  const { quietFrom, liftAt, burstAt, modelBurstAt, surplusShown } = state;
  return { ...emptyWarnState(day), quietFrom, liftAt, burstAt, modelBurstAt, surplusShown };
}

/**
 * The highest warning level reached: one of `warnAtPct`, or past the last of them a further step of
 * `WARN_STEP_PCT`; 0 below the first. Past every level by an unbounded amount, the last level.
 */
export function levelOf(usePct: number, warnAtPct: readonly number[]): number {
  const levels = [...warnAtPct].sort((a, b) => a - b);
  const first = levels[0];
  const last = levels.at(-1);
  if (first === undefined || last === undefined || usePct < first) {
    return 0;
  }
  if (usePct < last) {
    return levels.filter((level) => level <= usePct).at(-1) ?? 0;
  }
  return Number.isFinite(usePct) ? last + Math.floor((usePct - last) / WARN_STEP_PCT) * WARN_STEP_PCT : last;
}

/** Where a session stands now. */
interface Standing {
  readonly over: boolean;
  readonly level: number;
  readonly ahead: boolean;
  /** Past budget while the team has no room today, or under a leader's cut (`isHeld`). */
  readonly held: boolean;
  /** Held, and (unless the team escalates on the session alone or a leader cut it) the team is ahead of its pace line. */
  readonly escalated: boolean;
  /** The current quiet hours, unless the session's lift exempts it from them. */
  readonly quiet: QuietSpan | undefined;
}

function standingOf(facts: BudgetFacts, budget: WarnBudget): Standing {
  const usePct = budgetUsePct(facts);
  const over = isPastDailyBudget(facts);
  const held = isHeld(facts);
  const ahead = facts.pace?.state === 'ahead';
  const quiet = sessionQuietSpan(facts, budget.quietHours);
  const escalated = held && (budget.escalate === 'session' || ahead || facts.cut !== undefined);
  return { over, level: levelOf(usePct, budget.warnAtPct), ahead, held, escalated, quiet };
}

/** How strongly an action holds a helper launch back: only "ask" and "block" do. */
function gateRank(action: OverAction): number {
  switch (action) {
    case 'warn':
    case 'ask-lead':
      return 0;
    case 'ask':
      return 1;
    case 'block':
      return 2;
  }
}

/** What happens to new helpers under `action`, as a clause; undefined when nothing does. */
function helperClause(action: OverAction): string | undefined {
  switch (action) {
    case 'warn':
    case 'ask-lead':
      return undefined;
    case 'ask':
      return 'new helpers ask first';
    case 'block':
      return 'new helpers are refused';
  }
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function teamText(facts: BudgetFacts): string {
  const pace = facts.pace;
  if (pace === undefined) {
    return `Team: ${formatPct(facts.weekUsedPct)} of the week used.`;
  }
  return `Team: ${formatPct(facts.weekUsedPct)} used, pace line ${formatPct(pace.linePct)}.`;
}

/** "the team is 1.3 points ahead of its pace line" */
function aheadClause(facts: BudgetFacts): string {
  return `the team is ${(facts.pace?.gapPts ?? 0).toFixed(1)} points ahead of its pace line`;
}

/** Why a held session is held: its leader's cut, else the team has no room today, and the week's pace when it is ahead. */
function heldClause(facts: BudgetFacts, standing: Standing): string {
  if (facts.cut !== undefined) {
    return cutClause(facts.cut, leaderText(facts.cutBy, 'its'), facts.zone);
  }
  const noRoom = noRoomText(facts.teamDay);
  return standing.ahead ? `${noRoom}, and ${aheadClause(facts)}` : noRoom;
}

function roomText(facts: BudgetFacts): string {
  return `The team has room today: ${formatPct(facts.teamDay.usedPct)} of the week used, below its in-day pace of ${formatPct(facts.teamDay.pacePct)}, so nothing more happens.`;
}

/** The work that goes on past the daily stop, its p0 work and the answers others wait on, and whether it reads as plural. */
interface PastStopWork {
  readonly text: string;
  readonly plural: boolean;
}

/**
 * The session's work that goes on past the daily stop, in the voice `whose` speaks; undefined when it has none. Past the
 * week's stop only its blocker work does, under the pace hold only its p0 and blocker work.
 */
function pastStopWork(facts: BudgetFacts, whose: 'its' | 'your'): PastStopWork | undefined {
  if (facts.weekStop !== undefined) {
    return facts.blockers.length === 0 ? undefined : { text: `${whose} blocker work (${facts.blockers.join(', ')})`, plural: false };
  }
  if (facts.p0Hold !== undefined) {
    return facts.urgent.length === 0 ? undefined : { text: `${whose} p0 work (${facts.urgent.join(', ')})`, plural: false };
  }
  const parts: string[] = [];
  if (facts.urgent.length > 0) {
    parts.push(`${whose} p0 work (${facts.urgent.join(', ')})`);
  }
  if (facts.awaited.length > 0) {
    parts.push(`the answers other sessions wait on ${whose === 'its' ? 'it' : 'you'} for (${facts.awaited.join(', ')})`);
  }
  // Only p0 work alone reads as one thing: the answers are many, and the two together are too.
  return parts.length === 0 ? undefined : { text: parts.join(' and '), plural: facts.awaited.length > 0 };
}

/** What escalation does for this session, as sentences; '' with `warn` or for the lead, and without a part to say. */
function escalatedText(facts: BudgetFacts, budget: WarnBudget): string {
  if (facts.isLead || budget.overAction === 'warn') {
    return '';
  }
  const goesOn = pastStopWork(facts, 'its');
  const helpers = goesOn === undefined ? helperClause(budget.overAction) : `${goesOn.text} ${goesOn.plural ? 'go' : 'goes'} on past the stop, helpers too`;
  // A leader gave the cut, so no inbox line tells it.
  const told = facts.cut === undefined ? toldText(facts.leader) : undefined;
  const parts = [helpers, told].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? '' : `${capitalized(parts.join('; '))}.`;
}

/** The session's leader in its lines: `the lead`, or for a sub-lead's member `its leader <name>` (`your leader <name>` to the model). */
function leaderText(leader: BudgetLeader | undefined, whose: 'its' | 'your'): string {
  return leader === undefined || leader.isLead ? 'the lead' : `${whose} leader ${leader.name}`;
}

/** `the lead has an inbox line`, or for a sub-lead's member `its leader <name> has an inbox line`. */
function toldText(leader: BudgetLeader | undefined): string {
  return `${leaderText(leader, 'its')} has an inbox line`;
}

function joined(parts: readonly string[]): string {
  return parts.filter((part) => part !== '').join(' ');
}

/** The line at a new warning level. */
function levelLine(facts: BudgetFacts, budget: WarnBudget, standing: Standing): string {
  const use = `${facts.name} has used ${formatPct(facts.usedTodayPct)} of the week today; its daily budget is ${formatPct(facts.budgetPct)}${budgetMarkOf(facts.lift, facts.burst !== undefined, facts.paused)}.`;
  if (!standing.over) {
    return joined([`Budget: ${use}`, teamText(facts), MORE]);
  }
  if (!standing.held) {
    return joined([`Budget: ${use}`, roomText(facts), MORE]);
  }
  if (!standing.escalated) {
    return joined([`Budget: ${use}`, teamText(facts), `${capitalized(noRoomText(facts.teamDay))}, but the team is not ahead of its pace line, so nothing more happens.`, MORE]);
  }
  return joined([`Budget: ${use}`, `${capitalized(heldClause(facts, standing))}.`, escalatedText(facts, budget), MORE]);
}

/** Why the week's stop holds: the week's use against its line, and the reset that ends it, on the team's clock. */
function weekStopClause(facts: BudgetFacts, stop: WeekStop): string {
  const until = stop.resetAt === undefined ? 'until the weekly reset' : `until the reset at ${formatEndTime(stop.resetAt, facts.zone)}`;
  return `the week passed its stop line: ${formatPct(stop.usedPct)} used against budget.targetPct ${formatPct(stop.linePct)}, so ${until} only blocker-priority tasks run, in every session`;
}

/** The person's line as the week's stop holds the session, once a day. */
function weekStopLine(facts: BudgetFacts, stop: WeekStop): string {
  const goesOn = pastStopWork(facts, 'its');
  const what = goesOn === undefined ? `${facts.name} has no blocker work: it finishes a merge or release in hand and starts nothing else` : `${facts.name} goes on with ${goesOn.text}, and finishes a merge or release in hand`;
  return `Budget: ${capitalized(weekStopClause(facts, stop))}. ${what}; new helpers only for blocker work. ${MORE}`;
}

/** The model's line as the week's stop holds it, once a day. */
function weekStopModelLine(facts: BudgetFacts, stop: WeekStop): string {
  const goesOn = pastStopWork(facts, 'your');
  const what = goesOn === undefined ? 'You have no blocker work: finish a merge or release in hand' : `Go on with ${goesOn.text} and finish a merge or release in hand`;
  return `${BUDGET_COMMAND}: ${weekStopClause(facts, stop)}. ${what}; start no other work items or helpers. Never skip a test or check to save budget.`;
}

/** Why the pace hold holds: how far the week runs ahead of its pace line, and when that ends. */
export function paceHoldClause(hold: PaceHold): string {
  const until = hold.endPts === 0 ? 'until the line catches up' : `until the use is within ${hold.endPts} points of the line`;
  return `the week runs ahead of its pace line: ${formatPct(hold.usedPct)} used, ${hold.gapPts.toFixed(1)} points above the line, and budget.paceHold holds from ${hold.startPts} points on, so ${until} only p0 and blocker work runs, in every session`;
}

/** The person's line as the pace hold begins for the session. */
function paceHoldLine(facts: BudgetFacts, hold: PaceHold): string {
  const goesOn = pastStopWork(facts, 'its');
  const what =
    goesOn === undefined
      ? `${facts.name} has no p0 or blocker work: it answers what others wait on, finishes a merge or release in hand and starts nothing else`
      : `${facts.name} goes on with ${goesOn.text}, and finishes a merge or release in hand`;
  return `Budget: ${capitalized(paceHoldClause(hold))}. ${what}; new helpers only for p0 and blocker work. ${MORE}`;
}

/** The model's line as the pace hold holds it, once a day and again when a hold begins anew. */
function paceHoldModelLine(facts: BudgetFacts, hold: PaceHold): string {
  const goesOn = pastStopWork(facts, 'your');
  const what = goesOn === undefined ? 'You have no p0 or blocker work: answer' : `Go on with ${goesOn.text}, answer`;
  return `${BUDGET_COMMAND}: ${paceHoldClause(hold)}. ${what} what others wait on and finish a merge or release in hand; start no other work items or helpers. Never skip a test or check to save budget.`;
}

/** The person's line as quiet hours start, their times on the team's clock. */
function quietLine(quiet: QuietHours, span: QuietSpan, facts: BudgetFacts): string {
  const helpers = facts.isLead ? undefined : helperClause(quiet.action);
  const what = helpers === undefined ? 'the team rests; start no new work.' : `${helpers}.`;
  return `Quiet hours (${facts.zone.clockSpan(new Date(span.from), new Date(span.to))}): ${what} ${MORE}`;
}

/** What the Stop hook shows and records at a turn's end. */
export interface StopWarning {
  /** Lines for the person, oldest concern first. */
  readonly lines: readonly string[];
  /** Its leader's inbox line ({@link BudgetFacts.leader}), when this turn escalated the session and the leader was not told today. */
  readonly leadLine: string | undefined;
  readonly state: WarnState;
}

/**
 * The leader's line, with the lift it can give: the lead's or a sub-lead's alike, as `budget lift` itself refuses a part
 * past the parent's budget and names the `--group` lift that would make room.
 */
function leadLineOf(facts: BudgetFacts, standing: Standing): string {
  const command = `teamrig budget lift ${facts.id} --part <pct> --stop-pct <pct> --reason "<why>"`;
  const goesOn = pastStopWork(facts, 'its');
  return (
    `${facts.name} is past its daily budget: ${formatPct(facts.usedTodayPct)} of the week today against ${formatPct(facts.budgetPct)}, ` +
    `and ${heldClause(facts, standing)}. ` +
    `${goesOn === undefined ? 'It finishes the step in hand' : `It goes on with ${goesOn.text} past the stop`}; lift it only with a stop %: ${command}.`
  );
}

/**
 * The person's lines at a turn's end: a lift or a burst starting or ending, the quiet hours starting, a new
 * warning level, or the session escalating with no new level (the team's room for the day running out, or the
 * team moving ahead of its pace line, or a leader's cut, while the session is past budget). Its leader gets one inbox
 * line a day per session once it escalates, unless the action is only `warn` or a leader's cut holds it.
 */
export function stopWarning(facts: BudgetFacts, budget: WarnBudget, previous: WarnState | undefined): StopWarning {
  const state = stateFor(previous, facts.now);
  const standing = standingOf(facts, budget);
  const lines: string[] = [];
  if (facts.lift !== undefined && facts.lift.at !== state.liftAt) {
    lines.push(liftedLine(facts.lift, facts.name, facts, facts.zone));
  } else if (facts.lift === undefined && state.liftAt !== undefined) {
    lines.push(`Budget: ${facts.name}'s lift has ended; its daily budget is ${formatPct(facts.budgetPct)} again.`);
  }
  const burst = burstStopLines(facts, state);
  lines.push(...burst.lines);
  if (budget.quietHours !== undefined && standing.quiet !== undefined && standing.quiet.from !== state.quietFrom) {
    lines.push(quietLine(budget.quietHours, standing.quiet, facts));
  }
  // The week's stop and the pace hold hold every session alike, so their lines stand for the daily ones and no leader is told.
  if (facts.weekStop !== undefined) {
    if (!state.weekStopped) {
      lines.push(weekStopLine(facts, facts.weekStop));
    }
  } else if (facts.p0Hold !== undefined) {
    if (!state.p0Held) {
      lines.push(paceHoldLine(facts, facts.p0Hold));
    }
  } else if (standing.level > state.level) {
    // A state saved before `escalated` was kept reads as not escalated: a session escalated then sees the line below once more.
    lines.push(levelLine(facts, budget, standing));
  } else if (standing.escalated && !state.escalated) {
    lines.push(joined([`Budget: ${facts.name} is past its daily budget, and ${heldClause(facts, standing)}.`, escalatedText(facts, budget), MORE]));
  }
  const tellLead = standing.escalated && facts.weekStop === undefined && facts.p0Hold === undefined && budget.overAction !== 'warn' && !facts.isLead && !state.leadTold && facts.cut === undefined;
  return {
    lines,
    leadLine: tellLead ? leadLineOf(facts, standing) : undefined,
    state: {
      day: state.day,
      // A pace hold can end the same day: the daily marks stay as they were, so a daily line it stood for is shown then.
      level: facts.p0Hold === undefined ? Math.max(state.level, standing.level) : state.level,
      modelLevel: state.modelLevel,
      ahead: standing.ahead,
      held: standing.held,
      escalated: facts.p0Hold === undefined ? standing.escalated : state.escalated,
      leadTold: state.leadTold || tellLead,
      weekStopped: facts.weekStop !== undefined,
      modelWeekStopped: state.modelWeekStopped,
      p0Held: facts.p0Hold !== undefined,
      modelP0Held: state.modelP0Held && facts.p0Hold !== undefined,
      quietFrom: standing.quiet?.from ?? state.quietFrom,
      liftAt: facts.lift?.at,
      burstAt: burst.burstAt,
      modelBurstAt: state.modelBurstAt,
      surplusShown: state.surplusShown,
    },
  };
}

/** What the prompt hook adds to the model's context, and records. */
export interface PromptWarning {
  readonly line: string | undefined;
  readonly state: WarnState;
}

/**
 * The model's past-budget line, once per warning level while escalated; undefined when none is due. Under `warn` it
 * only reports the overrun: the model obeys a stop sentence as an order, so saying one there held the team as `block`
 * would (T2783), while the person's line and the helper gate already hold nothing.
 */
function escalationLine(facts: BudgetFacts, budget: WarnBudget, standing: Standing, state: WarnState): string | undefined {
  if (!standing.escalated || standing.level <= state.modelLevel) {
    return undefined;
  }
  const why =
    facts.cut === undefined
      ? `the team has no room left today${standing.ahead ? ', and it is ahead of its pace line' : ''}`
      : `${leaderText(facts.cutBy, 'your')} ${facts.cut.stop ? 'stopped you' : 'cut you to it'} until ${formatEndTime(facts.cut.endsAt, facts.zone)}`;
  if (budget.overAction === 'warn') {
    return `${BUDGET_COMMAND}: you are past today's budget and ${why}. The budget only warns (budget.overAction warn), so nothing is held: go on with your task list.`;
  }
  const lift = facts.isLead ? 'As the lead, lift it only with a stop %.' : `${capitalized(leaderText(facts.leader, 'your'))} can lift it.`;
  const goesOn = pastStopWork(facts, 'your');
  const except = goesOn === undefined ? '' : `, except ${goesOn.text}: ${goesOn.plural ? 'they go' : 'it goes'} on past the daily stop`;
  return (
    `${BUDGET_COMMAND}: you are past today's budget and ${why}. Finish the step in hand and start no new work items or helpers${except}. ` +
    `Never skip a test or check to save budget. ${lift}`
  );
}

/**
 * The model's lines with a prompt, one per line: a burst starting or ending, the lead's surplus once a
 * week, and, while the session has escalated and once per warning level, finish the step in hand and
 * start nothing new. None asks for a cheaper model or effort, nor a skipped check.
 */
export function promptWarning(facts: BudgetFacts, budget: WarnBudget, previous: WarnState | undefined): PromptWarning {
  const state = stateFor(previous, facts.now);
  const standing = standingOf(facts, budget);
  const burst = burstPromptLines(facts, state);
  const stop = facts.weekStop;
  const stopLine = stop === undefined || state.modelWeekStopped ? undefined : weekStopModelLine(facts, stop);
  const hold = stop === undefined ? facts.p0Hold : undefined;
  const holdLine = hold === undefined || state.modelP0Held ? undefined : paceHoldModelLine(facts, hold);
  // Under the week's stop or the pace hold its line stands for the daily one.
  const stands = stop !== undefined || hold !== undefined;
  const escalation = stands ? (stopLine ?? holdLine) : escalationLine(facts, budget, standing, state);
  const lines = escalation === undefined ? burst.lines : [...burst.lines, escalation];
  if (lines.length === 0) {
    return { line: undefined, state };
  }
  return {
    line: lines.join('\n'),
    state: {
      ...state,
      modelWeekStopped: state.modelWeekStopped || stopLine !== undefined,
      modelP0Held: state.modelP0Held || holdLine !== undefined,
      modelLevel: escalation === undefined || stands ? state.modelLevel : standing.level,
      modelBurstAt: burst.modelBurstAt,
      surplusShown: burst.surplusShown,
    },
  };
}

export type HelperGate = { readonly kind: 'allow' } | { readonly kind: 'ask' | 'deny'; readonly reason: string };

/**
 * Before a helper launch: past budget once escalated, `overAction` applies; in quiet hours,
 * `quietHours.action`; the stronger wins. Only "ask" and "block" hold a launch back. The lead's own
 * helpers, a session under its own lift and no cut, and one with p0 work or an answer another session waits on always go
 * ahead: the lead decides, a lift is a leader's decision (a cut given after it, a later one), p0 work is done right now,
 * and a held answer blocks its waiter. Under the week's stop only a session with blocker work starts one, the lead too
 * (T5393); under the pace hold only one with p0 or blocker work does (T8400).
 */
export function helperGate(facts: BudgetFacts, budget: WarnBudget): HelperGate {
  const stop = facts.weekStop;
  if (stop !== undefined) {
    return facts.blockers.length > 0 ? { kind: 'allow' } : { kind: 'deny', reason: `${BUDGET_COMMAND}: ${capitalized(weekStopClause(facts, stop))}. ${facts.name} has no blocker work, so new helpers are refused. ${MORE}` };
  }
  const hold = facts.p0Hold;
  if (hold !== undefined) {
    return facts.urgent.length > 0 ? { kind: 'allow' } : { kind: 'deny', reason: `${BUDGET_COMMAND}: ${capitalized(paceHoldClause(hold))}. ${facts.name} has no p0 or blocker work, so new helpers are refused. ${MORE}` };
  }
  if (facts.isLead || (facts.lift !== undefined && facts.cut === undefined) || pastStopWork(facts, 'its') !== undefined) {
    return { kind: 'allow' };
  }
  const standing = standingOf(facts, budget);
  const reasons: { readonly action: OverAction; readonly text: string }[] = [];
  if (standing.escalated) {
    reasons.push({
      action: budget.overAction,
      text: `${facts.name} is past its daily budget (${formatPct(facts.usedTodayPct)} of the week today against ${formatPct(facts.budgetPct)}), and ${heldClause(facts, standing)}.`,
    });
  }
  const quiet = budget.quietHours;
  if (quiet !== undefined && standing.quiet !== undefined) {
    reasons.push({ action: quiet.action, text: `It is quiet hours (${facts.zone.clockSpan(new Date(standing.quiet.from), new Date(standing.quiet.to))}).` });
  }
  const strongest = Math.max(0, ...reasons.map((reason) => gateRank(reason.action)));
  if (strongest === 0) {
    return { kind: 'allow' };
  }
  const reason = `${BUDGET_COMMAND}: ${reasons.map((each) => each.text).join(' ')} ${strongest === 2 ? 'New helpers are refused' : 'New helpers ask first'}; ${leaderText(facts.leader, 'its')} can lift it. ${MORE}`;
  return { kind: strongest === 2 ? 'deny' : 'ask', reason };
}

