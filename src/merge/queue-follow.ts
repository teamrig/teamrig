import type { Clock, Sleep } from '../core/lock.ts';
import type { HostPullStand, PullStand } from '../issues/host.ts';

/** How long a follow sleeps between two reads of the pull request. */
export const QUEUE_FOLLOW_POLL_MS = 15_000;

/** The reason a host gives for a removal that is the landing itself. */
const LANDED_REASON = 'merged';

/**
 * How a followed pull request ended (T5372): merged; dropped from the merge queue, with the host's reason; moved to
 * another head; closed unmerged; or none of these within the time given, `unread` naming why the last read failed.
 */
export type QueueEnd =
  | { readonly kind: 'merged' }
  | { readonly kind: 'dropped'; readonly reason: string | null }
  | { readonly kind: 'moved'; readonly head: string }
  | { readonly kind: 'closed' }
  | { readonly kind: 'waiting'; readonly unread: string | undefined };

/** What a follow needs: the stand read before the pull request was queued, the read to repeat, and how long to go on. */
export interface QueueFollow {
  readonly queued: PullStand;
  readonly read: () => Promise<HostPullStand>;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly waitMs: number;
}

/**
 * Follows a pull request just put in its merge queue until it ends or `waitMs` passed, reading only. A removal known
 * before it was queued is an old one, never this drop; one queued again since is still on its way. A failed read is
 * tried again at the next poll, since the landing goes on without it.
 */
export async function followQueue(follow: QueueFollow): Promise<QueueEnd> {
  const until = follow.clock.now() + follow.waitMs;
  let unread: string | undefined;
  for (;;) {
    const left = until - follow.clock.now();
    if (left <= 0) {
      return { kind: 'waiting', unread };
    }
    await follow.sleep(Math.min(left, QUEUE_FOLLOW_POLL_MS));
    const read = await follow.read();
    if (read.kind === 'read') {
      unread = undefined;
      const end = endOf(follow.queued, read.pull);
      if (end !== undefined) {
        return end;
      }
    } else {
      unread = read.kind === 'failed' ? read.reason : 'the code host shows no such pull request';
    }
  }
}

/** The end `now` shows against the stand before the queue, or undefined while the landing is still open. */
function endOf(before: PullStand, now: PullStand): QueueEnd | undefined {
  // Merged first: a host may name the landing itself as a removal.
  if (now.state === 'merged') {
    return { kind: 'merged' };
  }
  if (now.state === 'closed') {
    return { kind: 'closed' };
  }
  if (now.head !== before.head) {
    return { kind: 'moved', head: now.head };
  }
  const removal = now.lastRemoval;
  if (now.queued || removal === null || removal.id === before.lastRemoval?.id || removal.reason === LANDED_REASON) {
    return undefined;
  }
  return { kind: 'dropped', reason: removal.reason };
}
