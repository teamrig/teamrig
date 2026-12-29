import { availableParallelism, cpus } from 'node:os';
import type { Sleep } from '../core/lock.ts';
import type { StepKind } from './process-request.ts';

const MINUTE_MS = 60_000;

/** The most a fitted step's time limit is stretched: a step still running at three times its limit hangs more likely than it is slow. */
const MAX_STRETCH = 3;

/** The CPU time the host's cores have spent since it started, summed over every core, in ms: idle, and in all. */
export interface CpuTimes {
  readonly idleMs: number;
  readonly totalMs: number;
}

/** The host's CPU as a queued step reads it. */
export interface HostCpu {
  /** The CPU time spent so far; two reads apart give the share of it idle between them. */
  times(): CpuTimes;
  /** How many processes the host runs at once: its logical cores, or fewer where this process may not use them all. */
  cores(): number;
}

/** The host's CPU through node's `os.cpus()`, each core's user, nice, sys, idle and irq time summed. */
export function nodeHostCpu(): HostCpu {
  return {
    times: () => {
      let idleMs = 0;
      let totalMs = 0;
      for (const { times } of cpus()) {
        idleMs += times.idle;
        totalMs += times.user + times.nice + times.sys + times.idle + times.irq;
      }
      return { idleMs, totalMs };
    },
    cores: () => availableParallelism(),
  };
}

/** The `delivery.queue` key that sets the idle share a look needs. */
export type CpuKey = 'heavyIdleCpuPct' | 'busyIdleCpuPct';

/** A look that found the host too busy: `idlePct` of its CPU time was idle between the reads, `needPct` needed as `key` sets. */
export interface CpuShort {
  readonly kind: 'cpu';
  readonly key: CpuKey;
  readonly idlePct: number;
  readonly needPct: number;
}

/**
 * What one look found: room for the step, or a host too busy for it; `idlePct` the share of CPU time idle between the
 * reads, left out of a room look that measured none (the gate off, or a CPU time that did not move).
 */
export type CpuLook = { readonly kind: 'room'; readonly idlePct?: number } | CpuShort;

/**
 * How a step let in on a busy host is fitted to its idle cores (T7734): `workers`, how many processes it should run at
 * once, and `stretch`, how many times its usual time limit it gets, since fewer workers take longer.
 */
export interface CpuFit {
  readonly workers: number;
  readonly stretch: number;
}

/** The fit of a step told to run `workers` processes at once on a host of `cores`. */
export function fitOfWorkers(workers: number, cores: number): CpuFit {
  return { workers, stretch: Math.min(MAX_STRETCH, cores / workers) };
}

/** The host's idle CPU as a step was let in on it. */
export interface StartIdleCpu {
  /** The share of the host's CPU time idle in the look that let the step in, a whole percent; left out when no look measured it. */
  readonly startIdleCpuPct?: number;
  /** The step's fit to that idle share; left out on a host idle enough to run it as usual. */
  readonly fit?: CpuFit;
}

/** `from`'s {@link StartIdleCpu} alone, to hand on from a lock taken to the step's mark and its record. */
export function startIdleOf(from: StartIdleCpu): StartIdleCpu {
  return {
    ...(from.startIdleCpuPct === undefined ? {} : { startIdleCpuPct: from.startIdleCpuPct }),
    ...(from.fit === undefined ? {} : { fit: from.fit }),
  };
}

/** The `delivery.queue` keys the CPU gate reads. */
export interface CpuGateConfig {
  readonly heavyIdleCpuPct: number;
  readonly busyIdleCpuPct: number;
  readonly cpuWaitMinutes: number;
  readonly allCoreKinds: readonly StepKind[];
}

/**
 * The CPU is read twice this far apart: a test run fans out over every core in bursts, so a shorter gap catches a lull
 * or a burst alone.
 */
export const CPU_READ_GAP_MS = 2_000;

/** The share of CPU time idle from `before` to `after`, rounded to a whole percent; undefined when the host's CPU time did not move between them. */
export function idlePctBetween(before: CpuTimes, after: CpuTimes): number | undefined {
  const totalMs = after.totalMs - before.totalMs;
  return totalMs <= 0 ? undefined : Math.round(((after.idleMs - before.idleMs) * 100) / totalMs);
}

/** The share of the host's CPU time idle over one gap of `CPU_READ_GAP_MS` from now, as {@link idlePctBetween} gives it. */
export async function idlePctOver(cpu: HostCpu, sleep: Sleep): Promise<number | undefined> {
  const before = cpu.times();
  await sleep(CPU_READ_GAP_MS);
  return idlePctBetween(before, cpu.times());
}

/**
 * Whether the host has CPU room for one more step: the share of CPU time idle between two reads `CPU_READ_GAP_MS` apart
 * is at least what the look needs. {@link look} is a heavy step's beside another heavy one (T2700), needing
 * `heavyIdleCpuPct`: two steps each fanning a test run out over every core slow both until their wall-clock limits
 * fire, which memory alone does not show. {@link busyLook} is any other step's (T7734), needing only `busyIdleCpuPct`,
 * as a program teamrig did not start can hold every core; the lock bounds that wait by {@link busyWaitMs}. A need of 0
 * lets every step in unread, `heavyIdleCpuPct` 0 turning both looks off, and so does a host whose CPU time did not move
 * between the reads (nothing to judge by).
 *
 * A step of one of `allCoreKinds` (`delivery.queue.allCoreKinds`, T6513) runs a runner that starts a worker per core,
 * so it takes the whole host's CPU share: a second such step waits for it, whatever the idle reading, which a suite
 * still starting up (its workers not yet busy) would pass.
 */
export class CpuGate {
  /** The longest a step waits on {@link busyLook}, from its first wait on it. */
  readonly busyWaitMs: number;
  private readonly heavyPct: number;
  private readonly busyPct: number;
  private readonly cpu: HostCpu;
  private readonly sleep: Sleep;
  private readonly allCoreKinds: ReadonlySet<StepKind>;

  constructor(cpu: HostCpu, sleep: Sleep, config: CpuGateConfig) {
    this.cpu = cpu;
    this.sleep = sleep;
    this.heavyPct = config.heavyIdleCpuPct;
    this.busyPct = config.heavyIdleCpuPct === 0 ? 0 : config.busyIdleCpuPct;
    this.busyWaitMs = config.cpuWaitMinutes * MINUTE_MS;
    this.allCoreKinds = new Set(config.allCoreKinds);
  }

  /** Whether a step of `kind` takes every core (one of `allCoreKinds`); a step with no known kind does not. */
  takesEveryCore(kind: StepKind | undefined): boolean {
    return kind !== undefined && this.allCoreKinds.has(kind);
  }

  /**
   * The {@link StartIdleCpu} of a step `look` let in; empty when it took no look, or its look measured nothing. The step
   * is fitted to the idle cores when less than `heavyIdleCpuPct` was idle, the share below which a step that starts a
   * worker per core slows itself and the work beside it; 0 there turns the fit off with the looks.
   */
  startIdleOf(look: CpuLook | undefined): StartIdleCpu {
    if (look?.idlePct === undefined) {
      return {};
    }
    const fit = this.fitOf(look.idlePct);
    return { startIdleCpuPct: look.idlePct, ...(fit === undefined ? {} : { fit }) };
  }

  private fitOf(idlePct: number): CpuFit | undefined {
    if (idlePct >= this.heavyPct) {
      return undefined;
    }
    const cores = this.cpu.cores();
    return fitOfWorkers(Math.max(1, Math.floor((cores * idlePct) / 100)), cores);
  }

  /** One look for a heavy step beside another heavy one. */
  async look(): Promise<CpuLook> {
    return this.lookFor('heavyIdleCpuPct', this.heavyPct);
  }

  /** One look for a small step, or a heavy one with no other heavy step beside it. */
  async busyLook(): Promise<CpuLook> {
    return this.lookFor('busyIdleCpuPct', this.busyPct);
  }

  private async lookFor(key: CpuKey, needPct: number): Promise<CpuLook> {
    if (needPct === 0) {
      return { kind: 'room' };
    }
    const idlePct = await idlePctOver(this.cpu, this.sleep);
    if (idlePct === undefined) {
      return { kind: 'room' };
    }
    return idlePct >= needPct ? { kind: 'room', idlePct } : { kind: 'cpu', key, idlePct, needPct };
  }
}
