import { isRecord } from '../core/guards.ts';
import type { HostShare, LockState, LockWaiter } from './host-lock.ts';
import { takesShipSlot } from './process-request.ts';
import { WAIT_CAUSES, type WaitCause } from './wait-cause.ts';

/**
 * One look at the host lock's line, as the dispatcher samples it once a minute (T4266, slice S0 of T4179): what ran
 * against the caps, who stood first and on what cause, and the cause every waiter's ticket named. The ledger sums a
 * step's wait only when it starts, so time spent behind the front, or with a slot free, can be put down to a cause
 * only from these samples.
 */
export interface LineSample {
  readonly v: typeof LINE_SAMPLE_FORMAT;
  /** An ISO time: when the sample was taken. */
  readonly at: string;
  readonly running: LineSampleRunning;
  /** `delivery.queue.maxHeavyParallel` and `maxSmallParallel` of the sampling team, which free capacity is told against. */
  readonly caps: LineSampleCaps;
  /** The steps in line. */
  readonly waiting: number;
  /** How many waiters named each cause at their last look; `unknown` counts the ones that named none yet (or an older kit's). */
  readonly causes: Readonly<Partial<Record<WaitCause | typeof UNKNOWN_CAUSE, number>>>;
  /** The first step in admission order; left out when nothing waits. */
  readonly front?: LineSampleFront;
}

/** What ran when the sample was taken: the lock file's holder, the heavy and small shares, and the ship-slot steps among them. */
export interface LineSampleRunning {
  /** True when a step held the lock file itself (an exclusive step, or any heavy one in `serial` admission). */
  readonly lock: boolean;
  /** Heavy steps: the lock's holder and the heavy shares. */
  readonly heavy: number;
  readonly small: number;
  /** Shares that move a main branch (`takesShipSlot`); the lock's holder names no kind, so it is not counted here. */
  readonly ship: number;
}

export interface LineSampleCaps {
  readonly heavy: number;
  readonly small: number;
}

/** The first step in line: who, what it asks and the cause its ticket named. */
export interface LineSampleFront {
  readonly id: string;
  readonly session: string;
  readonly purpose: string;
  /** Left out for a ticket that names no request (an older kit's). */
  readonly heavy?: boolean;
  readonly exclusive?: boolean;
  readonly ship: boolean;
  /** Left out before its first look, and for an older kit's ticket. */
  readonly reason?: WaitCause;
  /** An ISO time: since when it has waited on `reason`. */
  readonly since?: string;
}

/** The sample file's format; a reader skips a line of another format. */
export const LINE_SAMPLE_FORMAT = 1;

/** The cause counted for a waiter whose ticket names none. */
export const UNKNOWN_CAUSE = 'unknown';

/** What the line was when sampled: the lock's `state`, its `shares` and its `line` in admission order. */
export interface LineLook {
  readonly state: LockState;
  readonly shares: readonly HostShare[];
  readonly line: readonly LockWaiter[];
}

/** The sample of `look` taken at `now` (epoch ms) against `caps`. */
export function lineSampleOf(look: LineLook, caps: LineSampleCaps, now: number): LineSample {
  const lock = look.state.kind === 'held' || look.state.kind === 'unknown';
  const heavyShares = look.shares.filter((share) => share.heavy === true).length;
  const causes: Partial<Record<WaitCause | typeof UNKNOWN_CAUSE, number>> = {};
  for (const waiter of look.line) {
    const cause = waiter.waitingOn?.reason ?? UNKNOWN_CAUSE;
    causes[cause] = (causes[cause] ?? 0) + 1;
  }
  const first = look.line[0];
  return {
    v: LINE_SAMPLE_FORMAT,
    at: new Date(now).toISOString(),
    running: {
      lock,
      heavy: heavyShares + (lock ? 1 : 0),
      small: look.shares.length - heavyShares,
      ship: look.shares.filter((share) => takesShipSlot(share.request?.kind)).length,
    },
    caps,
    waiting: look.line.length,
    causes,
    ...(first === undefined ? {} : { front: frontOf(first) }),
  };
}

function frontOf(waiter: LockWaiter): LineSampleFront {
  const { request, waitingOn } = waiter;
  return {
    id: waiter.id,
    session: waiter.session,
    purpose: waiter.purpose,
    ...(request === undefined ? {} : { heavy: request.heavy, exclusive: request.exclusive }),
    ship: takesShipSlot(request?.kind),
    ...(waitingOn === undefined ? {} : { reason: waitingOn.reason, since: waitingOn.since }),
  };
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isCause(value: string): value is WaitCause | typeof UNKNOWN_CAUSE {
  return value === UNKNOWN_CAUSE || WAIT_CAUSES.some((cause) => cause === value);
}

function isRunning(value: unknown): value is LineSampleRunning {
  return isRecord(value) && typeof value['lock'] === 'boolean' && isCount(value['heavy']) && isCount(value['small']) && isCount(value['ship']);
}

function isCaps(value: unknown): value is LineSampleCaps {
  return isRecord(value) && isCount(value['heavy']) && isCount(value['small']);
}

function isCauses(value: unknown): value is LineSample['causes'] {
  return isRecord(value) && Object.entries(value).every(([cause, count]) => isCause(cause) && isCount(count));
}

function isFront(value: unknown): value is LineSampleFront {
  if (!isRecord(value)) {
    return false;
  }
  const { id, session, purpose, heavy, exclusive, ship, reason, since } = value;
  return (
    typeof id === 'string' &&
    typeof session === 'string' &&
    typeof purpose === 'string' &&
    (heavy === undefined || typeof heavy === 'boolean') &&
    (exclusive === undefined || typeof exclusive === 'boolean') &&
    typeof ship === 'boolean' &&
    (reason === undefined || (typeof reason === 'string' && WAIT_CAUSES.some((cause) => cause === reason))) &&
    (since === undefined || (typeof since === 'string' && !Number.isNaN(Date.parse(since))))
  );
}

/** A sample as its file stores it; a line of another format, or a damaged one, is none. */
export function isLineSample(value: unknown): value is LineSample {
  if (!isRecord(value)) {
    return false;
  }
  const { v, at, running, caps, waiting, causes, front } = value;
  return (
    v === LINE_SAMPLE_FORMAT &&
    typeof at === 'string' &&
    !Number.isNaN(Date.parse(at)) &&
    isRunning(running) &&
    isCaps(caps) &&
    isCount(waiting) &&
    isCauses(causes) &&
    (front === undefined || isFront(front))
  );
}
