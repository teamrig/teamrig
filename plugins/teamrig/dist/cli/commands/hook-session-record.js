import { errorMessage } from "../../core/guards.js";
import { KIT_NAME } from "../../core/home.js";
import { DEFAULT_HOST } from "../../composition/adapters.js";
import { SessionRecordStore } from "../../sessions/record.js";
import { hostIdOf, hostNameOf, recordedModesOf, recordHostNameOf } from "../host.js";
import { isLiveRunOwn, liveRunOf } from "../live-run.js";
import { hookSession } from "../session-process.js";
const RECORDED = { failure: undefined, duplicate: undefined };
/**
 * Records where session `id`, of a team whose sessions are `ids`, started (src/sessions/record.ts): the tab's Claude
 * Code session and its transcript (undefined: the payload named none), and its host process (`hookSession`): this
 * hook's parent where the host starts its hooks itself, else the host program above the shell the host ran the
 * hook's line in, which ends with the hook. With none found it records nothing. While the session runs in another
 * Claude Code process it keeps that one's record, so wakes and closes still find the live tab: a Claude Code that one
 * started, such as a `claude -p` run inside the session, or a fork or background job of the same conversation, says
 * nothing, and any other is told to stop. It never
 * throws: a failure is the note the start shows, and the next start records again.
 */
export async function recordSessionStart(runtime, kit, ids, id, hostSession, transcript) {
    try {
        const sessionPid = await hookSession(runtime);
        if (sessionPid === undefined) {
            // A shell's pid would read as a session that ended the moment this hook did.
            return { failure: `${KIT_NAME} could not record the ${hostNameOf(runtime)} process of session ${id} (no ${hostNameOf(runtime)} process above this hook).`, duplicate: undefined };
        }
        const live = await liveRunOf(runtime, kit.paths, ids, id, sessionPid);
        if (live !== undefined) {
            // Its own tree, a fork of its conversation or the background job it handed it to is no second one.
            return { failure: undefined, duplicate: (await isLiveRunOwn(runtime, live, sessionPid)) ? undefined : duplicateText(id, sessionPid, live, { live: recordHostNameOf(runtime, live.record), own: hostNameOf(runtime) }) };
        }
        const host = hostIdOf(runtime);
        const modes = recordedModesOf(runtime);
        const record = {
            claudePid: sessionPid,
            hostSession,
            at: new Date(runtime.clock.now()).toISOString(),
            ...(transcript === undefined ? {} : { transcript }),
            // The default host is left out, so a record reads the same to a teamrig that keeps no host.
            ...(host === DEFAULT_HOST ? {} : { host }),
            // A resume of this host session sets them again (T6048); a host that declares none records none.
            ...(modes === undefined ? {} : { modes }),
        };
        await new SessionRecordStore(runtime.files, kit.paths).write(id, record);
        return RECORDED;
    }
    catch (error) {
        return { failure: `${KIT_NAME} could not record the ${hostNameOf(runtime)} process of session ${id} (${errorMessage(error)}).`, duplicate: undefined };
    }
}
/** The line that stops process `sessionPid` of the `hosts.own` host, a second one of session `id`, which runs in `live`, a process of `hosts.live`. */
function duplicateText(id, sessionPid, live, hosts) {
    return (`STOP: session ${id} already runs in ${hosts.live} process ${live.claudePid}, so this ${hosts.own} (process ${sessionPid}) is a second one, ` +
        `which would work beside it on the same tasks; ${KIT_NAME} kept the session's record on the first. Do no work here: tell the user to use that tab and close this one.`);
}
