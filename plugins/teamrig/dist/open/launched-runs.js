import { treeOf } from "../delivery/processes.js";
import { launcherCensus } from "./launcher-census.js";
/**
 * Every tab of `who` that runs its AI CLI now, read from one process listing alone (T7569): each launcher of the
 * session, with the first host program in its tree, breadth first, so a `claude -p` the session ran is never taken for
 * the tab's own. Unlike the session's record, which the start hook writes, a launcher is there from the tab's first
 * moment, so a hook that timed out or never ran hides no tab. Earliest first: a start the listing does not give sorts
 * last, then by pid. A launcher whose AI CLI is not running (between two starts, or a step that refused) is left out.
 */
export function launchedRunsOf(listed, who, isSessionProcess) {
    const rows = listed.map((entry) => ({ pid: entry.info.pid, parent: entry.info.parentPid, info: entry.info, ...(entry.startedMs === undefined ? {} : { startedMs: entry.startedMs }) }));
    const runs = launcherCensus(listed).launchers.flatMap((launcher) => {
        if (launcher.session !== who.session || (launcher.team !== undefined && launcher.team !== who.team)) {
            return [];
        }
        const host = treeOf(launcher.pid, rows).find((row) => row.pid !== launcher.pid && isSessionProcess(row.info));
        return host === undefined ? [] : [{ launcher, host: host.info }];
    });
    return [...runs].sort(earliestFirst);
}
function earliestFirst(a, b) {
    const at = (run) => run.launcher.startedMs ?? Number.POSITIVE_INFINITY;
    return at(a) === at(b) ? a.launcher.pid - b.launcher.pid : at(a) - at(b);
}
