import { isMinuteInSpan, MS_PER_DAY, MS_PER_MINUTE, utcMinuteOf } from "../core/time.js";
import { holdsPastPart, holdsTeamPast } from "./pace.js";
/** The week's stop at `weekUsedPct` against `targetPct`: in force from the line on, undefined below it. */
export function weekStopOf(weekUsedPct, targetPct, resetAt) {
    return weekUsedPct >= targetPct ? { usedPct: weekUsedPct, linePct: targetPct, resetAt } : undefined;
}
/**
 * The session's use today, with `extraPct` more of the week spent, in % of its daily budget; any use counts as past a
 * budget of 0.
 */
export function budgetUsePct(facts, extraPct = 0) {
    const usedPct = facts.usedTodayPct + extraPct;
    if (facts.budgetPct > 0) {
        return (usedPct / facts.budgetPct) * 100;
    }
    return usedPct > 0 ? Number.POSITIVE_INFINITY : 0;
}
const MINUTES_PER_DAY = MS_PER_DAY / MS_PER_MINUTE;
/** The quiet hours `now` falls in, epoch ms; undefined outside them. They may cross midnight. */
export function quietSpanOf(quiet, now) {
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
export function isPastDailyBudget(facts, extraPct = 0) {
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
 * (`unheld`) is held by that stop alone (T4388). The week's stop holds every session, the lead and the unheld ones too
 * (T5393).
 */
export function isHeld(facts, extraPct = 0) {
    if (facts.weekStop !== undefined || facts.cut?.stop === true) {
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
export function isTeamHeld(facts, extraPct = 0) {
    if (facts.teamToday === undefined || facts.lift !== undefined || facts.burst !== undefined) {
        return false;
    }
    return holdsTeamPast({ ...facts.teamDay, usedPct: facts.teamDay.usedPct + extraPct }, facts.teamToday.usedPct + extraPct, facts.teamToday.partPct);
}
/** The quiet hours the session is in; undefined outside them, or while its lift exempts it. */
export function sessionQuietSpan(facts, quiet) {
    return facts.lift?.quietHoursExempt === true ? undefined : quietSpanOf(quiet, facts.now);
}
