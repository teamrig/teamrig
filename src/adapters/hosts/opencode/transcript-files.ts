import {
  errorMessage,
  isRecord,
  numberField,
  samePath,
  stringField,
  type HostDeps,
  type HostSessionFiles,
  type ProgramRunner,
  type SessionTranscripts,
  type TranscriptContent,
  type TranscriptFiles,
} from '../../../plugin-api/index.ts';
import { exportTranscript, OpenCodeExportError, opencodeRequest, readSessionExport, type OpenCodeExport } from './transcript.ts';

/** The line that lists OpenCode sessions as JSON, run through the runner teamrig hands the adapter. */
export function listArgs(): readonly string[] {
  return ['session', 'list', '--format', 'json', '--standalone'];
}

/** One session as `opencode session list --format json --standalone` names it. */
interface ListedSession {
  readonly id: string;
  readonly updated: number;
  readonly directory: string;
}

function listedSessionsOf(text: string): readonly ListedSession[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new OpenCodeExportError(`the OpenCode session list is not JSON: ${errorMessage(error)}`);
  }
  if (!Array.isArray(value)) {
    throw new OpenCodeExportError('the OpenCode session list is not a JSON list');
  }
  const sessions: ListedSession[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      throw new OpenCodeExportError('an OpenCode session list entry is not an object');
    }
    const id = stringField(item, 'id');
    const updated = numberField(item, 'updated');
    const directory = stringField(item, 'directory');
    if (id === undefined || id === '' || updated === undefined || updated < 0 || directory === undefined) {
      throw new OpenCodeExportError('an OpenCode session list entry names no id, updated time or directory');
    }
    sessions.push({ id, updated, directory });
  }
  return sessions;
}

interface LoadedSession {
  readonly listed: ListedSession;
  readonly exported: OpenCodeExport;
  readonly text: string;
  readonly changedAt: number;
}

// Eight covers a team's active tabs plus a few recent sessions in one read without re-exporting, while a long-running
// process keeps at most eight exports' text in memory; the least recently loaded session is evicted first.
export const EXPORT_CACHE_LIMIT = 8;

interface TranscriptCache {
  listed: Promise<readonly ListedSession[]> | undefined;
  readonly exports: Map<string, LoadedSession>;
}

// One run builds the host ports each time core code asks for them, so the list and export cache is shared by every
// build for the same runner and platform: one read pays for one list and one export per changed session, not one per
// port lookup. A new runner (a new process, or a test's world) starts empty.
const caches = new WeakMap<ProgramRunner, Map<HostDeps['platform'], TranscriptCache>>();

function cacheOf(run: ProgramRunner, platform: HostDeps['platform']): TranscriptCache {
  let byPlatform = caches.get(run);
  if (byPlatform === undefined) {
    byPlatform = new Map();
    caches.set(run, byPlatform);
  }
  let cache = byPlatform.get(platform);
  if (cache === undefined) {
    cache = { listed: undefined, exports: new Map() };
    byPlatform.set(platform, cache);
  }
  return cache;
}

/**
 * OpenCode's sessions: found by `opencode session list --format json --standalone`, each transcript read by
 * `opencode session export <id> --standalone` through the transcript reader's `parseExport`, and served to the core as
 * one stable append-only stream of event lines per handle. One export per handle is cached, keyed by its changedAt,
 * and every byte range is served from that cache; a list refresh drops exports of sessions no longer listed.
 */
export function opencodeTranscriptFiles(deps: Pick<HostDeps, 'run' | 'platform'>): TranscriptFiles {
  const { run, platform } = deps;
  const cache = cacheOf(run, platform);
  const exports = cache.exports;

  async function sessionsListed(refresh = false): Promise<readonly ListedSession[]> {
    let list = cache.listed;
    if (refresh || list === undefined) {
      list = (async () => {
        const result = await run(opencodeRequest(platform, listArgs()));
        if (result.end.kind !== 'exited' || result.end.code !== 0) {
          const detail = result.stderr.trim() === '' ? '' : `: ${result.stderr.trim()}`;
          throw new OpenCodeExportError(`opencode session list failed (${result.end.kind})${detail}`);
        }
        const sessions = listedSessionsOf(result.stdout);
        const present = new Set(sessions.map((one) => one.id));
        for (const id of [...exports.keys()]) {
          if (!present.has(id)) {
            exports.delete(id);
          }
        }
        return sessions;
      })();
      cache.listed = list;
    }
    return list;
  }

  async function loadedOf(session: string, updated: number): Promise<LoadedSession> {
    const cached = exports.get(session);
    if (cached !== undefined && cached.listed.updated === updated) {
      exports.delete(session);
      exports.set(session, cached);
      return cached;
    }
    const exported = await readSessionExport(run, session, platform);
    const text = exportTranscript(exported);
    const loaded: LoadedSession = {
      listed: cached?.listed.id === session ? { ...cached.listed, updated } : { id: session, updated, directory: exported.directory ?? '' },
      exported,
      text,
      changedAt: exported.updatedAt ?? updated,
    };
    exports.delete(session);
    while (EXPORT_CACHE_LIMIT <= exports.size) {
      const oldest = exports.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      exports.delete(oldest);
    }
    exports.set(session, loaded);
    return loaded;
  }

  async function sessionOf(handle: string): Promise<LoadedSession | undefined> {
    if (!handle.startsWith('opencode:')) {
      return undefined;
    }
    const session = handle.slice('opencode:'.length);
    if (session === '') {
      return undefined;
    }
    const item = (await sessionsListed()).find((one) => one.id === session);
    return item === undefined ? undefined : loadedOf(session, item.updated);
  }

  const content: TranscriptContent = {
    async size(handle) {
      const loaded = await sessionOf(handle);
      return loaded === undefined ? undefined : Buffer.byteLength(loaded.text, 'utf8');
    },
    async changedAt(handle) {
      const loaded = await sessionOf(handle);
      return loaded?.changedAt;
    },
    async read(handle, offset, length) {
      const loaded = await sessionOf(handle);
      if (loaded === undefined) {
        throw new OpenCodeExportError(`no OpenCode session transcript for handle ${handle}`);
      }
      return new Uint8Array(Buffer.from(loaded.text, 'utf8').subarray(offset, offset + length));
    },
  };

  const sessions: SessionTranscripts = {
    async sessionsSince(since) {
      const items = [...(await sessionsListed(true))];
      const recent = items.filter((item) => item.updated >= since);
      const loaded = new Map<string, LoadedSession>();
      for (const item of recent) {
        loaded.set(item.id, await loadedOf(item.id, item.updated));
      }
      const childrenByParent = new Map<string, string[]>();
      const mainIds = new Set<string>();
      for (const item of recent) {
        const parent = loaded.get(item.id)?.exported.parent;
        if (parent !== undefined && parent !== item.id) {
          const parentItem = items.find((one) => one.id === parent);
          if (parentItem !== undefined) {
            if (!loaded.has(parent)) {
              loaded.set(parent, await loadedOf(parent, parentItem.updated));
            }
            mainIds.add(parent);
            const children = childrenByParent.get(parent) ?? [];
            children.push(item.id);
            childrenByParent.set(parent, children);
            continue;
          }
        }
        mainIds.add(item.id);
      }
      const result: HostSessionFiles[] = [];
      for (const id of [...mainIds].sort()) {
        const main = loaded.get(id);
        if (main === undefined) {
          continue;
        }
        const subagents = (childrenByParent.get(id) ?? []).sort().map((child) => `opencode:${child}`);
        result.push({
          hostSession: id,
          main: [`opencode:${id}`],
          subagents,
          ...(main.exported.directory === undefined ? {} : { place: main.exported.directory }),
        });
      }
      return result;
    },
    async fileOf(hostSession) {
      const item = (await sessionsListed(true)).find((one) => one.id === hostSession);
      return item === undefined ? undefined : `opencode:${item.id}`;
    },
    async resumeFileOf(project, hostSession) {
      const item = (await sessionsListed()).find((one) => one.id === hostSession);
      if (item === undefined) {
        return undefined;
      }
      return item.directory === '' || samePath(item.directory, project, platform) ? `opencode:${item.id}` : undefined;
    },
    async newestIn(project) {
      const matching = (await sessionsListed(true)).filter((item) => samePath(item.directory, project, platform)).sort((a, b) => b.updated - a.updated);
      for (const item of matching) {
        const loaded = await loadedOf(item.id, item.updated);
        if (loaded.exported.parent === undefined) {
          return `opencode:${item.id}`;
        }
      }
      return undefined;
    },
    async lastWriteOf(hostSessions) {
      const found = (await sessionsListed()).filter((item) => hostSessions.includes(item.id));
      return found.length === 0 ? undefined : Math.max(...found.map((item) => item.updated));
    },
    resumeFolderOf: (_transcript, _tail, project) => project,
  };

  return { of: () => sessions, content: () => content };
}
