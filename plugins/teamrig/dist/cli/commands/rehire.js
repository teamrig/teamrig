import { errorMessage } from "../../core/guards.js";
import { PlainLogFile } from "../../core/log-file.js";
import { lastHostSessionOf } from "../../inbox/marks.js";
import { JsonlMarkLog } from "../../inbox/store.js";
import { resumeVerdict } from "../../hiring/rehire.js";
import { readContextTokens } from "../../refresh/usage.js";
import { contextSourceIfTold, hostNameOf, sessionTranscriptsOf } from "../host.js";
/**
 * Measures whether rehired session `id` resumes its last host session in `project`: that session is the
 * one that last read its inbox, its transcript the one the host resumes it from in `project`, its idle time that
 * file's last change and its size the context at its last turn. A failed measure starts it fresh, with why.
 */
export async function resumeVerdictOf(runtime, paths, hiring, id, project) {
    try {
        const { marks } = await new JsonlMarkLog(new PlainLogFile(runtime.files, paths.inboxMarks)).read();
        return await hostSessionVerdict(runtime, hiring, lastHostSessionOf(marks, id), project);
    }
    catch (error) {
        return unmeasured(error, hostNameOf(runtime));
    }
}
/** Whether host session `hostSession` (undefined: none on record) in `project` is small and recent enough to resume. */
export async function hostSessionVerdict(runtime, hiring, hostSession, project) {
    try {
        const last = hostSession === undefined ? undefined : await lastSessionOf(runtime, hostSession, project);
        return resumeVerdict({ host: hostNameOf(runtime), hostSession, changedAt: last?.changedAt, tokens: last?.tokens }, hiring, runtime.clock.now());
    }
    catch (error) {
        return unmeasured(error, hostNameOf(runtime));
    }
}
function unmeasured(error, host) {
    return { kind: 'fresh', detail: `its last ${host} session could not be measured: ${errorMessage(error)}` };
}
/**
 * Measures host session `hostSession` at the transcript the host resumes it from in `project`; undefined when there
 * is none, so it cannot be resumed there. It throws when a read fails.
 */
export async function lastSessionOf(runtime, hostSession, project) {
    const transcript = await sessionTranscriptsOf(runtime).resumeFileOf(project, hostSession);
    return transcript === undefined ? undefined : measureTranscript(runtime, transcript);
}
/** Measures the session transcript at `transcript`, in whatever folder it sits. It throws when a read fails. */
export async function measureTranscript(runtime, transcript) {
    const changedAt = await runtime.transcripts.changedAt(transcript);
    const source = contextSourceIfTold(runtime);
    const tokens = changedAt === undefined || source === undefined ? undefined : await readContextTokens(source, runtime.files, transcript);
    return { transcript, changedAt, tokens };
}
/** How a fresh open starts: a rehired session's on the handover its retire left, when it left one; any other's plainly. */
export function freshOpenOf(from) {
    return from?.handover === undefined ? 'open it fresh' : 'open it fresh on its handover';
}
