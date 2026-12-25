import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { parseObject } from '../core/jsonl.ts';
import { formatEntry, parseEntry, type TurnLogEntry } from './entry.ts';

/** An hour's file name, `2026-10-19T09.jsonl`: sortable, and with no colon, which Windows refuses in a name. */
const HOUR_FILE = /^(\d{4}-\d{2}-\d{2}T\d{2})\.jsonl$/u;
const HOUR_MS = 60 * 60_000;
/** Enough of an hour's file to hold its last entry, the longest reply included. */
const LAST_ENTRY_BYTES = 512 * 1024;

/** One hour's file of a session. */
export interface HourFile {
  /** The UTC hour it holds, as its name says it (`2026-10-19T09`). */
  readonly hour: string;
  readonly path: string;
}

/** An entry with its place in its hour's file, which stays true as the file is only appended to. */
export interface PlacedEntry {
  /** Its line's number, from 1. */
  readonly line: number;
  readonly entry: TurnLogEntry;
}

/** When the hour a file is named by ends, in ms. */
function hourEnd(hour: string): number {
  return Date.parse(`${hour}:00:00Z`) + HOUR_MS;
}

/** The UTC hour `at` falls in, as its file names it. */
export function hourOf(at: string): string {
  return new Date(at).toISOString().slice(0, 13);
}

/**
 * Each team session's prompts and replies for the last `keepHours` (`turnLog`), so the person can read what a
 * tab showed after a /clear wiped it: `<dir>/<session id>/<UTC hour>.jsonl`, one JSON line per entry
 * (`entry.ts`). An entry is only ever appended to its hour's file, and only an hour's file wholly past the kept
 * hours is removed, so no write ever rewrites a file another hook appends to. A reader still hides entries
 * older than `keepHours`, since the oldest file kept may hold some.
 */
export class TurnLog {
  private readonly files: Files;
  private readonly dir: string;

  constructor(files: Files, dir: string) {
    this.files = files;
    this.dir = dir;
  }

  append(id: string, entry: TurnLogEntry): Promise<void> {
    return this.files.append(this.pathOf(id, hourOf(entry.at)), formatEntry(entry));
  }

  /** The session's last entry: the last readable line of its newest hour's file; undefined with none. */
  async last(id: string): Promise<TurnLogEntry | undefined> {
    const newest = (await this.hours(id)).at(-1);
    if (newest === undefined) {
      return undefined;
    }
    const tail = await this.files.readTail(this.pathOf(id, newest), LAST_ENTRY_BYTES);
    const lines = tail?.split('\n') ?? [];
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const record = parseObject(lines[index]?.trim() ?? '');
      const entry = record === undefined ? undefined : parseEntry(record);
      if (entry !== undefined) {
        return entry;
      }
    }
    return undefined;
  }

  /** The sessions with a folder in the log. */
  async sessions(): Promise<readonly string[]> {
    // Only session folders: a stray file in the folder is no session, and listing it as one would throw.
    return (await this.files.list(this.dir)).filter((name) => ID_PATTERN.test(name));
  }

  /** The session's hour files that end after `since` (ms), oldest first: those `prune` keeps at that cutoff. */
  async hourFiles(id: string, since: number): Promise<readonly HourFile[]> {
    return (await this.hours(id)).filter((hour) => hourEnd(hour) > since).map((hour) => ({ hour, path: this.pathOf(id, hour) }));
  }

  /**
   * An hour file's entries at `since` (ms) or after, in the order written, each with its line number. A line that
   * cannot be read, a torn last one included, or whose time cannot, is left out; a file pruned meanwhile has none.
   */
  async entries(file: HourFile, since: number): Promise<readonly PlacedEntry[]> {
    const text = await this.files.read(file.path);
    return (text?.split('\n') ?? []).flatMap((raw, index) => {
      const record = parseObject(raw.trim());
      const entry = record === undefined ? undefined : parseEntry(record);
      // An unreadable time is NaN, which is at or after nothing.
      return entry !== undefined && Date.parse(entry.at) >= since ? [{ line: index + 1, entry }] : [];
    });
  }

  /**
   * Removes every session's hour files that end before `now` less `keepHours`; returns how many went. It only
   * lists folders, so it is cheap at every session start.
   */
  async prune(now: number, keepHours: number): Promise<number> {
    const cutoff = now - keepHours * HOUR_MS;
    let removed = 0;
    for (const id of await this.sessions()) {
      for (const hour of await this.hours(id)) {
        if (hourEnd(hour) <= cutoff) {
          await this.files.remove(this.pathOf(id, hour));
          removed += 1;
        }
      }
    }
    return removed;
  }

  private pathOf(id: string, hour: string): string {
    return join(this.dir, id, `${hour}.jsonl`);
  }

  /** The session's hours with a file, oldest first. */
  private async hours(id: string): Promise<readonly string[]> {
    const names = await this.files.list(join(this.dir, id));
    return names.flatMap((name) => HOUR_FILE.exec(name)?.slice(1, 2) ?? []).sort();
  }
}
