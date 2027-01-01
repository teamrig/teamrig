import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { errorCode } from '../core/guards.ts';
import type { Clock } from '../core/lock.ts';
import { stored } from './lock-records.ts';

/**
 * How long before its read a file must have changed last for its stamp to be relied on: two writes of one size within one
 * tick of the system's clock leave one stamp, so a file changed just now is read again at the next look.
 */
export const SETTLED_AFTER_MS = 2_000;

/** What a folder's file held when it was last read: its record, a text that is none, or nothing, as it could not be read yet. */
export type RecordState<T> = { readonly kind: 'record'; readonly record: T } | { readonly kind: 'damaged' } | { readonly kind: 'unread' };

/** One file of the folder, as last read. */
export interface RecordEntry<T> {
  readonly name: string;
  readonly state: RecordState<T>;
}

/** A file that could not be read or removed: where it is, and the system's code for why. Never its content or an error's message. */
export interface FailedEntry {
  readonly folder: string;
  readonly name: string;
  readonly code: string;
}

/** What one refresh found: whether any file came, went or changed, and the files that could not be read. */
export interface FolderLook {
  readonly changed: boolean;
  readonly failed: readonly FailedEntry[];
}

/** What a removal did: the file is gone, it stays as its text of now says it should, or the system refused. */
export type Removal = { readonly kind: 'gone' } | { readonly kind: 'kept' } | { readonly kind: 'failed'; readonly entry: FailedEntry };

/**
 * Which known files a refresh looks at: `read`, each one read again; `stamps`, each one's stamp compared; a set of names,
 * the stamps of those alone. A file not known yet, or whose stamp cannot be relied on yet, is read in all three.
 */
export type Reach = 'read' | 'stamps' | ReadonlySet<string>;

export interface RecordFolderPorts {
  readonly files: Pick<Files, 'list' | 'stamp' | 'modifiedAt' | 'read' | 'write' | 'remove'>;
  readonly clock: Clock;
}

/** What is kept of a file: its text and what that says, the stamp taken before the read, and whether the stamp can be relied on. */
interface Kept<T> {
  readonly text: string | undefined;
  readonly state: RecordState<T>;
  readonly stamp: string | undefined;
  readonly settled: boolean;
}

/** A name a message may hold: another process chose it, so it can hold line breaks or control characters. */
const PLAIN_NAME = /^[A-Za-z0-9._-]{1,120}$/;

/** `name`, an entry of `folder`, as a message tells it: itself when plain, else only that the folder holds an unusual one. */
export function entryText(folder: string, name: string): string {
  return PLAIN_NAME.test(name) ? join(folder, name) : `an entry with an unusual name in ${folder}`;
}

/**
 * The records of one folder of the host lock (its tickets, its shares, the shares set aside), kept in memory: a refresh
 * lists the folder and reads only what is new or has another stamp. Names come from the listing alone, never from a
 * folder signal. One refresh runs at a time; this process's own writes may run beside it.
 */
export class RecordFolder<T extends { readonly id: string }> {
  private readonly folder: string;
  private readonly pattern: RegExp;
  private readonly parse: (text: string) => T | undefined;
  private readonly ports: RecordFolderPorts;
  private readonly kept = new Map<string, Kept<T>>();
  /** The names this process writes or removes right now: a ticket written again is gone for a moment, which is no withdraw. */
  private readonly busy = new Set<string>();
  /** When each name was last written or removed by this process, counted in such acts. */
  private readonly ownActs = new Map<string, number>();
  private acts = 0;

  constructor(folder: string, pattern: RegExp, parse: (text: string) => T | undefined, ports: RecordFolderPorts) {
    this.folder = folder;
    this.pattern = pattern;
    this.parse = parse;
    this.ports = ports;
  }

  /** The files as last read, in the order of their names. */
  entries(): RecordEntry<T>[] {
    return [...this.kept].map(([name, { state }]) => ({ name, state })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** Whether `name` is a file this folder is known to hold. */
  has(name: string): boolean {
    return this.kept.has(name);
  }

  /**
   * Brings the entries up to date. A file that cannot be read keeps what was last read of it, is told in `failed` and is
   * read again next time; only a listing that fails throws.
   */
  async refresh(reach: Reach): Promise<FolderLook> {
    const since = this.acts;
    const names = (await this.ports.files.list(this.folder)).filter((name) => this.pattern.test(name)).sort();
    let changed = this.forgetMissing(new Set(names), since);
    const failed: FailedEntry[] = [];
    for (const name of names.filter((each) => !this.isOwn(each, since))) {
      try {
        const last = this.kept.get(name);
        if (last !== undefined && !(await this.mustRead(name, last, reach))) {
          continue;
        }
        const next = await this.load(name);
        if (!this.isOwn(name, since)) {
          changed = this.keep(name, next) || changed;
        }
      } catch (error) {
        failed.push(this.failure(name, error));
        changed = this.keepUnread(name) || changed;
      }
    }
    return { changed, failed };
  }

  /** Writes `record` as the new file `name`. */
  async add(name: string, record: T): Promise<void> {
    await this.act(name, () => this.write(name, record));
  }

  /**
   * Writes `record` over the file `name`, which is removed first: a removal that finds nothing tells that another process
   * took the file away, so it never comes back (false then).
   */
  async replace(name: string, record: T): Promise<boolean> {
    return this.act(name, async () => {
      if (!(await this.ports.files.remove(join(this.folder, name)))) {
        this.kept.delete(name);
        return false;
      }
      await this.write(name, record);
      return true;
    });
  }

  /** Removes this process's own file `name`: true when this call removed it, false when another process did first. */
  async drop(name: string): Promise<boolean> {
    return this.act(name, async () => {
      const removed = await this.ports.files.remove(join(this.folder, name));
      this.kept.delete(name);
      return removed;
    });
  }

  /**
   * Removes another step's file `name` when `isOver` says so of its text of now. Never on what is kept: a waiter may have
   * written a later end of its wait since, and a ticket removed is a step withdrawn.
   */
  async removeWhen(name: string, isOver: (state: RecordState<T>) => boolean): Promise<Removal> {
    try {
      const now = await this.load(name);
      this.keep(name, now);
      if (now === undefined) {
        return { kind: 'gone' };
      }
      if (!isOver(now.state)) {
        return { kind: 'kept' };
      }
      await this.ports.files.remove(join(this.folder, name));
      this.kept.delete(name);
      return { kind: 'gone' };
    } catch (error) {
      return { kind: 'failed', entry: this.failure(name, error) };
    }
  }

  /** Reads the file `name`; undefined when it is gone. Its stamp is taken first, so a write during the read shows at the next look. */
  private async load(name: string): Promise<Kept<T> | undefined> {
    const { files, clock } = this.ports;
    const path = join(this.folder, name);
    const startedAt = clock.now();
    const stamp = await files.stamp(path);
    const changedAt = await files.modifiedAt(path);
    const text = await files.read(path);
    if (text === undefined) {
      return undefined;
    }
    const record = this.parse(text);
    return {
      text,
      state: record === undefined ? { kind: 'damaged' } : { kind: 'record', record },
      stamp,
      settled: stamp !== undefined && changedAt !== undefined && changedAt <= startedAt - SETTLED_AFTER_MS,
    };
  }

  private async mustRead(name: string, last: Kept<T>, reach: Reach): Promise<boolean> {
    if (reach === 'read' || !last.settled) {
      return true;
    }
    return (reach === 'stamps' || reach.has(name)) && (await this.ports.files.stamp(join(this.folder, name))) !== last.stamp;
  }

  /** Keeps `next` as the file `name`, or forgets the file when it is gone: true when that says something new. */
  private keep(name: string, next: Kept<T> | undefined): boolean {
    const last = this.kept.get(name);
    if (next === undefined) {
      return this.kept.delete(name);
    }
    this.kept.set(name, next);
    return last === undefined || last.text !== next.text;
  }

  /** Keeps what was last read of the file `name`, to be read again: true when nothing was, so the file is new and unread. */
  private keepUnread(name: string): boolean {
    const last = this.kept.get(name);
    this.kept.set(name, last === undefined ? { text: undefined, state: { kind: 'unread' }, stamp: undefined, settled: false } : { ...last, settled: false });
    return last === undefined;
  }

  private forgetMissing(there: ReadonlySet<string>, since: number): boolean {
    const gone = [...this.kept.keys()].filter((name) => !there.has(name) && !this.isOwn(name, since));
    for (const name of gone) {
      this.kept.delete(name);
    }
    for (const name of [...this.ownActs.keys()].filter((each) => !there.has(each) && !this.isOwn(each, since))) {
      this.ownActs.delete(name);
    }
    return gone.length > 0;
  }

  /** Whether this process acts on `name` now, or has since its act number `since`: what a refresh begun then read of it is old. */
  private isOwn(name: string, since: number): boolean {
    return this.busy.has(name) || (this.ownActs.get(name) ?? 0) > since;
  }

  /** Runs an act of this process on its own file `name`, which no refresh looks at meanwhile. */
  private async act<R>(name: string, run: () => Promise<R>): Promise<R> {
    this.busy.add(name);
    try {
      return await run();
    } finally {
      this.acts += 1;
      this.ownActs.set(name, this.acts);
      this.busy.delete(name);
    }
  }

  /** Writes this process's own file, known by its stamp from then on: no other process writes it, so the signal of it asks for no read. */
  private async write(name: string, record: T): Promise<void> {
    const path = join(this.folder, name);
    const text = stored(record);
    await this.ports.files.write(path, text);
    const stamp = await this.ports.files.stamp(path);
    this.kept.set(name, { text, state: { kind: 'record', record }, stamp, settled: stamp !== undefined });
  }

  private failure(name: string, error: unknown): FailedEntry {
    return { folder: this.folder, name, code: errorCode(error) ?? 'no code' };
  }
}
