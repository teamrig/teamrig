import { discoverTranscripts, findTranscript, lastWriteOf, newestProjectTranscript, projectTranscriptPath } from '../../../budget/discover.ts';
import type { HostPaths, SessionTranscripts, TranscriptFiles, TranscriptFolders } from '../../../ports/host/index.ts';
import { resumeFolderOf } from '../../../sessions/resume-folder.ts';

/**
 * Claude Code's transcripts: `<transcripts folder>/<project slug>/<session>.jsonl`, its subagents' under
 * `<session>/subagents/`, in the transcripts folder its paths name for the person.
 */
export function transcriptFiles(paths: Pick<HostPaths, 'transcriptsFolder'>, platform: NodeJS.Platform): TranscriptFiles {
  return {
    of: (folders, userHome) => {
      const projectsDir = paths.transcriptsFolder(userHome);
      return projectsDir === undefined ? undefined : claudeSessionTranscripts(folders, projectsDir, platform);
    },
  };
}

/** The Claude Code transcripts kept in `projectsDir`, one folder per project, listed through `folders`. */
export function claudeSessionTranscripts(folders: TranscriptFolders, projectsDir: string, platform: NodeJS.Platform): SessionTranscripts {
  return {
    sessionsSince: (since) => discoverTranscripts(folders, projectsDir, since),
    fileOf: (hostSession, project) => findTranscript(folders, projectsDir, project, hostSession),
    fileIn: (project, hostSession) => projectTranscriptPath(projectsDir, project, hostSession),
    newestIn: (project) => newestProjectTranscript(folders, projectsDir, project),
    lastWriteOf: (hostSessions) => lastWriteOf(folders, projectsDir, hostSessions),
    resumeFolderOf: (transcript, tail, project) => resumeFolderOf(transcript, tail, project, projectsDir, platform),
  };
}
