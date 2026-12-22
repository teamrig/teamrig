import { basename } from 'node:path';
import { paceLineOfWeek } from "../budget/pace.js";
import { parseTeamWeek } from "../budget/team-week-summary.js";
import { errorMessage } from "../core/guards.js";
/**
 * Where the team's hooks last said the week resetting at `resetsAt` counts from, and its use there; undefined with no
 * file, one of another week, or one that names no start. A failed read is told through `warn`, never breaking the
 * status bar: it is caught here so it cannot read as a snapshot that was not saved.
 */
async function keptWeekStart(files, warn, path, resetsAt) {
    try {
        const text = await files.read(path);
        const kept = text === undefined ? undefined : parseTeamWeek(text);
        return kept?.resetsAt === resetsAt && kept.start !== undefined ? { start: kept.start, startPct: kept.startPct } : undefined;
    }
    catch (error) {
        warn(`teamrig statusline: the team's week was not read: ${errorMessage(error)}`);
        return undefined;
    }
}
/**
 * Where the team's pace line stands at `now` in the week the snapshot reads, when `show` asks for it, from the start
 * the team's hooks keep, as `teamrig budget` counts: undefined outside a team (no `pace`), with no week reading, or
 * once that week reset. Only the team's week file is read, not every team's config: too much for each tick.
 */
export async function pacePctOf(files, warn, now, snapshot, show, pace) {
    const week = snapshot.rateLimits?.sevenDay ?? null;
    if (!show.pace || pace === undefined || week === null) {
        return undefined;
    }
    return paceLineOfWeek(week.resetsAt, pace.budget, now, await keptWeekStart(files, warn, pace.teamWeekPath, week.resetsAt));
}
/**
 * The session's reading and where the session in `dir` works, as far as `show` asks: the checkout is read only for a
 * branch it shows, and for the commit only on a detached HEAD.
 */
export function statusLineView(git, dir, show, reading) {
    // A branch read git did not answer shows nothing: the status line only shows it, so it never judges by it (T3384).
    const read = show.branch ? git.branch(dir) : undefined;
    const branch = read?.ok === true ? read.value : undefined;
    const commit = read?.ok === true && branch === undefined ? git.head(dir) : undefined;
    return {
        ...(reading.host === undefined ? {} : { host: reading.host }),
        ...(reading.effort === undefined ? {} : { effort: reading.effort }),
        ...(show.folder ? { folder: basename(dir) } : {}),
        ...(branch === undefined ? {} : { branch }),
        ...(commit === undefined ? {} : { commit }),
        ...(reading.pacePct === undefined ? {} : { pacePct: reading.pacePct }),
        ...(reading.meeting === undefined ? {} : { meeting: reading.meeting }),
        ...(reading.rush === undefined ? {} : { rush: reading.rush }),
        ...(reading.hooksOff ? { hooksOff: true } : {}),
    };
}
