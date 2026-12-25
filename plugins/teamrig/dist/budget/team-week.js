import { accountReadings, ACCOUNT_SCOPE, calibrationOf, crossingOf, MeterLog } from "./calibration.js";
import { ExtraLog, limitSpansOf, wAtFullOf } from "./extra.js";
import { PeriodStore } from "./period.js";
import { meteredOf, rateOf, readWeek, wSince } from "./week.js";
/**
 * The week now, read the one way every reader of it takes (the budget hooks, `teamrig budget`, a hire's price): the
 * account's lines of the meter log (`accountReadings`) and their fit (budget/calibration.ts), the account's period moved
 * on from the status line's use and the W metered at the fit's rate (budget/period.ts) and written when it changed,
 * then the week read in it with the extra-usage log (budget/extra.ts). `states` holds every usage store on the account:
 * the asking team's sessions, the use in no team and each other team's sessions, so every team reads one W per percent
 * (T1778). A percent the status line passed since the period's previous reading is logged once, as an account line with
 * that W, for the next fit: the period moved on, so no other team logs that percent. The stretches at the usage limit
 * come from the whole log, so a hook reads it once, and count the line just logged: the account stops at 100%, so the
 * hook that saw that crossing may be the last before the reset.
 */
export async function teamWeekOf(files, week, input) {
    const { budget, statusUse, states, now } = input;
    const log = new MeterLog(files, week.paths.meterLog);
    const logged = await log.read(now);
    const fitted = fittedOf(logged, week, input);
    const move = await new PeriodStore(files, week.paths.period).moveAt(budget, statusUse, now, fitted.metered);
    const period = move?.period;
    const reading = await weekIn(files, week, input, fitted, period);
    const w = period === undefined ? 0 : wSince(states, period.start, now);
    const crossing = crossingOf({ before: move?.before, period, use: statusUse, covered: reading.covered, w, readings: fitted.readings, now }, fitted.calibration.fit);
    const lines = crossing === undefined ? [] : [{ ...crossing, scope: ACCOUNT_SCOPE }];
    await log.appendAll(lines, now);
    return { ...reading, limits: limitSpansOf([...logged, ...lines]) };
}
/**
 * The week as `teamWeekOf` reads it, for a reader that must change no file (the `budget` document of `teamrig read`):
 * the period it would move to, left unwritten, and no meter line logged, so the next hook still logs the percent the
 * status line passed. Its stretches at the limit are the logged ones only.
 */
export async function peekTeamWeekOf(files, week, input) {
    const logged = await new MeterLog(files, week.paths.meterLog).read(input.now);
    const fitted = fittedOf(logged, week, input);
    const period = await new PeriodStore(files, week.paths.period).peekAt(input.budget, input.statusUse, input.now, fitted.metered);
    return { ...(await weekIn(files, week, input, fitted, period)), limits: limitSpansOf(logged) };
}
function fittedOf(logged, week, input) {
    const readings = accountReadings(logged, week.keeper);
    const calibration = calibrationOf(readings);
    return { readings, calibration, metered: meteredOf(rateOf(calibration, input.budget, undefined)?.wPerPct, input.states, input.now) };
}
/** The week read in `period` with the extra-usage log. */
async function weekIn(files, week, input, fitted, period) {
    const entries = await new ExtraLog(files, week.paths.extraLog).read();
    const wAtFull = period === undefined ? undefined : wAtFullOf(fitted.readings, period.start);
    return readWeek({ ...input, period, calibration: fitted.calibration, readings: fitted.readings, extra: { entries, wAtFull } });
}
