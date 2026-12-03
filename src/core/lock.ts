import { setTimeout as wait } from 'node:timers/promises';
import type { Files } from './files.ts';
import { isRecord } from './guards.ts';

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A wait on an unref'd timer, which never holds the process open: for a time limit raced against work that ends on
 * its own, such as an install probe (install/steps.ts), where a finished command would otherwise wait out the limit.
 */
export const idleSleep: Sleep = async (ms) => {
  await wait(ms, undefined, { ref: false });
};

export interface LockTimings {
  /**
   * The longest a holder keeps the lock: one older than this is taken over even while a process with its pid runs,
   * since that pid may be another process's by then. A lock whose process is gone is taken over at once.
   */
  readonly ttlMs: number;
  /** How often a waiter retries. */
  readonly pollMs: number;
  /** How long a waiter tries before giving up with LockBusyError. */
  readonly waitMs: number;
}

/** Runs a task while holding exclusive access. */
export interface Mutex {
  run<T>(task: () => Promise<T>): Promise<T>;
}

export class LockBusyError extends Error {
  constructor(path: string, waitMs: number, cutByDeadline = false) {
    super(`${path} is held by another process (waited ${waitMs} ms${cutByDeadline ? ", all the hook's time limit leaves" : ''}); retry`);
    this.name = 'LockBusyError';
  }
}

export interface FileLockDeps {
  readonly files: Files;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly pid: number;
  /** Whether a process with this pid runs. */
  alive(pid: number): boolean;
  /** A new id, unique to each taking of a lock. */
  newId(): string;
  /**
   * The time (ms since the epoch) by which a wait gives up even when `waitMs` has not passed: a hook's, so a busy lock
   * never outlasts the hook's time limit (#737). Undefined waits the whole `waitMs`.
   */
  readonly deadline?: number | undefined;
}

/** A lock taken by {@link FileLock.hold}, kept until released: for a holder that runs as long as its process does. */
export interface LockHold {
  /**
   * Writes the lock's time anew, so it does not go stale while its holder runs: call it well inside `ttlMs`. False,
   * with nothing written, once the lock is no longer this hold's (another process took it over as stale).
   */
  refresh(): Promise<boolean>;
  /** Removes the lock while it is still this hold's. */
  release(): Promise<void>;
}

/** What a lock file holds: who took it, when, and the id of that taking (absent in a lock an older kit took). */
interface Holder {
  readonly pid: number | undefined;
  readonly at: number;
  readonly id: string | undefined;
}

/**
 * A cross-process lock: an exclusively created file holding `{pid, at, id}`, the id new at each taking; the file
 * appears whole or not at all (`Files.createExclusive`). A lock is stale once its process is gone, it is older than
 * `ttlMs` or it cannot be read, and a waiter then takes it over; a live holder is waited for. Waiters take over one at
 * a time, each while it holds `<lock>.takeover`, and take a stale lock by renaming it aside before reading it again,
 * never by removing it then creating one, so a lock another process took meanwhile is put back, not removed. A holder releases the lock only while it still holds its own
 * taking. A takeover guard is stale as a lock is; it is held for milliseconds, so one is stale only when its waiter
 * died mid-takeover.
 */
export class FileLock implements Mutex {
  private readonly path: string;
  private readonly guard: string;
  private readonly timings: LockTimings;
  private readonly deps: FileLockDeps;

  constructor(path: string, timings: LockTimings, deps: FileLockDeps) {
    this.path = path;
    this.guard = `${path}.takeover`;
    this.timings = timings;
    this.deps = deps;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    const id = await this.acquire();
    try {
      return await task();
    } finally {
      await this.removeIf(this.path, (text) => holderOf(text)?.id === id);
    }
  }

  /**
   * Takes the lock once, never waiting: a hold kept until released, or undefined while a live holder keeps it (or
   * another waiter is taking a stale one over). A stale lock is taken over as {@link run} takes it.
   */
  async hold(): Promise<LockHold | undefined> {
    const id = this.deps.newId();
    for (;;) {
      if (await this.create(this.path, id)) {
        return this.holdOf(id);
      }
      const seen = await this.deps.files.read(this.path);
      if (seen === undefined) {
        // Released between the create and the read: try to take it again.
        continue;
      }
      if (!this.isStale(seen) || !(await this.takeOver(seen, id))) {
        return undefined;
      }
    }
  }

  private holdOf(id: string): LockHold {
    const { files, clock, pid } = this.deps;
    return {
      refresh: async () => {
        const text = await files.read(this.path);
        if (text === undefined || holderOf(text)?.id !== id) {
          return false;
        }
        await files.write(this.path, JSON.stringify({ pid, at: clock.now(), id }));
        return true;
      },
      release: () => this.removeIf(this.path, (text) => holderOf(text)?.id === id),
    };
  }

  /** Takes the lock, waiting while another holds it; the id of this taking. */
  private async acquire(): Promise<string> {
    const { files, clock, sleep } = this.deps;
    const id = this.deps.newId();
    const startedAt = clock.now();
    const own = startedAt + this.timings.waitMs;
    const cut = this.deps.deadline !== undefined && this.deps.deadline < own;
    const deadline = cut && this.deps.deadline !== undefined ? this.deps.deadline : own;
    for (;;) {
      if (await this.create(this.path, id)) {
        return id;
      }
      const seen = await files.read(this.path);
      if (seen !== undefined && this.isStale(seen) && (await this.takeOver(seen, id))) {
        continue;
      }
      const now = clock.now();
      if (now >= deadline) {
        throw new LockBusyError(this.path, cut ? now - startedAt : this.timings.waitMs, cut);
      }
      await sleep(Math.min(this.timings.pollMs, deadline - now));
    }
  }

  /**
   * Removes the stale lock `seen` while this waiter holds the takeover guard, and only while the lock still reads
   * `seen`. False when another waiter holds the guard; a stale guard is cleared for the next try.
   */
  private async takeOver(seen: string, id: string): Promise<boolean> {
    if (!(await this.create(this.guard, id))) {
      const held = await this.deps.files.read(this.guard);
      if (held !== undefined && this.isStale(held)) {
        await this.removeIf(this.guard, (text) => text === held);
      }
      return false;
    }
    try {
      return await this.moveAsideIf(seen, id);
    } finally {
      await this.removeIf(this.guard, (text) => holderOf(text)?.id === id);
    }
  }

  /**
   * Takes the stale lock `seen` out of the way in one rename to a name of this taking's own, then judges what moved,
   * so no lock written between the judging and the taking is ever removed unread. True when the lock is free to take:
   * what moved was `seen`, or nothing was there. A lock that is no longer `seen` (its holder released it and another
   * took it meanwhile) is put back with an exclusive create and the takeover yields; if a third took the lock in that
   * moment, the one put back is lost, and its holder's release and refresh, which match their own id, change nothing.
   */
  private async moveAsideIf(seen: string, id: string): Promise<boolean> {
    const { files } = this.deps;
    const aside = `${this.path}.stale-${id}`;
    if (!(await files.move(this.path, aside))) {
      return true;
    }
    const moved = await files.read(aside);
    const stale = moved === undefined || moved === seen;
    if (!stale) {
      await files.createExclusive(this.path, moved);
    }
    await files.remove(aside);
    return stale;
  }

  /** Creates the file `path` naming this process and the taking `id`; false when it exists. */
  private async create(path: string, id: string): Promise<boolean> {
    const { files, clock, pid } = this.deps;
    return files.createExclusive(path, JSON.stringify({ pid, at: clock.now(), id }));
  }

  /** Removes the file `path` while its text still passes `still`, so a file another process wrote meanwhile stays. */
  private async removeIf(path: string, still: (text: string) => boolean): Promise<void> {
    const text = await this.deps.files.read(path);
    if (text !== undefined && still(text)) {
      await this.deps.files.remove(path);
    }
  }

  /**
   * A lock no longer protects anyone once its process is gone, it is older than `ttlMs` (its pid may be another
   * process's by now) or it cannot be read (it appears whole, so it was damaged).
   */
  private isStale(text: string): boolean {
    const holder = holderOf(text);
    if (holder === undefined) {
      return true;
    }
    const gone = holder.pid !== undefined && !this.deps.alive(holder.pid);
    return gone || this.deps.clock.now() - holder.at > this.timings.ttlMs;
  }
}

/** The holder a lock file names; undefined when it cannot be read or names no time. */
function holderOf(text: string): Holder | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const { pid, at, id } = parsed;
  if (typeof at !== 'number') {
    return undefined;
  }
  return { pid: typeof pid === 'number' ? pid : undefined, at, id: typeof id === 'string' ? id : undefined };
}
