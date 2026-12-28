import type { Every } from '../delivery/starter-watch.ts';

/** A repeating timer that ticks only when told to, so a spec picks the moment and no real time passes. */
export class FakeEvery {
  /** The interval of each timer started, in order. */
  readonly started: number[] = [];
  private readonly checks = new Set<() => void>();

  /** The timers started and not stopped yet. */
  get running(): number {
    return this.checks.size;
  }

  readonly every: Every = (everyMs, check) => {
    this.started.push(everyMs);
    // A wrapper of its own per timer, so two timers of one function count as two.
    const held = (): void => check();
    this.checks.add(held);
    return () => {
      this.checks.delete(held);
    };
  };

  /** Ticks every running timer once, then lets the work the ticks started over in-memory files end. */
  async tick(): Promise<void> {
    for (const check of [...this.checks]) {
      check();
    }
    await new Promise<void>((done) => {
      setImmediate(done);
    });
  }
}
