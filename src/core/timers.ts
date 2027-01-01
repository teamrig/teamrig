/** One-shot timers that can be called off, for a wait that something else may end first (`Sleep` cannot be cancelled). */
export interface Timers {
  /** Calls `run` once, `ms` from now, unless the returned function is called before. */
  after(ms: number, run: () => void): () => void;
}

/** The system's timers. One that is set holds the process open, as the wait it stands for does. */
export const nodeTimers: Timers = {
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};
