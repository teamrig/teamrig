import type { TimeZone } from '../core/zone.ts';
import { aheadText, holderText, sharesText, type HostShare, type LockState, type LockWaiter, type WaitingOn } from './host-lock.ts';

/** The steps on the host as a view read them: the lock's state, and the live shares. */
export interface HostNow {
  readonly lock: LockState;
  readonly shares: readonly HostShare[];
}

/** The count of waiters ahead an older teamrig writes at the end of its ticket's text. */
const WRITTEN_AHEAD = /; \d+ ahead in line(?: \(\d+ arrived after this step\))?$/;

/** Who a waiter on `reason` waits for now; undefined when no one is there now, or when its ticket's own text says it all. */
function waitedForNow(reason: WaitingOn['reason'], ahead: readonly LockWaiter[], { lock, shares }: HostNow, zone: TimeZone): string | undefined {
  const [first] = ahead;
  switch (reason) {
    case 'lock':
      return lock.kind === 'held' || lock.kind === 'unknown' ? holderText(lock, zone) : undefined;
    case 'line':
      return first === undefined ? undefined : holderText({ kind: 'queued', first }, zone);
    case 'draining':
      return shares.length === 0 ? undefined : sharesText(shares, zone);
    default:
      return undefined;
  }
}

/**
 * What a waiter waits on as a view of the line shows it: its ticket names only the cause (`ticketText`), as it is
 * written again only when that changes, so the holder, the waiter next in line, the steps still sharing the host and
 * the number of waiters ahead (`HostLock.places`) are the ones of now. An older teamrig's ticket, which wrote them into
 * its text, reads the same.
 */
export function liveWaitText(on: WaitingOn, ahead: readonly LockWaiter[], host: HostNow, zone: TimeZone): string {
  const text = waitedForNow(on.reason, ahead, host, zone) ?? on.text.replace(WRITTEN_AHEAD, '');
  return `${text}${aheadText(ahead.length)}`;
}
