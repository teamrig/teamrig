import { closeSync, createWriteStream, openSync } from 'node:fs';
/**
 * How long a step's piped output may stay open after the step's own process has ended: a program the step left
 * running that still holds the pipe would otherwise hold the step's end (and the leftover sweep after it) for as
 * long as it runs. Its later output is dropped.
 */
export const PIPE_DRAIN_MS = 1_000;
const INHERITED = { stdio: 'inherit', spawned: () => undefined, follow: async () => undefined };
/**
 * A step's output, appended to `log` when given one, after what the log already holds. On POSIX the child gets an
 * append handle on the log itself. On Windows it gets pipes this process appends from: Node opens an append handle
 * with append access alone, and the MSYS `sh` that runs git's hooks cannot write to one, so a pre-push hook under a
 * detached merge died at its first `echo` (T6688). A plain write handle would write at its own place, over lines
 * this process appends to the same log while the step runs.
 */
export function stepOutputOf(platform, log) {
    if (log === undefined) {
        return INHERITED;
    }
    if (platform !== 'win32') {
        const fd = openSync(log, 'a');
        return { stdio: ['ignore', fd, fd], spawned: () => closeSync(fd), follow: async () => undefined };
    }
    return { stdio: ['ignore', 'pipe', 'pipe'], spawned: () => undefined, follow: (child) => appendPiped(child, log) };
}
/** Appends the child's piped output and errors to `log` as they come; resolves once the child closed and the log is written. */
function appendPiped(child, log) {
    const sink = createWriteStream(log, { flags: 'a' });
    // A log that cannot be written loses the step's output, never the step's end.
    sink.on('error', () => undefined);
    const sources = [child.stdout, child.stderr].filter((source) => source !== null);
    for (const source of sources) {
        source.pipe(sink, { end: false });
    }
    child.once('exit', () => {
        const drain = setTimeout(() => {
            for (const source of sources) {
                source.destroy();
            }
        }, PIPE_DRAIN_MS);
        drain.unref();
    });
    return new Promise((resolve) => {
        sink.once('close', () => resolve());
        let ended = false;
        // A child that failed to start can report both its error and its close: the log is ended once.
        const end = () => {
            if (!ended) {
                ended = true;
                sink.end();
            }
        };
        child.once('close', end);
        child.once('error', end);
    });
}
