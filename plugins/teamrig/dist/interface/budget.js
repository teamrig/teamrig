import { MS_PER_WEEK } from "../core/time.js";
const iso = (at) => (at === undefined ? null : new Date(at).toISOString());
/** How far `now` is from `start` to `end`, in percent, held to 0..100; undefined for an empty span. */
function elapsedOf(start, end, now) {
    return end > start ? Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100)) : undefined;
}
/**
 * The `budget` document's body: the numbers `teamrig budget` shows, from the readings it makes and under their own
 * names, so a display tool draws them without parsing its text. A percent is of the account's week throughout. With
 * the budget off only the tree's team counts are served.
 */
export function budgetBody(input) {
    const { week, now } = input;
    const on = input.enabled && week !== undefined;
    const turns = [input.dayEnd, ...(on ? [week.reset, week.window?.reset, week.forecast?.fullAt] : []), ...(on && input.fiveHour !== undefined ? [input.fiveHour.fold.resetsAt, input.fiveHour.forecast?.fullAt] : [])];
    const after = turns.filter((at) => at !== undefined && Number.isFinite(at) && at > now);
    return {
        at: new Date(now).toISOString(),
        validUntil: new Date(after.length === 0 ? now : Math.min(...after)).toISOString(),
        enabled: input.enabled,
        week: on ? servedBudgetWeek(week, now) : null,
        today: on ? servedToday(week) : null,
        classes: on ? input.classes.map((row) => servedClass(row, week, input)) : [],
        fiveHour: on && input.fiveHour !== undefined ? servedFiveHour(input.fiveHour) : null,
        teams: input.teams.map((team) => servedTeam(team, now)),
    };
}
function servedBudgetWeek(week, now) {
    const { window, pace, forecast } = week;
    return {
        usedPct: week.usedPct ?? null,
        start: iso(window?.start),
        startPct: window?.startPct ?? null,
        reset: iso(window?.reset ?? week.reset),
        paceEnd: iso(window?.paceEnd),
        targetPct: week.targetPct,
        elapsedPct: window === undefined ? null : (elapsedOf(window.start, window.reset, now) ?? null),
        paceLinePct: pace?.linePct ?? null,
        gapPts: pace?.gapPts ?? null,
        state: pace?.state ?? null,
        rateFrom: week.rateFrom ?? null,
        covered: week.covered,
        statusAt: iso(week.statusAt),
        forecast: forecast === undefined ? null : { endPct: forecast.endPct, fullAt: iso(forecast.fullAt) },
    };
}
function servedToday(week) {
    return {
        plannedPct: week.plannedPct ?? null,
        allowancePct: week.allowancePct ?? null,
        usedPct: week.teamDay?.usedPct ?? null,
        pacePct: week.teamDay?.pacePct ?? null,
        pastLimit: week.teamDay?.pastLimit ?? false,
    };
}
function servedClass(row, week, input) {
    const noTask = row.name === input.noTaskRow;
    return {
        name: noTask ? null : row.name,
        todayPct: week.todayWPerPct === undefined ? null : row.todayW / week.todayWPerPct,
        weekPct: row.weekW === undefined || week.wPerPct === undefined ? null : row.weekW / week.wPerPct,
        sharePct: row.allocationPct ?? null,
        held: !noTask && input.held.has(row.name),
    };
}
function servedFiveHour({ fold, forecast, warn }) {
    return {
        usedPct: fold.usedPct,
        resetsAt: new Date(fold.resetsAt).toISOString(),
        at: new Date(fold.at).toISOString(),
        ptsPerHour: forecast?.ptsPerHour ?? null,
        fullAt: iso(forecast?.fullAt),
        warn,
    };
}
function servedTeam(team, now) {
    const { week } = team;
    const reset = week === null ? Number.NaN : Date.parse(week.resetsAt);
    const start = week === null || week.start === null ? reset - MS_PER_WEEK : Date.parse(week.start);
    return {
        team: team.team,
        week,
        elapsedPct: Number.isFinite(reset) ? (elapsedOf(start, reset, now) ?? null) : null,
        active: team.active,
        finishedThisWeek: team.finishedThisWeek,
    };
}
