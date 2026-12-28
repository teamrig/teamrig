import { errorMessage } from "../core/guards.js";
import { TabNeedStore } from "../tabs/need.js";
import { runsIn, sessionPlacesOf } from "./session-places.js";
async function deadTabsOf(runtime, store, ids) {
    const tabs = await Promise.all(ids.map(async (id) => ({ id, pid: (await store.read(id))?.pid ?? null })));
    return tabs.flatMap(({ id, pid }) => (pid === null || runtime.sessionProcesses.alive(pid) ? [] : [{ id, pid }]));
}
/**
 * Removes the tab file of each of `ids` whose tab is gone: a crash, a kill or a host restart runs no end hook, so the
 * file went on naming the ended process as working, and the pane, which lists no process, drew a dead tab as busy
 * (T7746). Both must hold: the process the file names has ended, and the session runs nowhere (`sessionPlacesOf`). A
 * starting tab has a live process and no record yet, and a host that starts its hooks through a shell leaves a dead
 * process in the file of a live session. The host's processes are listed only when some file names an ended one; when
 * they cannot be, nothing is removed. Never throws: returns why a file was not read or removed.
 */
export async function sweepDeadTabs(runtime, paths, ids) {
    const store = new TabNeedStore(runtime.files, paths);
    const problems = [];
    try {
        const dead = await deadTabsOf(runtime, store, ids);
        const found = dead.length === 0 ? undefined : await sessionPlacesOf(runtime, paths, dead.map(({ id }) => id));
        if (found === undefined) {
            return problems;
        }
        for (const { id, pid } of dead.filter((tab) => !runsIn(found.places, tab.id))) {
            try {
                // Reads the file again, so one a new start wrote since stays.
                await store.removeOf(id, pid);
            }
            catch (error) {
                problems.push(`the tab file of ${id} was not dropped, so the pane may still show it open: ${errorMessage(error)}`);
            }
        }
    }
    catch (error) {
        problems.push(`the dead tabs were not swept: ${errorMessage(error)}`);
    }
    return problems;
}
