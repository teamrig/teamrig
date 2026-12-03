/** The signals that end this process from outside: Ctrl-C, a kill, and the terminal that started it closing. */
export const ENDING_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** Where a run hears this process being ended, so it can end what it started too: `process`, or a fake. */
export interface SignalSource {
  once(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
}

/** One listening for the ending signals, until closed. */
export interface SignalStop {
  /** Aborts at the first ending signal. */
  readonly stop: AbortSignal;
  /** The signal that came; undefined while none has. */
  signal(): NodeJS.Signals | undefined;
  /** Stops listening, so the next signal ends this process as ever. */
  close(): void;
}

/**
 * Turns the first ending signal into an abort, so this process ends what it runs before it ends itself. A second
 * signal of the same kind ends it at once. On Windows it listens for nothing: a step there shares the console, which
 * Ctrl-C reaches with no help.
 */
export function stopOnSignal(signals: SignalSource, platform: NodeJS.Platform): SignalStop {
  const controller = new AbortController();
  let came: NodeJS.Signals | undefined;
  const listeners = platform === 'win32' ? [] : ENDING_SIGNALS.map((signal) => ({
    signal,
    heard: () => {
      came ??= signal;
      controller.abort();
    },
  }));
  for (const { signal, heard } of listeners) {
    signals.once(signal, heard);
  }
  return {
    stop: controller.signal,
    signal: () => came,
    close: () => {
      for (const { signal, heard } of listeners) {
        signals.off(signal, heard);
      }
    },
  };
}
