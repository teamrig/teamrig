import { launchedRunsOf } from "../open/launched-runs.js";
import { measureSessions } from "../sessions/measure.js";
import { SessionRecordStore } from "../sessions/record.js";
import { sessionProcessCheckOf } from "./host.js";
/**
 * Where each of `ids`, sessions of team `paths.team`, is now: read from their start records and the host's processes,
 * and for a session no record shows running, from the tab its launcher runs (`placesOf`). Every reader that asks
 * whether a session runs reads it here, so none calls closed a tab `open` refuses to open twice (T7746). Undefined
 * when the host's processes cannot be listed, as then nothing tells a running session from a closed one.
 */
export async function sessionPlacesOf(runtime, paths, ids) {
    const records = await new SessionRecordStore(runtime.files, paths).readEach(ids);
    const rows = await runtime.memory.processes();
    return rows === undefined ? undefined : { records, places: await placesOf(runtime, paths.team, records, rows) };
}
/**
 * Each session's place from `records` and the host's process `rows`: as its record tells it, and for a session not
 * running by its record, in the AI CLI its launcher runs (`launchedRunsOf`, the earliest tab), as a start hook that
 * timed out or never ran (under a restore that opens every tab at once) wrote no record of it (T7569, T7746). Only then
 * are the session processes listed, about a second on Windows, so a team whose every session runs by its record never
 * pays for it; a listing the system refuses leaves the places as the records tell them.
 */
export async function placesOf(runtime, team, records, rows) {
    const measured = measureSessions(records, rows);
    const away = measured.flatMap((place) => (place.state === 'running' ? [] : [place.id]));
    if (away.length === 0) {
        return measured;
    }
    const listed = await runtime.sessionProcesses.list();
    if (listed === undefined) {
        return measured;
    }
    const isSessionProcess = sessionProcessCheckOf(runtime);
    const launched = new Map(away.flatMap((session) => {
        const [tab] = launchedRunsOf(listed, { session, team }, isSessionProcess);
        return tab === undefined ? [] : [[session, tab.host.pid]];
    }));
    return launched.size === 0 ? measured : measureSessions(records, rows, launched);
}
/** Whether session `id` runs, among `places`. */
export function runsIn(places, id) {
    return places.some((place) => place.id === id && place.state === 'running');
}
/**
 * Whether a tab of `who` runs its AI CLI now by its launcher (`launchedRunsOf`), whatever its record says: a restore
 * or a hand `open` started it though its start hook wrote no record. False when the system will not list its processes.
 */
export async function launchedTabRuns(runtime, who) {
    const listed = await runtime.sessionProcesses.list();
    return listed !== undefined && launchedRunsOf(listed, who, sessionProcessCheckOf(runtime)).length > 0;
}
