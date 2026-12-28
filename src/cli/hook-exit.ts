import type { Writable } from 'node:stream';
import type { ProcessExit } from './runtime.ts';

/** Whether a run of the CLI's entry is one of the hooks an AI CLI starts: its hooks file runs `main.js hook <name>`. */
export function isHookRun(argv: readonly string[]): boolean {
  return argv[0] === 'hook';
}

/**
 * Whether a run of the CLI's entry ends its process as soon as it answered, whatever still holds the event loop: a
 * hook, and `teamrig run`, whose pseudo-terminal package keeps its worker and input pipe open on Windows after the
 * program ended by itself (node-pty 1.1.0). Its `kill()` would let them go, but it can wait 5 s and then stop whatever
 * process was given the ended program's id since.
 */
export function endsOnceAnswered(argv: readonly string[]): boolean {
  return isHookRun(argv) || argv[0] === 'run';
}

/** Settles once every line written to `stream` before it has gone out, or once the stream failed (a reader that closed). */
function flushed(stream: Writable): Promise<void> {
  return new Promise((resolve) => {
    stream.write('', () => resolve());
  });
}

/**
 * Ends a process that `endsOnceAnswered` with `code` once its `streams` are flushed (T2971). An AI CLI takes a hook's
 * answer when its process ends, and work the hook dropped, such as a refusal report past its deadline, still holds the
 * event loop with its pending file and child-process I/O: ending here makes the drop real, so the answer lands inside
 * the hook's timeout however slow that work is.
 */
export async function exitOnceFlushed(code: ProcessExit, streams: readonly Writable[], exit: (code: ProcessExit) => never): Promise<never> {
  await Promise.all(streams.map(flushed));
  return exit(code);
}
