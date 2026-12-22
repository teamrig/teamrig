import { errorMessage } from "../core/guards.js";
import { hooksOff } from "../restore/hooks-off.js";
import { RestoreRegistry, restoreSessionsDir } from "../restore/registry.js";
import { replyAtEnd } from "../restore/transcript-end.js";
/** The judgement's reads over `sources`. */
export function hooksOffReads(sources) {
    const registry = new RestoreRegistry(sources.files, restoreSessionsDir(sources.kitHome));
    const { reader, transcripts } = sources;
    return {
        entry: (hostSession) => registry.read(hostSession),
        changedAt: (path) => transcripts.changedAt(path),
        replyAtEnd: (path) => (reader === undefined ? Promise.resolve(undefined) : replyAtEnd(transcripts, reader, path)),
    };
}
/**
 * Whether the session `hostSession` runs with its hooks off at `now`; a read that fails is told through `warn` and
 * answers false, never breaking the status bar (a session id no file may be named by throws in the registry).
 */
export async function hooksOffShown(reads, warn, hostSession, transcriptPath, now) {
    try {
        return await hooksOff(reads, hostSession, transcriptPath, now);
    }
    catch (error) {
        warn(`teamrig statusline: whether the session's hooks run was not read: ${errorMessage(error)}`);
        return false;
    }
}
