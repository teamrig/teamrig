import { errorMessage } from "../core/guards.js";
import { resolveKitHome } from "../core/home.js";
import { endAndWait, tabProcessOf } from "../open/end-tab.js";
import { RestoreRegistry, restoreSessionsDir } from "../restore/registry.js";
import { SessionLog } from "../sessions/log.js";
import { TabNeedStore } from "../tabs/need.js";
import { enderOf } from "./idle-check.js";
/**
 * Ends a closable session's Claude Code and its tab (asked, then forced: up to about 20 s) and logs the close in
 * `state/session-log.jsonl`, which `teamrig open` resumes from; why it was not closed, or undefined once it is. It
 * drops the session's restore entry too, as an end Claude Code records itself does: ending the tab leaves Claude Code
 * no time to record one, so a reboot's restore would take the closed session for one the shutdown killed (T1425).
 */
export async function closeSession(runtime, paths, closing) {
    const { id, by, closable } = closing;
    const { claude: cli } = closable;
    const ender = enderOf(runtime);
    const problem = await endAndWait(ender, await tabProcessOf(ender, cli), cli.pid);
    if (problem !== undefined) {
        return problem;
    }
    await new SessionLog(runtime.files, paths.sessionLog).append({
        kind: 'close',
        session: id,
        by,
        at: new Date(runtime.clock.now()).toISOString(),
        hostSession: closable.record.hostSession,
        idleMinutes: closable.idleMinutes,
        freedMb: closable.heldMb,
        folder: closable.folder,
        ...(closable.resumeStalled ? { resumeStalled: true } : {}),
    });
    await dropRestoreEntry(runtime, id, closable.record.hostSession);
    await dropTabFile(runtime, paths, id, cli.pid);
    return undefined;
}
/**
 * Removes the closed session's tab file, as its session's end would: the end leaves the AI CLI no time to run that
 * hook, so the file went on naming the ended process as working or ready, and the pane drew a closed session as live
 * (T7746). A failure only warns, as the session is closed and logged by then.
 */
async function dropTabFile(runtime, paths, id, pid) {
    try {
        await new TabNeedStore(runtime.files, paths).removeOf(id, pid);
    }
    catch (error) {
        runtime.out.stderr(`WARN the tab file of ${id} was not dropped, so the pane may still show it open: ${errorMessage(error)}`);
    }
}
/** Takes a closed session off the restore registry; a failure only warns, as the session is closed and logged by then. */
async function dropRestoreEntry(runtime, id, hostSession) {
    try {
        await new RestoreRegistry(runtime.files, restoreSessionsDir(resolveKitHome(runtime.env, runtime.userHome))).remove(hostSession);
    }
    catch (error) {
        runtime.out.stderr(`WARN the restore entry of ${id} was not dropped, so a reboot's restore may reopen it: ${errorMessage(error)}`);
    }
}
