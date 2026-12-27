import { teamShareOf } from "./parts.js";
import { keepSummaryFile, summaryMinute, summaryPct } from "./summary-file.js";
import { formatTeamWeek, parseTeamWeek, TEAM_WEEK_FORMAT } from "./team-week-summary.js";
import { wSince } from "./week.js";
/**
 * The team's week summary (src/budget/team-week-summary.ts): its sessions' W since the week began at the week's used
 * rate (`wPerPct`), and that plus its part of what the account has left to the target (the split as is, as a surplus reads it: no day's
 * funding), on the team's account; undefined while the week, its use or the rate is unknown.
 */
export function teamWeekSummaryOf(input) {
    const { window, usedPct, wPerPct, now } = input;
    if (window === undefined || usedPct === undefined || wPerPct === undefined || wPerPct <= 0) {
        return undefined;
    }
    const teamUsedPct = wSince(input.states, window.start, now) / wPerPct;
    const leftPct = teamShareOf((Math.max(0, input.targetPct - usedPct) * input.homePartPct) / 100, input.teams.split, input.teams.others);
    return {
        account: input.account,
        usedPct: summaryPct(teamUsedPct),
        plannedPct: summaryPct(teamUsedPct + leftPct),
        accountUsedPct: summaryPct(usedPct),
        stopUsedPct: summaryPct(input.stopUsedPct ?? usedPct),
        resetsAt: window.reset,
        start: window.start,
        startPct: summaryPct(window.startPct),
        at: summaryMinute(now),
        limits: input.limits,
    };
}
/** Writes the team's week summary at `path` when that changes it, as every week summary is kept (`keepSummaryFile`); returns whether it wrote. */
export async function keepTeamWeek(files, path, summary) {
    return keepSummaryFile(files, path, formatTeamWeek(summary), TEAM_WEEK_FORMAT);
}
/** The team's week summary at `path`; undefined with no file, or one damaged or in a format this teamrig cannot read. */
export async function readTeamWeek(files, path) {
    const text = await files.read(path);
    return text === undefined ? undefined : parseTeamWeek(text);
}
/**
 * Whether the week's stop (`weekStopOf`, src/budget/holds.ts, T5393) may hold the team now, from its kept week summary
 * at `path`: the account's use as the stop reads it (`stopUsedPct`, T6258) at or past `targetPct` before the summary's
 * reset. It is the one-file check that spares a p0 wake the full budget reading, which takes thousands of file reads;
 * with no summary it cannot tell, so it says true and the full reading decides.
 */
export async function mayWeekStopHold(files, path, targetPct, now) {
    const summary = await readTeamWeek(files, path);
    return summary === undefined || ((summary.stopUsedPct ?? summary.accountUsedPct) >= targetPct && now < summary.resetsAt);
}
