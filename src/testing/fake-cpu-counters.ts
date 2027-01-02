import type { Clock } from '../core/lock.ts';
import type { CpuTimes, HostCpu } from '../delivery/cpu.ts';

/**
 * Host CPU counters that run with a test's clock, as a real host's do: each ms that passes adds one ms for every core,
 * `100 - busyPct` percent of it idle. A reader that compares two reads far apart sees what the host did between them,
 * which `FakeHostCpu`, whose reads come in pairs, cannot show.
 */
export class FakeCpuCounters implements HostCpu {
  reads = 0;
  private readonly clock: Clock;
  private busyPct: number;
  private coreCount: number;
  private idleMs = 0;
  private totalMs = 0;
  private countedTo: number;

  constructor(clock: Clock, busyPct: number = 0, coreCount: number = 8) {
    this.clock = clock;
    this.busyPct = busyPct;
    this.coreCount = coreCount;
    this.countedTo = clock.now();
  }

  cores(): number {
    return this.coreCount;
  }

  times(): CpuTimes {
    this.reads += 1;
    this.count();
    return { idleMs: this.idleMs, totalMs: this.totalMs };
  }

  /** The time on the clock these counters run with. */
  protected nowMs(): number {
    return this.clock.now();
  }

  /** From now on the host is `pct` busy. */
  busy(pct: number): void {
    this.count();
    this.busyPct = pct;
  }

  /** The host starts again: its counters begin at 0, with `cores` cores. */
  reboot(cores: number = this.coreCount): void {
    this.idleMs = 0;
    this.totalMs = 0;
    this.coreCount = cores;
    this.countedTo = this.clock.now();
  }

  private count(): void {
    const now = this.clock.now();
    const spentMs = (now - this.countedTo) * this.coreCount;
    this.totalMs += spentMs;
    this.idleMs += (spentMs * (100 - this.busyPct)) / 100;
    this.countedTo = now;
  }
}
