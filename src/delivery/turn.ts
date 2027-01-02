import type { AdmissionRules } from './admission.ts';
import type { HostShare, LockHolder, LockWait, LockWaiter, StepAsk } from './host-lock.ts';
import { isHeavyShare } from './lock-records.ts';
import { sharesShipSlot, takesShipSlot, type StepKind } from './process-request.ts';

/**
 * How a step holds the host: a small share, at most `cap` small shares at once (no cap in `serial` mode, T3286), a heavy
 * share at most `cap` heavy shares at once, the whole host (the lock file), or nothing until it comes back (`away`).
 */
export type Hold = { readonly kind: 'away' } | { readonly kind: 'small'; readonly cap: number | undefined } | { readonly kind: 'heavy'; readonly cap: number } | { readonly kind: 'whole' };

/**
 * How a step that asks `ask` holds the host: nothing yet when light; the whole of it (the lock file) when exclusive; a small share when its need
 * shares, in `pipeline` mode at most `maxSmallParallel` at once; a heavy share in `pipeline` mode, at most
 * `maxHeavyParallel` at once; else the whole host.
 */
export function holdOf(ask: Pick<StepAsk, 'light' | 'exclusive' | 'need'>, rules: AdmissionRules | undefined): Hold {
  if (ask.light === true) {
    return { kind: 'away' };
  }
  if (ask.exclusive === true) {
    return { kind: 'whole' };
  }
  if (ask.need?.shares === true) {
    return { kind: 'small', cap: rules?.mode === 'pipeline' ? rules.maxSmallParallel : undefined };
  }
  return rules?.mode === 'pipeline' ? { kind: 'heavy', cap: rules.maxHeavyParallel } : { kind: 'whole' };
}

/**
 * What keeps a step from its turn before the host is looked at: `lock`, the lock's live holder or one that cannot be
 * named (undefined when it is free or stale), or `first`, the waiter first among those ahead of it. Undefined when the
 * turn is its own. An unnamed holder is passed over once `removeUnknown`, by the first in line alone.
 */
export function waitBeforeTurn(lock: LockHolder | undefined, first: LockWaiter | undefined, removeUnknown: boolean): LockWait | undefined {
  if (lock !== undefined && (lock.kind === 'held' || first !== undefined || !removeUnknown)) {
    return lock;
  }
  return first === undefined ? undefined : { kind: 'queued', first };
}

/**
 * What keeps a step in its turn from sharing the host with `others`, the steps that share it now: the ship slot, then
 * the cap of its size, then, for a heavy step that `takesEveryCore`, another such step. Undefined when it may, and for a
 * step that takes the whole host, which waits for the others only once it has the lock, or that holds nothing as it starts.
 */
export function waitOnShares(
  request: LockWaiter['request'],
  hold: Hold,
  others: readonly HostShare[],
  takesEveryCore: (kind: StepKind | undefined) => boolean,
): LockWait | undefined {
  if (hold.kind === 'whole' || hold.kind === 'away') {
    return undefined;
  }
  // Only shares need the check: a whole-lock holder (an exclusive merge or deploy) already keeps every step out.
  if (takesShipSlot(request?.kind)) {
    const running = others.filter((share) => takesShipSlot(share.request?.kind) && sharesShipSlot(share.request?.repo, request?.repo));
    if (running.length > 0) {
      return { kind: 'shipSlot', running };
    }
  }
  if (hold.kind === 'small') {
    const running = others.filter((share) => !isHeavyShare(share));
    return hold.cap !== undefined && running.length >= hold.cap ? { kind: 'smallCap', cap: hold.cap, running } : undefined;
  }
  const running = others.filter(isHeavyShare);
  if (running.length >= hold.cap) {
    return { kind: 'heavyCap', cap: hold.cap, running };
  }
  // Judged before the idle CPU: a suite still starting its workers leaves the CPU idle enough to let a second in.
  const allCore = takesEveryCore(request?.kind) ? running.filter((share) => takesEveryCore(share.request?.kind)) : [];
  return allCore.length > 0 ? { kind: 'allCore', running: allCore } : undefined;
}

/**
 * Whether a step in its turn would run beside another heavy one: it then needs `heavyIdleCpuPct` of the host's CPU idle
 * (`CpuGate`) and is fitted to what that look found, where every other step is fitted to the CPU ceiling's reading.
 */
export function isBesideHeavy(hold: Hold, others: readonly HostShare[]): boolean {
  return hold.kind === 'heavy' && others.some(isHeavyShare);
}
