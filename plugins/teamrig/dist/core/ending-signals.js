/** The signals that end this process from outside: Ctrl-C, a kill, and the terminal that started it closing. */
export const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
/**
 * Turns the first ending signal into an abort, so this process ends what it runs before it ends itself. A second
 * signal of the same kind ends it at once. On Windows it listens for nothing: a step there shares the console, which
 * Ctrl-C reaches with no help.
 */
export function stopOnSignal(signals, platform) {
    const controller = new AbortController();
    let came;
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
