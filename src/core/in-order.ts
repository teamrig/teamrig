/** Runs work one piece at a time within this process, in the order it was asked for. */
export class InOrder {
  private last: Promise<unknown> = Promise.resolve();

  /** Runs `work` once all work asked for before it settled, whether that failed or not; settles as `work` does. */
  run<T>(work: () => Promise<T>): Promise<T> {
    const done = this.last.then(work);
    this.last = done.catch(() => undefined);
    return done;
  }
}
