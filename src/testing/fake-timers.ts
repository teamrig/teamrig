import type { Sleep } from '../core/lock.ts';
import type { Timers } from '../core/timers.ts';
import type { FakeClock } from './fake-clock.ts';

interface SetTimer {
  readonly at: number;
  readonly run: () => void;
}

/** The timers set over a {@link FakeClock}, and which of them is next; what passes the time is the subclass's. */
abstract class ClockTimers implements Timers {
  protected readonly clock: FakeClock;
  private readonly timers = new Set<SetTimer>();

  constructor(clock: FakeClock) {
    this.clock = clock;
  }

  /** The timers set that neither ran nor were called off: with none, nothing here holds a process open. */
  get running(): number {
    return this.timers.size;
  }

  after(ms: number, run: () => void): () => void {
    const timer: SetTimer = { at: this.clock.now() + Math.max(0, ms), run };
    this.timers.add(timer);
    return () => void this.timers.delete(timer);
  }

  /** A sleep that ends as its timer runs; `FakeClock.sleep` would move the clock under the work beside it. */
  readonly sleep: Sleep = (ms) =>
    new Promise((resolve) => {
      this.after(ms, () => resolve());
    });

  /** The timer due first, at `end` or before; of two due at once, the one set first. */
  protected nextBy(end: number): SetTimer | undefined {
    return [...this.timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
  }

  protected fire(timer: SetTimer): void {
    this.timers.delete(timer);
    timer.run();
  }
}

/**
 * Timers a spec passes the time of: {@link advance} moves the clock to each timer as it falls due and lets the work it
 * started over in-memory files end before the next, as on a host where that work takes no time.
 */
export class FakeTimers extends ClockTimers {
  /** Lets the work already started end, then passes `ms`, running each timer that falls due on the way, its own new ones too. */
  async advance(ms: number): Promise<void> {
    const end = this.clock.now() + ms;
    await workEnds();
    for (let next = this.nextBy(end); next !== undefined; next = this.nextBy(end)) {
      this.clock.advance(Math.max(0, next.at - this.clock.now()));
      this.fire(next);
      await workEnds();
    }
    this.clock.advance(Math.max(0, end - this.clock.now()));
  }
}

/**
 * Timers that run by themselves, for a spec that awaits one long wait: once the work at hand ends, the time to the next
 * timer passes by `pass`, default the clock's own sleep, which notes it in `FakeClock.sleeps`. A spec's own `pass` must
 * move the clock, and may change files as the time passes.
 */
export class RunningTimers extends ClockTimers {
  private readonly pass: Sleep;
  private passing = false;

  constructor(clock: FakeClock, pass: Sleep = clock.sleep) {
    super(clock);
    this.pass = pass;
  }

  override after(ms: number, run: () => void): () => void {
    const callOff = super.after(ms, run);
    if (!this.passing) {
      this.passing = true;
      void this.passTime();
    }
    return callOff;
  }

  private async passTime(): Promise<void> {
    await workEnds();
    for (let next = this.nextBy(Infinity); next !== undefined; next = this.nextBy(Infinity)) {
      const ms = next.at - this.clock.now();
      if (ms > 0) {
        // What happens meanwhile may call this timer off or set an earlier one, so the next is looked up again after it.
        await this.pass(ms);
      } else {
        this.fire(next);
      }
      await workEnds();
    }
    this.passing = false;
  }
}

/** In-memory work is promises alone, all of which end before the event loop comes to an immediate. */
function workEnds(): Promise<void> {
  return new Promise((done) => {
    setImmediate(done);
  });
}
