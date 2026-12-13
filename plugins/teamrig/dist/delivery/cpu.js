import { cpus } from 'node:os';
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
    };
}
/**
 * The CPU is read twice this far apart: a test run fans out over every core in bursts, so a shorter gap catches a lull
 * or a burst alone.
 */
export const CPU_READ_GAP_MS = 2_000;
/**
 * Whether the host has CPU room for one more heavy step (T2700): the share of CPU time idle between two reads
 * `CPU_READ_GAP_MS` apart is at least `needPct` (`delivery.queue.heavyIdleCpuPct`). Two heavy steps each fanning a test
 * run out over every core slow both until their wall-clock limits fire, which memory alone does not show. A `needPct`
 * of 0 lets every step in unread, and so does a host whose CPU time did not move between the reads (nothing to judge by).
 *
 * A step of one of `allCoreKinds` (`delivery.queue.allCoreKinds`, T6513) runs a runner that starts a worker per core,
 * so it takes the whole host's CPU share: a second such step waits for it, whatever the idle reading, which a suite
 * still starting up (its workers not yet busy) would pass.
 */
export class CpuGate {
    needPct;
    cpu;
    sleep;
    allCoreKinds;
    constructor(cpu, sleep, needPct, allCoreKinds) {
        this.cpu = cpu;
        this.sleep = sleep;
        this.needPct = needPct;
        this.allCoreKinds = new Set(allCoreKinds);
    }
    /** Whether a step of `kind` takes every core (one of `allCoreKinds`); a step with no known kind does not. */
    takesEveryCore(kind) {
        return kind !== undefined && this.allCoreKinds.has(kind);
    }
    async look() {
        if (this.needPct === 0) {
            return { kind: 'room', idlePct: 100 };
        }
        const before = this.cpu.times();
        await this.sleep(CPU_READ_GAP_MS);
        const after = this.cpu.times();
        const totalMs = after.totalMs - before.totalMs;
        if (totalMs <= 0) {
            return { kind: 'room', idlePct: 100 };
        }
        const idlePct = Math.round(((after.idleMs - before.idleMs) * 100) / totalMs);
        return idlePct >= this.needPct ? { kind: 'room', idlePct } : { kind: 'cpu', idlePct, needPct: this.needPct };
    }
}
