import { join } from 'node:path';
import { ENV } from "../core/home.js";
import { MS_PER_MINUTE } from "../core/time.js";
import { TRIM_CARD_HOURS } from "../register/week-trim-card.js";
import { dayStartAt } from "../wake/day-start.js";
/** The team day of `now` by `wake.dayStartUtc`; with none, the calendar day on the team's clock, from `now`. */
export function trimDayOf(zone, dayStartUtc, now) {
    const start = (dayStartUtc === undefined ? undefined : dayStartAt(dayStartUtc, now)) ?? now;
    return { start, day: zone.day(new Date(start)) };
}
/** When a day's card defaults: the day start plus {@link TRIM_CARD_HOURS}, epoch ms. */
export function trimDeadlineOf(day) {
    return day.start + TRIM_CARD_HOURS * 60 * MS_PER_MINUTE;
}
/** Where each started run that failed to start is told, since a hidden program's output goes nowhere. */
export function trimRunLogOf(kit) {
    return join(kit.paths.weekTrims, 'runs.log');
}
/**
 * Starts `trim day` once for the stage of the team day `now` falls in, unless `budget.weekTrim` is off. The marker
 * takes another extension than a day's record, so the record readers skip it. A failed start is logged, not retried:
 * the next stage's run settles what this one left.
 */
export async function startWeekTrim(runtime, kit, team, now) {
    if (team.mode === 'off') {
        return;
    }
    const start = dayStartAt(team.dayStartUtc, now);
    if (start === undefined) {
        return;
    }
    const day = { start, day: team.zone.day(new Date(start)) };
    const stage = now >= trimDeadlineOf(day) ? 'deadline' : 'day';
    const marker = join(kit.paths.weekTrims, `${day.day}.${stage}.started`);
    // Read first: every wake check of every tab comes here, and a create writes a file each time, even when it loses.
    if ((await runtime.files.read(marker)) !== undefined || !(await runtime.files.createExclusive(marker, `${team.session}\n`))) {
        return;
    }
    const { node, script } = runtime.self;
    const started = await runtime.processes.startHidden({
        command: node,
        args: [script, 'trim', 'day', '--session', team.session],
        cwd: runtime.cwd,
        env: { ...runtime.env, [ENV.team]: kit.paths.team },
    });
    if (started.kind !== 'started') {
        const why = started.kind === 'missing' ? 'node was not found' : started.error;
        await runtime.files.append(trimRunLogOf(kit), `${new Date(now).toISOString()} ${day.day} ${stage}: FAILED to start: ${why}\n`);
    }
}
