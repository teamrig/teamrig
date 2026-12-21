import { posix, win32 } from 'node:path';
import {
  samePath,
  type HostDeps,
  type HostPaths,
  type HostSessionFiles,
  type SessionTranscripts,
  type TranscriptFiles,
  type TranscriptFolders,
} from '../../../plugin-api/index.ts';

/** Subfolders under each conversation folder holding `transcript_full.jsonl`. */
const LOGS_SUBDIR = ['.system_generated', 'logs'] as const;
const TRANSCRIPT_FILE = 'transcript_full.jsonl';

/** Antigravity CLI conversation UUID, the folder name under `~/.gemini/antigravity-cli/brain/`. */
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Antigravity CLI's transcripts: `<brainDir>/<conversationId>/.system_generated/logs/transcript_full.jsonl`, where
 * `brainDir` is `~/.gemini/antigravity-cli/brain` (`paths.transcriptsFolder`). Conversations are keyed by UUID rather
 * than by project folder, and `agy --conversation <id>` resumes any conversation by its UUID.
 */
export function antigravityTranscriptFiles(
  paths: Pick<HostPaths, 'transcriptsFolder'>,
  platform: HostDeps['platform'],
): TranscriptFiles {
  return {
    of: (places, userHome) => {
      const brainDir = paths.transcriptsFolder(userHome);
      return brainDir === undefined ? undefined : antigravitySessionTranscripts(places, brainDir, platform);
    },
  };
}

/** True when `transcript` has the exact Antigravity layout `<brainDir>/<uuid>/.system_generated/logs/transcript_full.jsonl`. */
function isBrainTranscript(transcript: string, brainDir: string, platform: NodeJS.Platform): boolean {
  const path = platform === 'win32' ? win32 : posix;
  const sameSegment = (actual: string, expected: string): boolean =>
    platform === 'win32' ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
  if (!sameSegment(path.basename(transcript), TRANSCRIPT_FILE)) {
    return false;
  }
  const logsDir = path.dirname(transcript);
  if (!sameSegment(path.basename(logsDir), LOGS_SUBDIR[1])) {
    return false;
  }
  const sysDir = path.dirname(logsDir);
  if (!sameSegment(path.basename(sysDir), LOGS_SUBDIR[0])) {
    return false;
  }
  const convDir = path.dirname(sysDir);
  if (!CONVERSATION_ID.test(path.basename(convDir))) {
    return false;
  }
  return samePath(path.dirname(convDir), brainDir, platform);
}

/** The Antigravity CLI transcripts kept under `brainDir`, listed through `folders`. */
export function antigravitySessionTranscripts(
  folders: TranscriptFolders,
  brainDir: string,
  platform: NodeJS.Platform,
): SessionTranscripts {
  const path = platform === 'win32' ? win32 : posix;
  const fileOfId = (id: string): string => path.join(brainDir, id, ...LOGS_SUBDIR, TRANSCRIPT_FILE);

  const findById = async (hostSession: string): Promise<string | undefined> => {
    if (!CONVERSATION_ID.test(hostSession)) {
      return undefined;
    }
    const file = fileOfId(hostSession);
    return (await folders.changedAt(file)) === undefined ? undefined : file;
  };

  return {
    sessionsSince: async (since) => {
      const entries = (await folders.entries(brainDir)).filter((entry) => entry.folder && CONVERSATION_ID.test(entry.name));
      const found: HostSessionFiles[] = [];
      for (const entry of entries) {
        const file = fileOfId(entry.name);
        const changedAt = await folders.changedAt(file);
        if (changedAt !== undefined && changedAt >= since) {
          found.push({ hostSession: entry.name, main: [file], subagents: [] });
        }
      }
      return found.sort((a, b) => (a.hostSession < b.hostSession ? -1 : a.hostSession > b.hostSession ? 1 : 0));
    },
    fileOf: (hostSession) => findById(hostSession),
    // `agy --conversation <id>` resumes a conversation by its UUID from any folder.
    resumeFileOf: (_project, hostSession) => findById(hostSession),
    // Antigravity brain transcripts are keyed by UUID and their lines carry no project folder.
    newestIn: () => Promise.resolve(undefined),
    lastWriteOf: async (hostSessions) => {
      let last: number | undefined;
      for (const id of new Set(hostSessions)) {
        if (!CONVERSATION_ID.test(id)) {
          continue;
        }
        const changedAt = await folders.changedAt(fileOfId(id));
        if (changedAt !== undefined) {
          last = last === undefined ? changedAt : Math.max(last, changedAt);
        }
      }
      return last;
    },
    resumeFolderOf: (transcript, _tail, project) => (isBrainTranscript(transcript, brainDir, platform) ? project : undefined),
  };
}
