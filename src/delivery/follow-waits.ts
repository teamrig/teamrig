import { join } from 'node:path';
import { isRecord, isStringArray } from '../core/guards.ts';
import type { Files } from '../core/files.ts';
import type { Clock, Sleep } from '../core/lock.ts';
import type { FollowReadiness, PendingFollow } from './follows.ts';
import type { WaitTold } from './wait-log.ts';

/**
 * A step waiting on the tasks it follows (T3461), outside the host lock's line: it holds no place, no memory and no
 * ship slot, so every step in line passes it. Its record, `<lock>.after/<id>.json`, lets `teamrig pipeline` list it
 * and `teamrig withdraw` stop it: a step whose record is gone stops at its next look.
 */
export interface FollowWaiter {
  readonly id: string;
  /** The waiting process; once it is gone, the record is stale. */
  readonly pid: number;
  readonly session: string;
  /** The team whose step it is, as the teams on the host share the lock and session ids repeat between them; left out by a teamrig before T8255. */
  readonly team?: string;
  readonly purpose: string;
  /** An ISO time: when the step was queued, the place it takes in line once its tasks land. */
  readonly arrivedAt: string;
  readonly follows: readonly string[];
  /** The detached run its step runs in, when it runs in one: a dispatcher runs many steps, so its pid names no one step. */
  readonly run?: string;
  /** What it waited on at its last look; left out before its first. */
  readonly waitingOn?: { readonly text: string; readonly since: string };
}

export interface FollowWaitsPorts {
  readonly files: Files;
  readonly clock: Clock;
  /** This process, named as the waiter. */
  readonly pid: number;
  /** Whether a process still runs. */
  alive(pid: number): boolean;
  /** A new unique id. */
  newId(): string;
}

const RECORD_NAME = /^[A-Za-z0-9-]+\.json$/;

function isTime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isWaitingOn(value: unknown): value is FollowWaiter['waitingOn'] {
  return value === undefined || (isRecord(value) && typeof value['text'] === 'string' && isTime(value['since']));
}

function isFollowWaiter(value: unknown): value is FollowWaiter {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['pid'] === 'number' &&
    typeof value['session'] === 'string' &&
    (value['team'] === undefined || typeof value['team'] === 'string') &&
    typeof value['purpose'] === 'string' &&
    isTime(value['arrivedAt']) &&
    isStringArray(value['follows']) &&
    (value['run'] === undefined || typeof value['run'] === 'string') &&
    isWaitingOn(value['waitingOn'])
  );
}

function parseWaiter(text: string | undefined): FollowWaiter | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    return isFollowWaiter(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The steps waiting on the tasks they follow, one record each beside the host lock's line. */
export class FollowWaits {
  private readonly dir: string;
  private readonly ports: FollowWaitsPorts;

  constructor(lockPath: string, ports: FollowWaitsPorts) {
    this.dir = `${lockPath}.after`;
    this.ports = ports;
  }

  private pathOf(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  /** Records this process's step as waiting on `follows`. */
  async join(step: Pick<FollowWaiter, 'session' | 'team' | 'purpose' | 'arrivedAt' | 'follows' | 'run'>): Promise<FollowWaiter> {
    const waiter: FollowWaiter = { id: this.ports.newId(), pid: this.ports.pid, ...step };
    await this.ports.files.makeFolder(this.dir);
    await this.ports.files.write(this.pathOf(waiter.id), JSON.stringify(waiter));
    return waiter;
  }

  /** Says in its record what the step waits on now; false when the record is gone (withdrawn), which it does not write back. */
  async tell(waiter: FollowWaiter, text: string): Promise<boolean> {
    if (!(await this.holds(waiter.id))) {
      return false;
    }
    const waitingOn = { text, since: new Date(this.ports.clock.now()).toISOString() };
    await this.ports.files.write(this.pathOf(waiter.id), JSON.stringify({ ...waiter, waitingOn }));
    return true;
  }

  /** Whether the step's record is still there: false once it was withdrawn. */
  async holds(id: string): Promise<boolean> {
    return (await this.ports.files.read(this.pathOf(id))) !== undefined;
  }

  /** Removes the step's record; false when it was already gone, as a withdrawn step's is. */
  async leave(id: string): Promise<boolean> {
    return this.ports.files.remove(this.pathOf(id));
  }

  /** The live waiting steps, first queued first; a record whose process is gone, or unreadable, is left out. */
  async list(): Promise<FollowWaiter[]> {
    const names = (await this.ports.files.list(this.dir)).filter((name) => RECORD_NAME.test(name));
    const waiters: FollowWaiter[] = [];
    for (const name of names) {
      const waiter = parseWaiter(await this.ports.files.read(join(this.dir, name)));
      if (waiter !== undefined && this.ports.alive(waiter.pid)) {
        waiters.push(waiter);
      }
    }
    return waiters.sort((a, b) => Date.parse(a.arrivedAt) - Date.parse(b.arrivedAt));
  }

  /** Withdraws the waiting steps of `session` that `chosen` picks: removes each record, so it stops at its next look. Those removed. */
  async withdraw(session: string, chosen: (waiter: FollowWaiter) => boolean): Promise<FollowWaiter[]> {
    const done: FollowWaiter[] = [];
    for (const waiter of await this.list()) {
      if (waiter.session === session && chosen(waiter) && (await this.leave(waiter.id))) {
        done.push(waiter);
      }
    }
    return done;
  }
}

/** How the wait on followed tasks ended: the step may join the line, was refused, or was withdrawn while it waited. */
export type FollowWaitEnd = { readonly kind: 'go' } | { readonly kind: 'refused'; readonly reason: string } | { readonly kind: 'withdrawn' };

export interface FollowWaitRequest extends Pick<FollowWaiter, 'session' | 'team' | 'purpose' | 'follows' | 'arrivedAt' | 'run'> {
  readonly pollMs: number;
  /** After this long waiting, `alert` is called; the wait goes on. */
  readonly alertAfterMs: number;
}

export interface FollowWaitHooks {
  /** Reads the followed tasks again (`followReadiness`). */
  readonly look: () => Promise<FollowReadiness>;
  /** Hears each new reason to wait once, with the cause `after`. */
  readonly onWait: (told: WaitTold) => void;
  /** Tells someone of the tasks the step has long waited on; called again only once those tasks, or their owners, changed. */
  readonly alert: (pending: readonly PendingFollow[]) => Promise<void>;
  /** Once it aborts, the wait rejects with its reason at its next look, as `HostLock.acquire` does. */
  readonly stop?: AbortSignal;
}

/**
 * Waits until the tasks the step follows have landed, looking again every `pollMs`, with no time limit: a task may
 * wait on an approval or a review for hours. A step that need not wait records nothing. One that waits keeps its
 * record (`FollowWaits`) while it does, and stops once that record is withdrawn; past `alertAfterMs` it alerts, and
 * again once the tasks it waits on or their owners change, so a long wait is never silent.
 */
export async function waitForFollows(waits: FollowWaits, ports: { readonly clock: Clock; readonly sleep: Sleep }, request: FollowWaitRequest, hooks: FollowWaitHooks): Promise<FollowWaitEnd> {
  let readiness = await hooks.look();
  if (readiness.kind !== 'wait') {
    return readiness.kind === 'go' ? { kind: 'go' } : { kind: 'refused', reason: readiness.reason };
  }
  const { clock, sleep } = ports;
  const start = clock.now();
  const waiter = await waits.join(request);
  let told: string | undefined;
  let alerted: string | undefined;
  try {
    for (;;) {
      if (readiness.kind === 'go') {
        return (await waits.leave(waiter.id)) ? { kind: 'go' } : { kind: 'withdrawn' };
      }
      if (readiness.kind === 'refuse') {
        return { kind: 'refused', reason: readiness.reason };
      }
      if (readiness.reason !== told) {
        told = readiness.reason;
        hooks.onWait({ cause: 'after', text: readiness.reason });
        if (!(await waits.tell(waiter, readiness.reason))) {
          return { kind: 'withdrawn' };
        }
      }
      const owners = readiness.pending.map(({ id, owner }) => `${id} ${owner}`).join(', ');
      if (owners !== alerted && clock.now() - start >= request.alertAfterMs) {
        alerted = owners;
        await hooks.alert(readiness.pending);
      }
      await sleep(request.pollMs);
      hooks.stop?.throwIfAborted();
      if (!(await waits.holds(waiter.id))) {
        return { kind: 'withdrawn' };
      }
      readiness = await hooks.look();
    }
  } finally {
    await waits.leave(waiter.id);
  }
}
