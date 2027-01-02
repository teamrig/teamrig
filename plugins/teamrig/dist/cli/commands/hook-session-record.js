import { errorMessage } from "../../core/guards.js";
import { KIT_NAME } from "../../core/home.js";
import { DEFAULT_HOST } from "../../composition/adapters.js";
import { modesText } from "../../open/host-modes.js";
import { SessionRecordStore } from "../../sessions/record.js";
import { hostIdOf, hostNameOf, hostStartModesOf, recordHostNameOf } from "../host.js";
import { isLiveRunOwn, liveRunHostNameOf, liveRunOf } from "../live-run.js";
import { hookSession } from "../session-process.js";
const RECORDED = { failure: undefined, duplicate: undefined };
/** The note for a host session that runs in `modes` (undefined: unknown) while this start's environment set `unapplied`. */
function unappliedModesText(id, host, modes, unapplied) {
    const runs = modes === undefined ? `${KIT_NAME} cannot tell which modes it runs in, as no record holds its first start` : `it runs with ${modesText(modes)}, as it began`;
    return (`Session ${id} resumed a ${host} session that keeps the modes it began with, so ${modesText(unapplied)} from this start's environment does not apply: ${runs}. ` +
        `To run in them, start a fresh one: ${KIT_NAME} open ${id} --fresh.`);
}
/**
 * Records where session `id`, of a team whose sessions are `ids`, started (src/sessions/record.ts): the tab's Claude
 * Code session and its transcript (undefined: the payload named none), and its host process (`hookSession`): this
 * hook's parent where the host starts its hooks itself, else the host program above the shell the host ran the
 * hook's line in, which ends with the hook. With none found it records nothing. While the session runs in another
 * Claude Code process it keeps that one's record, so wakes and closes still find the live tab: a Claude Code that one
 * started, such as a `claude -p` run inside the session, or a fork or background job of the same conversation, says
 * nothing, and any other is told to stop. While the system cannot tell whether the recorded process still runs, it
 * keeps that record too, with a note. It never throws: a failure is the note the start shows, and the next start
 * records again.
 */
export async function recordSessionStart(runtime, kit, ids, id, hostSession, transcript, kind) {
    try {
        const sessionPid = await hookSession(runtime);
        if (sessionPid === undefined) {
            // A shell's pid would read as a session that ended the moment this hook did.
            return { failure: `${KIT_NAME} could not record the ${hostNameOf(runtime)} process of session ${id} (no ${hostNameOf(runtime)} process above this hook).`, duplicate: undefined };
        }
        const look = await liveRunOf(runtime, kit.paths, ids, id, sessionPid);
        if (look.kind === 'running') {
            const live = look.run;
            // Its own tree, a fork of its conversation or the background job it handed it to is no second one.
            return { failure: undefined, duplicate: (await isLiveRunOwn(runtime, live, sessionPid)) ? undefined : duplicateText(id, sessionPid, live, { live: liveRunHostNameOf(runtime, live), own: hostNameOf(runtime) }) };
        }
        if (look.kind === 'unknown') {
            // Overwriting it could take the record off a tab that still runs, and its wakes and closes with it (T4041).
            return {
                failure: `${KIT_NAME} kept session ${id}'s record on ${recordHostNameOf(runtime, look.record)} process ${look.pid}: ${look.why}, so it cannot tell whether that one still runs; the next start records again.`,
                duplicate: undefined,
            };
        }
        const host = hostIdOf(runtime);
        const store = new SessionRecordStore(runtime.files, kit.paths);
        const prior = await store.read(id);
        const kept = prior?.hostSession === hostSession ? prior.modes : undefined;
        const { modes, unapplied } = hostStartModesOf(runtime, kind, kept);
        const record = {
            claudePid: sessionPid,
            hostSession,
            at: new Date(runtime.clock.now()).toISOString(),
            ...(transcript === undefined ? {} : { transcript }),
            // The default host is left out, so a record reads the same to a teamrig that keeps no host.
            ...(host === DEFAULT_HOST ? {} : { host }),
            // A resume of this host session sets them again (T6048); kept from its first start (T6500); none on a host that declares none.
            ...(modes === undefined ? {} : { modes }),
        };
        await store.write(id, record);
        return unapplied === undefined ? RECORDED : { ...RECORDED, modes: unappliedModesText(id, hostNameOf(runtime), modes, unapplied) };
    }
    catch (error) {
        return { failure: `${KIT_NAME} could not record the ${hostNameOf(runtime)} process of session ${id} (${errorMessage(error)}).`, duplicate: undefined };
    }
}
/**
 * Records session `id`'s conversation at a prompt when its record names another one or is missing (T8030): under load
 * the start hook of a /clear can be cut, which left the record on the conversation before it, so the idle pass measured
 * and reopened that old one. A record already on this conversation costs the prompt one read. The rest is
 * `recordSessionStart`'s: a headless run, a fork and a second tab leave the live tab's record alone. Silent, as its notes
 * would come with every prompt; the next prompt tries again. The start's kind is unknown here, so it reads as an own start.
 */
export async function recordPromptSession(runtime, kit, ids, id, hostSession, transcript) {
    const recorded = await new SessionRecordStore(runtime.files, kit.paths).read(id).catch(() => undefined);
    if (recorded?.hostSession !== hostSession) {
        await recordSessionStart(runtime, kit, ids, id, hostSession, transcript, undefined);
    }
}
/** The line that stops process `sessionPid` of the `hosts.own` host, a second one of session `id`, which runs in `live`, a process of `hosts.live`. */
function duplicateText(id, sessionPid, live, hosts) {
    return (`STOP: session ${id} already runs in ${hosts.live} process ${live.pid}, so this ${hosts.own} (process ${sessionPid}) is a second one, ` +
        `which would work beside it on the same tasks; ${KIT_NAME} kept the session's record on the first. Do no work here: tell the user to use that tab and close this one.`);
}
