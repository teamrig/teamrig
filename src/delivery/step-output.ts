import type { ChildProcess, StdioOptions } from 'node:child_process';
import { closeSync, createWriteStream, openSync } from 'node:fs';
import type { Readable } from 'node:stream';

/**
 * How long a step's piped output may stay open after the step's own process has ended: a program the step left
 * running that still holds the pipe would otherwise hold the step's end (and the leftover sweep after it) for as
 * long as it runs. Its later output is dropped.
 */
export const PIPE_DRAIN_MS = 1_000;

/** Where a step's output and errors go: this process's own, or the end of its log. */
export interface StepOutput {
  /** The child's stdio, as `spawn` takes it. */
  readonly stdio: StdioOptions;
  /** Called once `spawn` returned or threw: drops this process's own copy of a handle the child now holds. */
  spawned(): void;
  /** Follows the started child's output into the log; resolves once the child has closed and all of it is written. */
  follow(child: ChildProcess): Promise<void>;
}

const INHERITED: StepOutput = { stdio: 'inherit', spawned: () => undefined, follow: async () => undefined };

/**
 * A step's output, appended to `log` when given one, after what the log already holds. On POSIX the child gets an
 * append handle on the log itself. On Windows it gets pipes this process appends from: Node opens an append handle
 * with append access alone, and the MSYS `sh` that runs git's hooks cannot write to one, so a pre-push hook under a
 * detached merge died at its first `echo` (T6688). A plain write handle would write at its own place, over lines
 * this process appends to the same log while the step runs.
 */
export function stepOutputOf(platform: NodeJS.Platform, log: string | undefined): StepOutput {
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
function appendPiped(child: ChildProcess, log: string): Promise<void> {
  const sink = createWriteStream(log, { flags: 'a' });
  // A log that cannot be written loses the step's output, never the step's end.
  sink.on('error', () => undefined);
  const sources = [child.stdout, child.stderr].filter((source): source is Readable => source !== null);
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
    const end = (): void => {
      if (!ended) {
        ended = true;
        sink.end();
      }
    };
    child.once('close', end);
    child.once('error', end);
  });
}
