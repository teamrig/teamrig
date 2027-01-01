import { availableParallelism, cpus } from 'node:os';
import type { Sleep } from '../core/lock.ts';
import type { StepKind } from './process-request.ts';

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

/** A look that found the host too busy: `idlePct` of its CPU time was idle between the reads, `needPct` needed (`delivery.queue.heavyIdleCpuPct`). */
export interface CpuShort {
  readonly kind: 'cpu';
  readonly idlePct: number;
  readonly needPct: number;
}

/**
 * What one look found: room for the step, or a host too busy for it; `idlePct` the share of CPU time idle between the
 * reads, left out of a room look that measured none (the gate off, or a CPU time that did not move).
 */
export type CpuLook = { readonly kind: 'room'; readonly idlePct?: number } | CpuShort;

/**
 * How many processes a step should run at once, `workers`, and how many times its usual time limit it gets, `stretch`.
 * A step let in on a busy host is fitted to its idle cores (T7734), with more time as fewer workers take longer; a heavy
 * one on an idler host is only kept under the CPU ceiling ({@link cappedAt}), with its usual time: stretch 1.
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
  /** The step's fit to that idle share, or its cap alone; left out for a step that runs as usual. */
  readonly fit?: CpuFit;
}

/** `startIdle` of a step that may run at most `cap` processes at once, however idle the host; as it is with no cap. */
export function cappedAt(startIdle: StartIdleCpu, cap: number | undefined): StartIdleCpu {
  if (cap === undefined) {
    return startIdle;
  }
  const { fit } = startIdle;
  return { ...startIdle, fit: fit === undefined ? { workers: cap, stretch: 1 } : { ...fit, workers: Math.min(fit.workers, cap) } };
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
 * Whether the host has CPU room for a heavy step beside another heavy one (T2700): the share of CPU time idle between two
 * reads `CPU_READ_GAP_MS` apart is at least `heavyIdleCpuPct`. Two steps each fanning a test run out over every core slow
 * both until their wall-clock limits fire, which memory alone does not show. A need of 0 lets every step in unread, and
 * so does a host whose CPU time did not move between the reads (nothing to judge by). Whether the host has room for any
 * start at all is the CPU ceiling's to say (`CpuCeiling`).
 *
 * A step of one of `allCoreKinds` (`delivery.queue.allCoreKinds`, T6513) runs a runner that starts a worker per core,
 * so it takes the whole host's CPU share: a second such step waits for it, whatever the idle reading, which a suite
 * still starting up (its workers not yet busy) would pass.
 */
export class CpuGate {
  private readonly heavyPct: number;
  private readonly cpu: HostCpu;
  private readonly sleep: Sleep;
  private readonly allCoreKinds: ReadonlySet<StepKind>;

  constructor(cpu: HostCpu, sleep: Sleep, config: CpuGateConfig) {
    this.cpu = cpu;
    this.sleep = sleep;
    this.heavyPct = config.heavyIdleCpuPct;
    this.allCoreKinds = new Set(config.allCoreKinds);
  }

  /** Whether a step of `kind` takes every core (one of `allCoreKinds`); a step with no known kind does not. */
  takesEveryCore(kind: StepKind | undefined): boolean {
    return kind !== undefined && this.allCoreKinds.has(kind);
  }

  /**
   * The {@link StartIdleCpu} of a step `look` let in; empty when it took no look, or its look measured nothing. The step
   * is fitted to the idle cores when less than `heavyIdleCpuPct` was idle, the share below which a step that starts a
   * worker per core slows itself and the work beside it; 0 there turns the fit off with the look.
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
    return this.judge(this.heavyPct === 0 ? undefined : await idlePctOver(this.cpu, this.sleep));
  }

  /** What {@link look} finds in `idlePct`, read before. Undefined, a CPU time that did not move, has room. */
  judge(idlePct: number | undefined): CpuLook {
    const needPct = this.heavyPct;
    if (needPct === 0 || idlePct === undefined) {
      return { kind: 'room' };
    }
    return idlePct >= needPct ? { kind: 'room', idlePct } : { kind: 'cpu', idlePct, needPct };
  }
}
