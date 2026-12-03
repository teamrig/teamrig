import { posix, win32, type PlatformPath } from 'node:path';
import type { HostDeps, HostSessionFiles, SessionTranscripts, TranscriptFiles, TranscriptPlaces } from '../../../plugin-api/index.ts';
import { errorCode, isRecord, recordField, samePath, stringField } from '../../../plugin-api/index.ts';
import { codexHomeOf } from './codex-home.ts';

/** The folder in Codex's own folder that holds its rollouts, one dated folder per day a session started. */
const SESSIONS_FOLDER = 'sessions';
const YEAR = /^\d{4}$/;
const MONTH_OR_DAY = /^\d{2}$/;
/** `rollout-<start, %Y-%m-%dT%H-%M-%S>-<thread id>.jsonl`; the id is the one `codex resume <id>` takes. */
const ROLLOUT_NAME = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
/**
 * How much of a rollout's start is read for its first line, the `session_meta` that names the folder it ran in. That
 * line carries the base instructions (21 KB in the recorded sample, T6195 rollout-sample.md), so this leaves room.
 */
const FIRST_LINE_BYTES = 256 * 1024;

/** One rollout: its path, the thread it records and when it last changed. */
interface Rollout {
  readonly path: string;
  readonly hostSession: string;
  readonly changedAt: number;
}

/**
 * Codex CLI's transcripts: `<Codex's own folder>/sessions/YYYY/MM/DD/rollout-<start>-<thread id>.jsonl`, filed by the
 * day a session started, not by its folder. A resume appends to the same rollout (T6195 rollout-sample.md, step 2),
 * so a thread has one file, and the folder it ran in is only in that file's first line.
 */
export function codexTranscriptFiles(env: HostDeps['env'], platform: HostDeps['platform']): TranscriptFiles {
  const homeOf = codexHomeOf(env, platform);
  const path = platform === 'win32' ? win32 : posix;
  return {
    of: (places, userHome) => codexSessionTranscripts(places, path.join(homeOf(userHome), SESSIONS_FOLDER), platform),
  };
}

/** The Codex rollouts kept under `sessionsDir`, found through `places`. */
export function codexSessionTranscripts(places: TranscriptPlaces, sessionsDir: string, platform: NodeJS.Platform): SessionTranscripts {
  const path = platform === 'win32' ? win32 : posix;
  const rollouts = (): AsyncGenerator<Rollout> => rolloutsIn(places, sessionsDir, path);
  const firstOf = async (hostSession: string): Promise<string | undefined> => {
    for await (const rollout of rollouts()) {
      if (rollout.hostSession === hostSession) {
        return rollout.path;
      }
    }
    return undefined;
  };
  return {
    sessionsSince: async (since) => {
      const byId = new Map<string, string[]>();
      for await (const rollout of rollouts()) {
        if (rollout.changedAt >= since) {
          byId.set(rollout.hostSession, [...(byId.get(rollout.hostSession) ?? []), rollout.path]);
        }
      }
      // A helper Codex starts writes a rollout of its own, counted here as its own session: no recorded helper
      // rollout shows yet how it names its parent.
      return [...byId.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([hostSession, main]): HostSessionFiles => ({ hostSession, main: main.sort(), subagents: [] }));
    },
    // `codex resume <id>` finds a thread by its id from any folder, so the project does not narrow either.
    fileOf: (hostSession) => firstOf(hostSession),
    resumeFileOf: (_project, hostSession) => firstOf(hostSession),
    newestIn: async (project) => {
      const all: Rollout[] = [];
      for await (const rollout of rollouts()) {
        all.push(rollout);
      }
      for (const rollout of all.sort((a, b) => b.changedAt - a.changedAt)) {
        const cwd = await startFolderOf(places, rollout.path);
        if (cwd !== undefined && samePath(cwd, project, platform)) {
          return rollout.path;
        }
      }
      return undefined;
    },
    lastWriteOf: async (hostSessions) => {
      const left = new Set(hostSessions);
      let last: number | undefined;
      if (left.size === 0) {
        return last;
      }
      for await (const rollout of rollouts()) {
        if (left.delete(rollout.hostSession)) {
          last = Math.max(last ?? rollout.changedAt, rollout.changedAt);
          if (left.size === 0) {
            break;
          }
        }
      }
      return last;
    },
    resumeFolderOf: (transcript, _tail, project) => (ROLLOUT_NAME.test(path.basename(transcript)) ? project : undefined),
  };
}

/** Every rollout under `sessionsDir`, newest day first and, within a day, the latest start first. */
async function* rolloutsIn(places: TranscriptPlaces, sessionsDir: string, path: PlatformPath): AsyncGenerator<Rollout> {
  for (const year of await foldersIn(places, sessionsDir, YEAR)) {
    for (const month of await foldersIn(places, path.join(sessionsDir, year), MONTH_OR_DAY)) {
      for (const day of await foldersIn(places, path.join(sessionsDir, year, month), MONTH_OR_DAY)) {
        const dayDir = path.join(sessionsDir, year, month, day);
        const files = (await places.entries(dayDir)).filter((entry) => !entry.folder).sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
        for (const file of files) {
          const hostSession = ROLLOUT_NAME.exec(file.name)?.[1];
          if (hostSession !== undefined) {
            yield { path: path.join(dayDir, file.name), hostSession, changedAt: file.changedAt };
          }
        }
      }
    }
  }
}

/** The names of the folders in `dir` that match `name`, latest first. */
async function foldersIn(places: TranscriptPlaces, dir: string, name: RegExp): Promise<string[]> {
  return (await places.entries(dir))
    .filter((entry) => entry.folder && name.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

/**
 * The folder a rollout's session started in, from its first line's `session_meta`; undefined when that line is not
 * one, is cut off, or the file went away since it was listed.
 */
async function startFolderOf(places: TranscriptPlaces, rollout: string): Promise<string | undefined> {
  let head: Uint8Array;
  try {
    head = await places.read(rollout, 0, FIRST_LINE_BYTES);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  const text = new TextDecoder().decode(head);
  const end = text.indexOf('\n');
  if (end < 0) {
    return undefined;
  }
  let line: unknown;
  try {
    line = JSON.parse(text.slice(0, end));
  } catch {
    return undefined;
  }
  if (!isRecord(line) || stringField(line, 'type') !== 'session_meta') {
    return undefined;
  }
  const payload = recordField(line, 'payload');
  return payload === undefined ? undefined : stringField(payload, 'cwd');
}
