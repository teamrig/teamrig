import type { Clock, Sleep } from '../core/lock.ts';
import { type HostCpu, idlePctBetween } from './cpu.ts';
import { type CpuReading, type StartCeiling, UNMEASURED } from './cpu-ceiling.ts';
import type { HostShare } from './host-lock.ts';
import type { CommitCharge, MemoryProbe } from './memory.ts';
import { FREE_READS, READ_GAP_MS } from './memory-gate.ts';

/** How often the host is read while a step waits on it, from the start of one reading to the start of the next. */
export const READING_EVERY_MS = 5_000;

/**
 * How long after its share was taken a heavy step of another process counts as not yet showing its load: that process
 * tells nobody when the step's command began.
 */
export const SHARE_START_MS = 2_000;

/** How long a commit charge holds back the steps it was too high for: it is a slow read on Windows, which starts a PowerShell. */
export const CHARGE_HOLDS_MS = 30_000;

/** The host as one window found it: the least free memory of its reads, and the share of CPU time idle over it. */
export interface HostReading {
  /** When the window began, in ms. */
  readonly beganAt: number;
  readonly freeMb: number;
  /** Undefined when the host's CPU time did not move. */
  readonly idlePct: number | undefined;
  /** How busy the host was by the samples the CPU ceiling keeps, which it judges by; `unmeasured` with no ceiling. */
  readonly load: CpuReading;
}

/** What tells whether a reading shows a heavy share's load. */
export type HeavyShare = Pick<HostShare, 'id' | 'acquiredAt'>;

export interface HostReadingsPorts {
  readonly memory: Pick<MemoryProbe, 'freeMb' | 'commit'>;
  readonly cpu: Pick<HostCpu, 'times'>;
  readonly clock: Clock;
  readonly sleep: Sleep;
  /** The host's CPU ceiling; left out, a reading tells nothing of it. */
  readonly ceiling?: Pick<StartCeiling, 'measure'> | undefined;
}

/**
 * The one reading of the host's CPU and free memory that all waiting steps of this process are judged by, so many steps
 * cost one window. A reading lets in one heavy step at most: the next needs one that began once the load of the step
 * before could show. The commit charge is read apart, for one step at a time, as the last thing before it starts.
 */
export class HostReadings {
  private readonly ports: HostReadingsPorts;
  private last: HostReading | undefined;
  private taking: Promise<HostReading> | undefined;
  private charge: { readonly readAt: number; readonly value: CommitCharge | undefined } | undefined;
  private endedAt = Number.NEGATIVE_INFINITY;
  /** A reading that began before this lets in no heavy step: one that is over was let in since. */
  private heavyFrom = Number.NEGATIVE_INFINITY;
  /** Each heavy step this process let in, with when its command began: infinity until it does. */
  private readonly heavySince = new Map<string, number>();

  constructor(ports: HostReadingsPorts) {
    this.ports = ports;
  }

  /** The last reading while it may be judged by; undefined when a new one must be taken first. */
  get current(): HostReading | undefined {
    return this.last !== undefined && this.isWithin(this.last.beganAt, READING_EVERY_MS) ? this.last : undefined;
  }

  /**
   * How long until the next reading is due for a step the last one held back, in ms. At once after a step ended: the last
   * reading still holds its load, so it may let a step in but not go on holding one back.
   */
  dueInMs(): number {
    const { current } = this;
    return current === undefined || this.endedAt > current.beganAt ? 0 : current.beganAt + READING_EVERY_MS - this.ports.clock.now();
  }

  /** Takes a reading, or joins the one being taken. It lasts two seconds, so take it with no file held. */
  take(): Promise<HostReading> {
    this.taking ??= this.read().finally(() => {
      this.taking = undefined;
    });
    return this.taking;
  }

  /** Whether `reading` may let in a heavy step beside `heavy`, the heavy steps sharing the host now: it must show the load of each. */
  servesHeavy(reading: HostReading, heavy: readonly HeavyShare[]): boolean {
    const others = heavy.filter(({ id }) => !this.heavySince.has(id)).map(({ acquiredAt }) => Date.parse(acquiredAt) + SHARE_START_MS);
    return [this.heavyFrom, ...this.heavySince.values(), ...others].every((from) => reading.beganAt >= from);
  }

  /** This process let in the heavy step `id`. */
  letInHeavy(id: string): void {
    this.heavySince.set(id, Number.POSITIVE_INFINITY);
  }

  /** The command of step `id` began, so a reading from now on shows its load. Nothing for a step that is not heavy. */
  began(id: string): void {
    if (this.heavySince.get(id) === Number.POSITIVE_INFINITY) {
      this.heavySince.set(id, this.ports.clock.now());
    }
  }

  /** Step `id`, of this process or another, no longer shares the host. */
  ended(id: string): void {
    this.endedAt = this.ports.clock.now();
    const since = this.heavySince.get(id);
    if (since !== undefined) {
      this.heavySince.delete(id);
      // One that never began was let in on a reading no other step may use either.
      this.heavyFrom = Math.max(this.heavyFrom, Math.min(since, this.endedAt));
    }
  }

  /**
   * The last commit charge while it can still hold a step back; undefined when it must be read again. It never lets a step
   * in: a step it has room for reads the charge again ({@link readCharge}), as one let in since may not show in it.
   */
  get holdingCharge(): CommitCharge | undefined {
    const { charge } = this;
    return charge !== undefined && this.endedAt <= charge.readAt && this.isWithin(charge.readAt, CHARGE_HOLDS_MS) ? charge.value : undefined;
  }

  /** When {@link holdingCharge} stops holding a step back though no step ends before; undefined when it holds none back. */
  get chargeHoldsUntil(): number | undefined {
    return this.holdingCharge === undefined || this.charge === undefined ? undefined : this.charge.readAt + CHARGE_HOLDS_MS;
  }

  /** Reads the commit charge, for one step that has room in all else; undefined on a host that gives none. */
  async readCharge(): Promise<CommitCharge | undefined> {
    const readAt = this.ports.clock.now();
    const value = await this.ports.memory.commit();
    this.charge = { readAt, value };
    return value;
  }

  /** One window for both: where no sample is kept to compare with, the ceiling reads the CPU again as the window ends. */
  private async read(): Promise<HostReading> {
    const window = this.window();
    const [read, load] = await Promise.all([window, this.ports.ceiling?.measure(window) ?? UNMEASURED]);
    const reading: HostReading = { ...read, load };
    this.last = reading;
    return reading;
  }

  private async window(): Promise<Omit<HostReading, 'load'>> {
    const { memory, cpu, clock, sleep } = this.ports;
    const beganAt = clock.now();
    const before = cpu.times();
    let freeMb = memory.freeMb();
    for (let read = 1; read < FREE_READS; read += 1) {
      await sleep(READ_GAP_MS);
      freeMb = Math.min(freeMb, memory.freeMb());
    }
    return { beganAt, freeMb, idlePct: idlePctBetween(before, cpu.times()) };
  }

  /** Whether `at` is less than `ms` ago; false for a time ahead of now, as the clock was set back since. */
  private isWithin(at: number, ms: number): boolean {
    const age = this.ports.clock.now() - at;
    return age >= 0 && age < ms;
  }
}
