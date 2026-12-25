import { startLimit, type Limit } from './steps.ts';

const MINUTE_MS = 60_000;

/** The least time a step holds the whole host before it is told on: a kind that takes seconds would alert on noise. */
export const HOLD_ALERT_FLOOR_MS = 10 * MINUTE_MS;

/** How often a step past its threshold that does not hold the whole host just then is looked at again. */
export const HOLD_RELOOK_MS = MINUTE_MS;

/**
 * How long a step may hold the whole host before the lead is told: `factor` times the usual run time of its kind, at
 * least {@link HOLD_ALERT_FLOOR_MS}. Undefined, so never told, with a factor of 0 or a kind with no usual time yet.
 */
export function holdThresholdMs(usualMs: number | undefined, factor: number): number | undefined {
  return usualMs === undefined || factor === 0 ? undefined : Math.max(usualMs * factor, HOLD_ALERT_FLOOR_MS);
}

/** What a hold watch reads and tells. */
export interface HoldWatchPorts {
  now(): number;
  /** The ms the step has spent with its share set aside, which do not count as held (`HostLock.awayMs`). */
  awayMs(): Promise<number>;
  /** Whether the step holds the whole host at this moment. */
  holdsHost(): Promise<boolean>;
  /** Tells that the step has held the host for `heldMs`; it handles its own failures. */
  alert(heldMs: number): Promise<void>;
}

/** A running step's hold watch; `stop` ends it once the step has ended, after an alert already being posted. */
export interface HoldWatch {
  stop(): Promise<void>;
}

/**
 * Alerts once when a step started now has held the whole host for `thresholdMs` (T7859). A step past it that does not
 * hold the host just then (a `--light` step before its command steps back) is looked at again every
 * {@link HOLD_RELOOK_MS}; a holder that cannot be read counts as not held.
 */
export function watchHold(ports: HoldWatchPorts, thresholdMs: number): HoldWatch {
  const startedAt = ports.now();
  let stopped = false;
  let looking: Promise<void> = Promise.resolve();
  let limit: Limit;
  const awayMs = (): Promise<number> => ports.awayMs().catch(() => 0);
  const look = async (): Promise<void> => {
    const holds = await ports.holdsHost().catch(() => false);
    const heldMs = ports.now() - startedAt - (await awayMs());
    if (stopped) {
      return;
    }
    if (holds && heldMs >= thresholdMs) {
      await ports.alert(heldMs);
    } else {
      wait(HOLD_RELOOK_MS, undefined);
    }
  };
  const wait = (ms: number, away: (() => Promise<number>) | undefined): void => {
    limit = startLimit(ms, away, () => (looking = look()), ports.now);
  };
  wait(thresholdMs, awayMs);
  return {
    stop: async () => {
      stopped = true;
      limit.stop();
      await looking;
    },
  };
}
