import type { QuietHours } from '../config/types.ts';
import { isMinuteInSpan, MS_PER_DAY, MS_PER_MINUTE, utcMinuteOf } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';
import type { Burst } from './burst-record.ts';
import type { SurplusHint } from './burst-lines.ts';
import type { Cut } from './cut.ts';
import type { Lift, LiftNames } from './lift.ts';
import type { PaceHold } from './p0-hold.ts';
import { holdsPastPart, holdsTeamPast, type PaceReading, type TeamDay } from './pace.ts';

/**
 * Whether a session's budget holds it now, pure: past its daily budget, under a leader's cut or stop, under the week's
 * stop, with its team held for the day, or in the quiet hours. The wake check decides by these at every tool call's
 * end, so this file loads the pace's rules alone; the lines a session reads about its budget are in warn.ts.
 */

/** What the hooks know of one session's budget at one moment. */
export interface BudgetFacts extends LiftNames {
  readonly now: number;
  readonly id: string;
  readonly name: string;
  /** Its use since 00:00 UTC, in % of the week. */
  readonly usedTodayPct: number;
  /** The W that make 1% of the week in `usedTodayPct`, so a cost in W reads on the same scale. */
  readonly todayWPerPct: number;
  /** Its daily budget in % of the week: its lift's while lifted, at least its burst's while in a burst. */
  readonly budgetPct: number;
  readonly lift: Lift | undefined;
  /** A leader's cut of the session in force (`teamrig budget cut`): past its budget it is held whatever room the team has. */
  readonly cut: Cut | undefined;
  /** The leader that gave the cut in force; undefined without one. */
  readonly cutBy: BudgetLeader | undefined;
  /** The burst in force, when the session is in it. */
  readonly burst: Burst | undefined;
  /** A short day funds none of its work (src/budget/pause.ts `isPaused`), so its budget is 0 unless a burst holds it up. */
  readonly paused: boolean;
  /** For the lead only, with no burst in force: a surplus worth one. */
  readonly surplus: SurplusHint | undefined;
  /** The week's use, in %. */
  readonly weekUsedPct: number;
  readonly pace: PaceReading | undefined;
  /** Everyone's use today against the team's in-day pace: below it, the team has room and no session is held. */
  readonly teamDay: TeamDay;
  /** The team's own use today and its part of the account's day, in % of the week (`isTeamHeld`); absent while its part is unknown. */
  readonly teamToday?: { readonly usedPct: number; readonly partPct: number };
  /** The session is the team's lead: it lifts budgets, so its own helpers never ask and it gets no inbox line. */
  readonly isLead: boolean;
  /** The budget never holds the session (src/budget/unheld.ts `unheldOf`): the security reviewer or the GitHub answerer. */
  readonly unheld: boolean;
  /** Its p0 and blocker task ids it can work on (`queuedWork`): urgent work that goes on past the daily stop, helpers too. */
  readonly urgent: readonly string[];
  /**
   * The answers other sessions wait on it for (`QueuedWork.awaited`): a wait on it blocks another session, so they go on
   * past the daily stop as p0 work does, helpers too (T2656).
   */
  readonly awaited: readonly string[];
  /** Its blocker task ids it can work on (`QueuedWork.blockers`): past the week's stop the only work that runs. */
  readonly blockers: readonly string[];
  /** The week's stop in force (`weekStopOf`); undefined below its line. */
  readonly weekStop: WeekStop | undefined;
  /** The pace hold in force (`WeekReading.paceHold`): past it only p0 and blocker work runs; undefined while none holds. */
  readonly p0Hold: PaceHold | undefined;
  /** Who gets the session's inbox line when it escalates: its own leader; undefined for the lead, which gets none. */
  readonly leader: BudgetLeader | undefined;
  /** The team's zone, which the lines print their times in. */
  readonly zone: TimeZone;
}

/**
 * The week's stop (T5393): the week's use reached `budget.targetPct`, so the rest of the week, the incident reserve
 * (`budget.reservePct`), is kept for blockers. Until the weekly reset every session is held whatever its lift, burst,
 * role or daily room, and only blocker-priority work runs; p0s and awaited answers wait too.
 */
export interface WeekStop {
  /** The week's use the stop was read at, in %: inside the status line's whole percent (T6258), so its line says it. */
  readonly usedPct: number;
  /** The stop line, `budget.targetPct`, in % of the week. */
  readonly linePct: number;
  /** The weekly reset that ends it, epoch ms; undefined while the week's window is unknown. */
  readonly resetAt: number | undefined;
}

/** The week's stop at `weekUsedPct` against `targetPct`: in force from the line on, undefined below it. */
export function weekStopOf(weekUsedPct: number, targetPct: number, resetAt: number | undefined): WeekStop | undefined {
  return weekUsedPct >= targetPct ? { usedPct: weekUsedPct, linePct: targetPct, resetAt } : undefined;
}

/** A session's own leader in the team's lead tree (the sub-lead that lists it, else the lead), by id and name. */
export interface BudgetLeader {
  readonly id: string;
  readonly name: string;
  /** The leader is the team's lead, which the lines call "the lead"; a sub-lead they name. Either lifts the session's budget. */
  readonly isLead: boolean;
}

/**
 * The session's use today, with `extraPct` more of the week spent, in % of its daily budget; any use counts as past a
 * budget of 0.
 */
export function budgetUsePct(facts: BudgetFacts, extraPct = 0): number {
  const usedPct = facts.usedTodayPct + extraPct;
  if (facts.budgetPct > 0) {
    return (usedPct / facts.budgetPct) * 100;
  }
  return usedPct > 0 ? Number.POSITIVE_INFINITY : 0;
}

/** A stretch of quiet hours, epoch ms. */
export interface QuietSpan {
  readonly from: number;
  readonly to: number;
}

const MINUTES_PER_DAY = MS_PER_DAY / MS_PER_MINUTE;

/** The quiet hours `now` falls in, epoch ms; undefined outside them. They may cross midnight. */
export function quietSpanOf(quiet: QuietHours | undefined, now: number): QuietSpan | undefined {
  const start = quiet === undefined ? undefined : utcMinuteOf(quiet.startUtc);
  const end = quiet === undefined ? undefined : utcMinuteOf(quiet.endUtc);
  if (start === undefined || end === undefined || start === end) {
    return undefined;
  }
  const dayStart = now - (now % MS_PER_DAY);
  const minute = Math.floor((now - dayStart) / MS_PER_MINUTE);
  if (!isMinuteInSpan(minute, start, end)) {
    return undefined;
  }
  const from = (minute >= start ? dayStart : dayStart - MS_PER_DAY) + start * MS_PER_MINUTE;
  return { from, to: from + ((end - start + MINUTES_PER_DAY) % MINUTES_PER_DAY) * MS_PER_MINUTE };
}

/**
 * True when the session's use today is past its daily budget (its lift's while lifted), or would be once it spends
 * `extraPct` more of the week.
 */
export function isPastDailyBudget(facts: BudgetFacts, extraPct = 0): boolean {
  return budgetUsePct(facts, extraPct) > 100;
}

/**
 * True when the session is past its daily budget while the team has no room today (its use at or past its in-day
 * pace, `hasRoom`), or while a leader's cut of it is in force (`holdsPastPart`, by which `teamrig budget` names its
 * holds too): only then is it held, woken for urgent work alone and
 * escalated as `budget.escalate` says (a cut escalates it whatever that says). While the team has room, a session past
 * its part uses room the others left, so no session waits while the week has room, unless its leader cut it to its
 * own part (T1616). A turn about to start counts as spent (`extraPct`, in % of the week), for the session and for the
 * team: a session with next to nothing left, idle since the night, is held before its wake, not after the wake's own
 * turn spent it; and as the quiet hours end the in-day pace is the night's use alone, so the team's room is a few
 * seconds of pace, which the wake's turn would spend at once (T1322). A leader's stop (a cut with `stop`) holds it
 * whatever its use, from the day's start on, when it has all its part left (T3455). A session the budget never holds
 * (`unheld`) is held by that stop alone (T4388). The week's stop and the pace hold hold every session, the lead and the
 * unheld ones too (T5393, T8400).
 */
export function isHeld(facts: BudgetFacts, extraPct = 0): boolean {
  if (facts.weekStop !== undefined || facts.p0Hold !== undefined || facts.cut?.stop === true) {
    return true;
  }
  if (facts.unheld) {
    return false;
  }
  return isPastDailyBudget(facts, extraPct) && holdsPastPart({ ...facts.teamDay, usedPct: facts.teamDay.usedPct + extraPct }, facts.cut !== undefined);
}

/**
 * True when the session's team is held for the day (`holdsTeamPast`, as `teamrig budget` names it) and nothing of the
 * session's own lifts it: a leader's lift or a burst in force keeps it on its own part. A turn about to start counts as
 * spent (`extraPct`), for the team's use and the in-day pace alike, as in `isHeld`.
 */
export function isTeamHeld(facts: BudgetFacts, extraPct = 0): boolean {
  if (facts.teamToday === undefined || facts.lift !== undefined || facts.burst !== undefined) {
    return false;
  }
  return holdsTeamPast({ ...facts.teamDay, usedPct: facts.teamDay.usedPct + extraPct }, facts.teamToday.usedPct + extraPct, facts.teamToday.partPct);
}

/** The quiet hours the session is in; undefined outside them, or while its lift exempts it. */
export function sessionQuietSpan(facts: BudgetFacts, quiet: QuietHours | undefined): QuietSpan | undefined {
  return facts.lift?.quietHoursExempt === true ? undefined : quietSpanOf(quiet, facts.now);
}
