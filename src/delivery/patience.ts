import type { LockWait, LockWaiter } from './host-lock.ts';

/**
 * The ids of the steps a waiter stands behind at one look: the waiters ahead, the lock's holder and the steps it
 * waits for, the steps sharing the host, its own session's steps running at its cap, the heavy or the small steps at
 * their cap, the step holding the ship slot.
 */
export function standingBehind(ahead: readonly LockWaiter[], holder: LockWait): Set<string> {
  const ids = new Set(ahead.map((waiter) => waiter.id));
  switch (holder.kind) {
    case 'held':
      ids.add(holder.info.id);
      for (const share of holder.waitsFor ?? []) {
        ids.add(share.id);
      }
      break;
    case 'queued':
      ids.add(holder.first.id);
      break;
    case 'draining':
    case 'memory':
    case 'commit':
      for (const share of holder.shares) {
        ids.add(share.id);
      }
      break;
    case 'sessionCap':
    case 'heavyCap':
    case 'smallCap':
    case 'cpu':
    case 'allCore':
    case 'shipSlot':
      for (const info of holder.running) {
        ids.add(info.id);
      }
      break;
    case 'unknown':
    case 'admitting':
    case 'full':
    case 'cutoff':
      break;
  }
  return ids;
}

/** Whether `wait` is for the host's CPU, or behind a step that waits for it: no step's end is due then, and the wait does not run out (T8427). */
export function waitsForCpu(wait: LockWait): boolean {
  return wait.kind === 'full' || (wait.kind === 'queued' && wait.first.waitingOn?.reason === 'cpu');
}

/**
 * When a wait runs out: `maxWaitMs` after its line last moved, so a step far back in a line that keeps moving waits on
 * while the oldest work goes first. The line moved when a step this one stood behind at its last look (a waiter ahead,
 * the lock's holder, a small step sharing the host) is gone at this one. For a step that outlasts the running ones, a
 * step running on the host once half the wait is gone starts it again ({@link startAgain}).
 */
export class Patience {
  private readonly maxWaitMs: number;
  private movedAt: number;
  private behind: ReadonlySet<string> = new Set();

  constructor(start: number, maxWaitMs: number) {
    this.movedAt = start;
    this.maxWaitMs = maxWaitMs;
  }

  get deadline(): number {
    return this.movedAt + this.maxWaitMs;
  }

  /** Takes in one look at `now`, the steps this one stands behind then; true when the line moved since the last look. */
  look(behind: ReadonlySet<string>, now: number): boolean {
    const moved = [...this.behind].some((id) => !behind.has(id));
    this.behind = behind;
    if (moved) {
      this.movedAt = now;
    }
    return moved;
  }

  /** Whether half the wait or more is gone at `now`. */
  halfGone(now: number): boolean {
    return now - this.movedAt >= this.maxWaitMs / 2;
  }

  /**
   * Starts the wait again from `now`, for a wait running out while a step still runs. False, changing nothing, for a wait
   * of no length, whose step asked not to wait at all.
   */
  startAgain(now: number): boolean {
    if (this.maxWaitMs <= 0) {
      return false;
    }
    this.movedAt = now;
    return true;
  }

  /**
   * A hold on the whole line until `until` (the queue cutoff): the wait runs out no sooner than `maxWaitMs` after it, and
   * the steps stood behind are forgotten, as the line takes up again from there. True when that moved the wait's end.
   */
  holdUntil(until: number): boolean {
    this.behind = new Set();
    if (until <= this.movedAt) {
      return false;
    }
    this.movedAt = until;
    return true;
  }
}
