import type { Files } from '../core/files.ts';
import { isRecord, isStringArray } from '../core/guards.ts';
import { parseObject, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';
import type { Mutex } from '../core/lock.ts';

/**
 * The ledger of what the outside texts held back from the team name, one file in the team state: a read that holds a
 * text keeps its names, and the check of every post looks for them. The names are kept as keys
 * (outside-text/withheld-names.ts `heldKeys`), so a session that opens the file reads no word of an outsider.
 */

/** The format of the file this code reads and writes; a file in another format reads as damaged. */
export const WITHHELD_FORMAT = 1;

/** The most keys one part of a thread keeps, so one thread cannot push the others out of the ledger. */
export const WITHHELD_KEYS = 1_000;

/** The most parts of threads the ledger keeps, the newest by their read: under 4 MB with every one of them full. */
export const WITHHELD_ENTRIES = 200;

/** What of a thread was read: a pull request's title and body, or the comments. */
export type WithheldPart = 'text' | 'comments';

/** The keys of one part of one thread, by the thread's ref (`seenRef`), and when it was read. */
export interface WithheldEntry {
  readonly ref: string;
  readonly part: WithheldPart;
  readonly at: number;
  readonly keys: readonly string[];
}

/** One read of a part. `whole` is false for a page of it, which says nothing of the names on the other pages. */
export interface WithheldRead extends WithheldEntry {
  readonly whole: boolean;
}

/** The ledger as read. `damaged`: some of the file could not be read, so names may be missing from it. */
export interface Withheld {
  readonly entries: readonly WithheldEntry[];
  readonly damaged: boolean;
}

export function parseWithheld(text: string): Withheld {
  const record = parseObject(text.trim());
  const list = record?.[VERSION_FIELD] === WITHHELD_FORMAT ? record['entries'] : undefined;
  if (!Array.isArray(list)) {
    return { entries: [], damaged: true };
  }
  const entries = list.flatMap(entryOf);
  return { entries, damaged: entries.length !== list.length };
}

function entryOf(value: unknown): WithheldEntry[] {
  if (!isRecord(value)) {
    return [];
  }
  const { ref, part, at, keys } = value;
  return typeof ref === 'string' && (part === 'text' || part === 'comments') && typeof at === 'number' && Number.isFinite(at) && isStringArray(keys)
    ? [{ ref, part, at, keys }]
    : [];
}

export function formatWithheld(entries: readonly WithheldEntry[]): string {
  return toJsonlLine({ [VERSION_FIELD]: WITHHELD_FORMAT, entries });
}

function isSamePart(one: WithheldEntry, other: WithheldEntry): boolean {
  return one.ref === other.ref && one.part === other.part;
}

/**
 * `entries` after `read`: a whole read stands in place of its part's entry, so a name edited out leaves the ledger, and
 * a page only adds to it. The newest `WITHHELD_ENTRIES` stay, and a part with no key has no entry.
 */
export function withheldAfter(entries: readonly WithheldEntry[], read: WithheldRead): { readonly entries: readonly WithheldEntry[]; readonly dropped: number } {
  const { ref, part, at, whole } = read;
  const before = whole ? [] : entries.filter((entry) => isSamePart(entry, read)).flatMap((entry) => entry.keys);
  const keys = [...new Set([...before, ...read.keys])];
  const others = entries.filter((entry) => !isSamePart(entry, read));
  const kept = keys.length === 0 ? [] : [{ ref, part, at, keys: keys.slice(0, WITHHELD_KEYS) }];
  return {
    entries: [...kept, ...others].sort((one, other) => other.at - one.at).slice(0, WITHHELD_ENTRIES),
    dropped: Math.max(0, keys.length - WITHHELD_KEYS),
  };
}

/** Read and written under a lock, unlike a session's read marks: two reads at once could lose one's names, and with them a hold. */
export class WithheldStore {
  private readonly files: Pick<Files, 'read' | 'write'>;
  private readonly path: string;
  private readonly mutex: Mutex;

  constructor(files: Pick<Files, 'read' | 'write'>, path: string, mutex: Mutex) {
    this.files = files;
    this.path = path;
    this.mutex = mutex;
  }

  /** The ledger as the file holds it now; nothing is held where no text was held yet. */
  async read(): Promise<Withheld> {
    const text = await this.files.read(this.path);
    return text === undefined ? { entries: [], damaged: false } : parseWithheld(text);
  }

  /**
   * Keeps what `read` found, and gives how many keys it dropped over `WITHHELD_KEYS`. A read that held nothing, of a
   * part with no entry, takes no lock and writes nothing.
   */
  async keep(read: WithheldRead): Promise<number> {
    if (read.keys.length === 0 && !(await this.read()).entries.some((entry) => isSamePart(entry, read))) {
      return 0;
    }
    return this.mutex.run(async () => {
      const next = withheldAfter((await this.read()).entries, read);
      await this.files.write(this.path, formatWithheld(next.entries));
      return next.dropped;
    });
  }
}
