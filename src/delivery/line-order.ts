import type { RunningStep } from './admission.ts';
import type { CutoffWait, HostLockInfo, HostShare, LockWaiter } from './host-lock.ts';
import { isHeavyShare } from './lock-records.ts';
import { takesShipSlot, type LineRequest } from './process-request.ts';
import { queueCutoffSpan } from './schedule.ts';

/**
 * How long a ticket outlives its step's wait: the last look comes at the wait's end, and no other step may remove the
 * ticket meanwhile, so a step whose live ticket is gone knows it was withdrawn.
 */
export const TICKET_GRACE_MS = 10_000;

/**
 * A step running on the host now, as admission counts it: the lock's holder or a share, whether it is a small step's
 * share (T3286), and whether its share holds the ship slot (T4333; never the lock's holder, which keeps every step out).
 */
export interface RunningLock {
  readonly info: HostLockInfo;
  readonly small: boolean;
  readonly shipSlot: boolean;
  /** The repository whose slot its share holds (#1711); left out, every repository's. */
  readonly shipRepo?: string;
}

/** A ticket's `expiresAt` for a wait that runs out at `deadline`. */
export function ticketExpiry(deadline: number): string {
  return new Date(deadline + TICKET_GRACE_MS).toISOString();
}

/** Whether two line requests order a step the same: the same priority, class, share, front and rush. */
export function sameLinePlace(a: LineRequest, b: LineRequest): boolean {
  return a.priority === b.priority && a.class === b.class && a.classPct === b.classPct && a.frontAt === b.frontAt && a.rush?.goal === b.rush?.goal && a.rush?.endsAt === b.rush?.endsAt;
}

/** How many of `ahead` arrived after `own`. */
export function arrivedAfterOwn(ahead: readonly LockWaiter[], own: LockWaiter): number {
  const at = Date.parse(own.arrivedAt);
  return ahead.filter((waiter) => Date.parse(waiter.arrivedAt) > at).length;
}

/** The steps running on the host as admission counts them: the lock's live holder, when there is one, then the live shares. */
export function runningLocks(holder: HostLockInfo | undefined, shares: readonly HostShare[]): RunningLock[] {
  return [
    ...(holder === undefined ? [] : [{ info: holder, small: false, shipSlot: false }]),
    ...shares.map((share) => ({
      info: share,
      small: !isHeavyShare(share),
      shipSlot: takesShipSlot(share.request?.kind),
      ...(share.request?.repo === undefined ? {} : { shipRepo: share.request.repo }),
    })),
  ];
}

/** `running` as {@link placeInLine} reads it. */
export function runningSteps(running: readonly RunningLock[]): RunningStep[] {
  return running.map(({ info, small, shipSlot, shipRepo }) => ({ session: info.session, small, shipSlot, ...(shipRepo === undefined ? {} : { shipRepo }) }));
}

/** The queue cutoff holding a step in line at `now` ({@link StepAsk}'s `cutoffUtc`); undefined outside it, or with none set. */
export function cutoffWaitOf(cutoffUtc: string | undefined, now: number): CutoffWait | undefined {
  const span = queueCutoffSpan(now, cutoffUtc);
  return span !== undefined && now >= span.from ? { kind: 'cutoff', from: span.from, until: span.to } : undefined;
}
