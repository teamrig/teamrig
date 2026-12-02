import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import type { StatusLineCache } from '../ports/host/index.ts';

/**
 * The status line's cache under the kit home, shared by `teamrig statusline` and the launcher (`LAUNCHER_SCRIPT`).
 * The core writes `fields.json`, where the host's status input holds the session id and what the line is drawn from
 * (`StatusLine.cache`). The launcher keys each run by those fields' values and keeps the core's output under
 * `lines/<session id>.json`; while the key holds and the line is younger than `CACHED_LINE_MS`, it shows that line
 * again without starting the core. A host whose port names no fields gets no `fields.json`, and the launcher then
 * runs the core at every redraw, as before.
 */

/** The cache folder's name under the kit home. */
export const STATUS_LINE_CACHE_FOLDER = 'statusline';

/** The cache's folder: `<kit home>/statusline`. */
export function statusLineCacheDir(kitHome: string): string {
  return join(kitHome, STATUS_LINE_CACHE_FOLDER);
}

/** The file naming the fields, in the cache's folder. */
export const CACHE_FIELDS_FILE = 'fields.json';
/** The folder of cached lines, one file per session, in the cache's folder. */
export const CACHED_LINES_FOLDER = 'lines';
/**
 * How long a cached line is shown again while its key holds: the parts the key does not cover (the branch, the pace
 * line, a meeting or rush mark) are at most this old. A busy session redraws several times a second.
 */
export const CACHED_LINE_MS = 20_000;
/** A cached line, or a temporary its write left, unchanged this long is removed: its session has ended. */
export const CACHED_LINE_KEPT_MS = 24 * 60 * 60 * 1000;
/** How often the cached lines are swept, claimed by the marker file's text. */
const SWEEP_EVERY_MS = 60 * 60 * 1000;
const SWEPT_FILE = '.pruned';

/**
 * The format of `fields.json` and of each cached line, as `v`. The launcher uses only files of this format and treats
 * any other as no cache: it then runs the core, so a launcher and a core of different formats never mix their files.
 */
export const STATUS_LINE_CACHE_FORMAT = 1;

/** The text of `fields.json` for these fields; undefined for a host that names none. */
export function cacheFieldsText(cache: StatusLineCache | undefined): string | undefined {
  return cache === undefined ? undefined : `${JSON.stringify({ v: STATUS_LINE_CACHE_FORMAT, session: cache.session, fields: cache.fields })}\n`;
}

/**
 * Writes `fields.json` for the host's fields, or removes it for a host that names none, so a launcher never keys by
 * fields another host named. Writes only when the text changed. Returns whether anything was written or removed.
 */
export async function publishCacheFields(files: Pick<Files, 'read' | 'write' | 'remove'>, kitHome: string, cache: StatusLineCache | undefined): Promise<boolean> {
  const path = join(statusLineCacheDir(kitHome), CACHE_FIELDS_FILE);
  const text = cacheFieldsText(cache);
  const current = await files.read(path);
  if (current === text) {
    return false;
  }
  if (text === undefined) {
    return files.remove(path);
  }
  await files.write(path, text);
  return true;
}

/**
 * Removes cached lines and temporaries unchanged for `CACHED_LINE_KEPT_MS`, at most once an hour, claimed by stamping
 * the marker first (two status lines that sweep together remove the same files, which is harmless). Returns how many
 * files it removed: 0 when no sweep was due.
 */
export async function pruneCachedLines(files: Pick<Files, 'list' | 'read' | 'write' | 'remove' | 'modifiedAt'>, kitHome: string, now: number): Promise<number> {
  const dir = join(statusLineCacheDir(kitHome), CACHED_LINES_FOLDER);
  const marker = join(dir, SWEPT_FILE);
  const swept = Date.parse((await files.read(marker)) ?? '');
  if (Number.isFinite(swept) && swept <= now && now - swept < SWEEP_EVERY_MS) {
    return 0;
  }
  await files.write(marker, new Date(now).toISOString());
  let removed = 0;
  for (const name of (await files.list(dir)).filter((entry) => entry !== SWEPT_FILE)) {
    const path = join(dir, name);
    const changedAt = await files.modifiedAt(path);
    if (changedAt !== undefined && now - changedAt > CACHED_LINE_KEPT_MS && (await files.remove(path))) {
      removed += 1;
    }
  }
  return removed;
}
