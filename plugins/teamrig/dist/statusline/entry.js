import { storeSnapshot } from "../budget/snapshot-save.js";
import { effortOfStatus, snapshotOfStatus, statusLineText, transcriptOfStatus } from "../budget/snapshot.js";
import { errorMessage } from "../core/guards.js";
import { isUnsupported } from "../ports/host/unsupported.js";
import { contextPathOf, isContextFresh, parseContext } from "./context.js";
import { hooksOffReads, hooksOffShown } from "./hooks-off-read.js";
import { pacePctOf, statusLineView } from "./view.js";
const SLOW = { kind: 'slow' };
/** The command name the entry's warnings go under, the same as the full command's so a reader sees one status line. */
const WHO = 'teamrig statusline';
/** The session's kept context when it still holds for a refresh in `cwd` at `now`; undefined for none, a broken one, a stale one or a failed read. */
async function freshContext(deps, sessionId, cwd, now) {
    try {
        const text = await deps.files.read(contextPathOf(deps.kitHome, sessionId));
        const context = text === undefined ? undefined : parseContext(text);
        return context !== undefined && (await isContextFresh(deps.files, context, cwd, now)) ? context : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Shows the status line for status input `input` from the session's kept context, `--pass` printing the input again
 * instead, as `statusline` in cli/commands/budget.ts does; `slow` when that context is missing or no longer holds.
 */
export async function statusLineFromContext(deps, input, pass) {
    const { statusLine, usage } = deps.host;
    if (isUnsupported(statusLine)) {
        return SLOW;
    }
    const now = deps.now();
    const snapshot = snapshotOfStatus({ statusLine, usage }, input, now);
    if (snapshot === undefined) {
        return SLOW;
    }
    const context = await freshContext(deps, snapshot.sessionId, snapshot.cwd, now);
    if (context === undefined) {
        return SLOW;
    }
    const stderr = [];
    const warn = (line) => {
        stderr.push(line);
    };
    try {
        await storeSnapshot({ files: deps.files, now: deps.now, warn }, context.snapshotDir, snapshot, WHO);
    }
    catch (error) {
        warn(`${WHO}: the snapshot was not saved: ${errorMessage(error)}`);
    }
    if (pass) {
        return { kind: 'shown', stdout: input.replace(/\r?\n$/, ''), stderr };
    }
    const dir = snapshot.cwd === '' ? deps.cwd : snapshot.cwd;
    const pacePct = await pacePctOf(deps.files, warn, deps.now(), snapshot, context.show, context.pace);
    const reads = hooksOffReads({ files: deps.files, kitHome: deps.kitHome, transcripts: deps.transcripts, reader: deps.host.transcripts });
    const hooksOff = await hooksOffShown(reads, warn, snapshot.sessionId, transcriptOfStatus(statusLine, input), deps.now());
    const reading = { host: deps.host.name, effort: effortOfStatus(statusLine, input), pacePct, meeting: context.meeting, rush: context.rush, hooksOff };
    return { kind: 'shown', stdout: statusLineText(snapshot, statusLineView(deps.checkout, dir, context.show, reading)), stderr };
}
