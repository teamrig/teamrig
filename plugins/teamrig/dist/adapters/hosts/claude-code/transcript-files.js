import { resumeFolderOf } from "./resume-folder.js";
import { discoverTranscripts, findTranscript, lastWriteOf, newestProjectTranscript, projectTranscriptIn } from "./transcript-layout.js";
/**
 * Claude Code's transcripts: `<transcripts folder>/<project slug>/<session>.jsonl`, its subagents' under
 * `<session>/subagents/`, in the transcripts folder its paths name for the person.
 */
export function transcriptFiles(paths, platform) {
    return {
        of: (folders, userHome) => {
            const projectsDir = paths.transcriptsFolder(userHome);
            return projectsDir === undefined ? undefined : claudeSessionTranscripts(folders, projectsDir, platform, userHome);
        },
    };
}
/**
 * The Claude Code transcripts kept in `projectsDir`, one folder per project, listed through `folders`; a session's
 * place shows `userHome` as `~`.
 */
export function claudeSessionTranscripts(folders, projectsDir, platform, userHome) {
    return {
        sessionsSince: (since) => discoverTranscripts(folders, projectsDir, since, userHome),
        fileOf: (hostSession, project) => findTranscript(folders, projectsDir, project, hostSession),
        resumeFileOf: (project, hostSession) => projectTranscriptIn(folders, projectsDir, project, hostSession),
        newestIn: (project) => newestProjectTranscript(folders, projectsDir, project),
        lastWriteOf: (hostSessions) => lastWriteOf(folders, projectsDir, hostSessions),
        resumeFolderOf: (transcript, tail, project) => resumeFolderOf(transcript, tail, project, projectsDir, platform),
    };
}
