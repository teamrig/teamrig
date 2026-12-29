import { QUEUE_TTL_MARGIN_MINUTES } from '../config/defaults.ts';
import { cpuWorkersOf } from '../core/cpu-workers.ts';
import type { Env } from '../core/home.ts';
import { fitOfWorkers, type CpuFit } from './cpu.ts';
import type { HostLockInfo } from './host-lock.ts';

/**
 * The time limit of a step fitted to the host's idle cores (T7734): with fewer workers it takes longer, so a limit set
 * for an idle host would kill it at work.
 */

const MINUTE_MS = 60_000;

/** What a step fitted to the idle cores ran with, as its ledger records keep it. */
export interface FittedRun {
  /** How many processes it was told to run at once (`TEAMRIG_CPU_WORKERS`). */
  readonly cpuWorkers: number;
  /** The minutes it could run before it was killed. */
  readonly maxRunMinutes: number;
}

/** A step's time limit, and what its mark carries of it: nothing for a step run as usual. */
export interface RunLimit {
  readonly minutes: number;
  readonly mark: { readonly fitted?: FittedRun };
}

/** The host lock a step runs under, and the fit it was taken with. */
export interface FittedTaking {
  readonly lock: Pick<HostLockInfo, 'expiresAt'>;
  readonly fit?: CpuFit | undefined;
}

/**
 * The limit of a step that starts at `now` under `taken`, `baseMinutes` being its limit on an idle host: stretched by
 * its fit as far as the lock's time left allows, less the margin a lock outlives its step by, and never under
 * `baseMinutes`. Ask it per command: the commands a merge or a deploy runs in turn share one lock's time.
 */
export function runLimitOf(baseMinutes: number, taken: FittedTaking, now: number): RunLimit {
  const { fit, lock } = taken;
  if (fit === undefined) {
    return { minutes: baseMinutes, mark: {} };
  }
  const left = (Date.parse(lock.expiresAt) - now) / MINUTE_MS - QUEUE_TTL_MARGIN_MINUTES;
  const minutes = Math.max(baseMinutes, Math.floor(Math.min(baseMinutes * fit.stretch, left)));
  return { minutes, mark: { fitted: { cpuWorkers: fit.workers, maxRunMinutes: minutes } } };
}

/**
 * The limit in minutes of a step that runs inside a fitted one, which hands it only its worker count: `baseMinutes`
 * stretched as that count stretches its parent's. The parent's own limit still ends both.
 */
export function nestedRunMinutes(baseMinutes: number, env: Env, cores: number): number {
  const workers = cpuWorkersOf(env);
  return workers === undefined || workers >= cores ? baseMinutes : Math.floor(baseMinutes * fitOfWorkers(workers, cores).stretch);
}
