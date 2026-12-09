import type { HostPaths, SessionTranscripts, TranscriptFiles, TranscriptFolders } from '../../../plugin-api/index.ts';
import { resumeFolderOf } from './resume-folder.ts';
import { discoverTranscripts, findTranscript, lastWriteOf, newestProjectTranscript, projectTranscriptIn } from './transcript-layout.ts';

/**
 * Claude Code's transcripts: `<transcripts folder>/<project slug>/<session>.jsonl`, its subagents' under
 * `<session>/subagents/`, in the transcripts folder its paths name for the person.
 */
export function transcriptFiles(paths: Pick<HostPaths, 'transcriptsFolder'>, platform: NodeJS.Platform): TranscriptFiles {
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
export function claudeSessionTranscripts(folders: TranscriptFolders, projectsDir: string, platform: NodeJS.Platform, userHome?: string): SessionTranscripts {
  return {
    sessionsSince: (since) => discoverTranscripts(folders, projectsDir, since, userHome),
    fileOf: (hostSession, project) => findTranscript(folders, projectsDir, project, hostSession),
    resumeFileOf: (project, hostSession) => projectTranscriptIn(folders, projectsDir, project, hostSession),
    newestIn: (project) => newestProjectTranscript(folders, projectsDir, project),
    lastWriteOf: (hostSessions) => lastWriteOf(folders, projectsDir, hostSessions),
    resumeFolderOf: (transcript, tail, project) => resumeFolderOf(transcript, tail, project, projectsDir, platform),
  };
}
