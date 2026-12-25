import { treeCommittedMb, treeMb } from "../delivery/memory.js";
/** The places that are running, in their order. */
export function runningPlaces(places) {
    return places.flatMap((place) => (place.state === 'running' ? [place] : []));
}
/**
 * Each session's place, in the order of `records`, from its record and the host's processes. A session runs while
 * its recorded Claude Code process is listed, did not start after the record (that is a later process given the
 * ended one's id), and no other session recorded the same process later (a /clear that bound the tab to it).
 *
 * `launched` names, per session, the AI CLI process its launcher runs now (src/open/launched-runs.ts): a session whose
 * record binds no running process runs in that one all the same, unless another session's record binds it. A start
 * hook that timed out or never ran, as under a restore that opens every tab at once, writes no record, and without this
 * every reader but `open` called a running tab closed (T7569, T7746).
 */
export function measureSessions(records, rows, launched = new Map()) {
    const owners = new Map();
    for (const [id, record] of records) {
        const owner = record === undefined ? undefined : owners.get(record.claudePid);
        if (record !== undefined && (owner === undefined || Date.parse(record.at) > owner.atMs)) {
            owners.set(record.claudePid, { id, atMs: Date.parse(record.at) });
        }
    }
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const runningAt = (id, found, pid) => ({ id, state: 'running', found, claudePid: pid, treeMb: treeMb(pid, rows), committedMb: treeCommittedMb(pid, rows) });
    return [...records].map(([id, record]) => {
        if (record !== undefined) {
            const pid = record.claudePid;
            const row = byPid.get(pid);
            const sameProcess = row !== undefined && (row.startedMs === undefined || row.startedMs <= Date.parse(record.at));
            if (sameProcess && owners.get(pid)?.id === id) {
                return runningAt(id, 'record', pid);
            }
        }
        const tab = launched.get(id);
        const tabRow = tab === undefined ? undefined : byPid.get(tab);
        if (tab !== undefined && tabRow !== undefined && !boundElsewhere(owners.get(tab), id, tabRow)) {
            return runningAt(id, 'launcher', tab);
        }
        return record === undefined ? { id, state: 'unrecorded' } : { id, state: 'closed' };
    });
}
/**
 * Whether another session's record binds the process `row`: its newest recorder is not `id`, and recorded it after it
 * started (an older record names an ended process whose id the host gave again).
 */
function boundElsewhere(owner, id, row) {
    return owner !== undefined && owner.id !== id && (row.startedMs === undefined || row.startedMs <= owner.atMs);
}
