import { availableParallelism, cpus } from 'node:os';
const MINUTE_MS = 60_000;
/** The most a fitted step's time limit is stretched: a step still running at three times its limit hangs more likely than it is slow. */
const MAX_STRETCH = 3;
/** The host's CPU through node's `os.cpus()`, each core's user, nice, sys, idle and irq time summed. */
export function nodeHostCpu() {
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
/** The fit of a step told to run `workers` processes at once on a host of `cores`. */
export function fitOfWorkers(workers, cores) {
    return { workers, stretch: Math.min(MAX_STRETCH, cores / workers) };
}
/** `from`'s {@link StartIdleCpu} alone, to hand on from a lock taken to the step's mark and its record. */
export function startIdleOf(from) {
    return {
        ...(from.startIdleCpuPct === undefined ? {} : { startIdleCpuPct: from.startIdleCpuPct }),
        ...(from.fit === undefined ? {} : { fit: from.fit }),
    };
}
/**
 * The CPU is read twice this far apart: a test run fans out over every core in bursts, so a shorter gap catches a lull
 * or a burst alone.
 */
export const CPU_READ_GAP_MS = 2_000;
/** The share of CPU time idle from `before` to `after`, rounded to a whole percent; undefined when the host's CPU time did not move between them. */
export function idlePctBetween(before, after) {
    const totalMs = after.totalMs - before.totalMs;
    return totalMs <= 0 ? undefined : Math.round(((after.idleMs - before.idleMs) * 100) / totalMs);
}
/** The share of the host's CPU time idle over one gap of `CPU_READ_GAP_MS` from now, as {@link idlePctBetween} gives it. */
export async function idlePctOver(cpu, sleep) {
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
    busyWaitMs;
    heavyPct;
    busyPct;
    cpu;
    sleep;
    allCoreKinds;
    constructor(cpu, sleep, config) {
        this.cpu = cpu;
        this.sleep = sleep;
        this.heavyPct = config.heavyIdleCpuPct;
        this.busyPct = config.heavyIdleCpuPct === 0 ? 0 : config.busyIdleCpuPct;
        this.busyWaitMs = config.cpuWaitMinutes * MINUTE_MS;
        this.allCoreKinds = new Set(config.allCoreKinds);
    }
    /** Whether a step of `kind` takes every core (one of `allCoreKinds`); a step with no known kind does not. */
    takesEveryCore(kind) {
        return kind !== undefined && this.allCoreKinds.has(kind);
    }
    /**
     * The {@link StartIdleCpu} of a step `look` let in; empty when it took no look, or its look measured nothing. The step
     * is fitted to the idle cores when less than `heavyIdleCpuPct` was idle, the share below which a step that starts a
     * worker per core slows itself and the work beside it; 0 there turns the fit off with the looks.
     */
    startIdleOf(look) {
        if (look?.idlePct === undefined) {
            return {};
        }
        const fit = this.fitOf(look.idlePct);
        return { startIdleCpuPct: look.idlePct, ...(fit === undefined ? {} : { fit }) };
    }
    fitOf(idlePct) {
        if (idlePct >= this.heavyPct) {
            return undefined;
        }
        const cores = this.cpu.cores();
        return fitOfWorkers(Math.max(1, Math.floor((cores * idlePct) / 100)), cores);
    }
    /** One look for a heavy step beside another heavy one. */
    async look() {
        return this.lookFor('heavyIdleCpuPct', this.heavyPct);
    }
    /** One look for a small step, or a heavy one with no other heavy step beside it. */
    async busyLook() {
        return this.lookFor('busyIdleCpuPct', this.busyPct);
    }
    async lookFor(key, needPct) {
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
