import type { Sleep } from '../core/lock.ts';
import type { HostCpu } from '../delivery/cpu.ts';
import type { StartCeiling } from '../delivery/cpu-ceiling.ts';
import type { HostLockPorts } from '../delivery/host-lock.ts';
import { HostReadings } from '../delivery/host-readings.ts';
import { FREE_READS, READ_GAP_MS } from '../delivery/memory-gate.ts';
import type { FakeClock } from './fake-clock.ts';
import { FakeFolderSignals } from './fake-folder-signals.ts';
import { FakeHostCpu } from './fake-host-cpu.ts';
import { FakeHostMemory } from './fake-host-memory.ts';
import { RunningTimers } from './fake-timers.ts';

/** How long one reading of the host takes: a step has no reason to wait before the first one ends, so that time counts under none. */
export const FIRST_READING_MS = (FREE_READS - 1) * READ_GAP_MS;

/**
 * What a spec's lock waits in line by: folders that cannot be watched, so the line is looked at by time alone, and
 * timers that pass the time by `pass`, default the clock's sleep. Locks that wait at once over one clock must share one
 * of these, as each passes the time.
 */
export function linePorts(clock: FakeClock, pass: Sleep = clock.sleep): Pick<HostLockPorts, 'signals' | 'timers' | 'tell'> {
  return { signals: new FakeFolderSignals(() => false), timers: new RunningTimers(clock, pass), tell: () => {} };
}

interface ReadHost {
  readonly memory?: FakeHostMemory | undefined;
  readonly cpu?: HostCpu | undefined;
  /**
   * The gap between the reads of one reading. By default it takes no time; with a `ceiling`, which measures the load over
   * that gap, it passes on the clock, as no sleep of the lock's.
   */
  readonly sleep?: Sleep;
  /** The CPU ceiling the steps are judged by; default there is none. */
  readonly ceiling?: Pick<StartCeiling, 'measure'> | undefined;
}

/** The readings a lock's gates judge by, over `memory` and `cpu` (roomy and idle by default). */
export function gateReadings(clock: FakeClock, { memory = new FakeHostMemory(), cpu = new FakeHostCpu(), sleep, ceiling }: ReadHost): HostReadings {
  const gap: Sleep = async (ms) => (ceiling === undefined ? undefined : clock.advance(ms));
  return new HostReadings({ memory, cpu, clock, sleep: sleep ?? gap, ceiling });
}
