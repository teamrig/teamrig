import type { Sleep } from '../core/lock.ts';
import type { Timers } from '../core/timers.ts';
import type { FakeClock } from './fake-clock.ts';

interface SetTimer {
  readonly at: number;
  readonly run: () => void;
}

/**
 * Timers over a {@link FakeClock}: {@link advance} moves the clock to each timer as it falls due and lets the work it
 * started over in-memory files end before the next, as on a host where that work takes no time.
 */
export class FakeTimers implements Timers {
  private readonly clock: FakeClock;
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

  /** A sleep that ends as {@link advance} reaches it; `FakeClock.sleep` would move the clock under the work beside it. */
  readonly sleep: Sleep = (ms) =>
    new Promise((resolve) => {
      this.after(ms, () => resolve());
    });

  /** Lets the work already started end, then passes `ms`, running each timer that falls due on the way, its own new ones too. */
  async advance(ms: number): Promise<void> {
    const end = this.clock.now() + ms;
    await workEnds();
    for (let next = this.nextBy(end); next !== undefined; next = this.nextBy(end)) {
      this.timers.delete(next);
      this.clock.advance(Math.max(0, next.at - this.clock.now()));
      next.run();
      await workEnds();
    }
    this.clock.advance(Math.max(0, end - this.clock.now()));
  }

  /** The timer due first, at `end` or before; of two due at once, the one set first. */
  private nextBy(end: number): SetTimer | undefined {
    return [...this.timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
  }
}

/** In-memory work is promises alone, all of which end before the event loop comes to an immediate. */
function workEnds(): Promise<void> {
  return new Promise((done) => {
    setImmediate(done);
  });
}
