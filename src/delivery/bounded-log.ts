import type { Files } from '../core/files.ts';
import type { Clock } from '../core/lock.ts';

/** A log at this many bytes moves aside before its next line, so the log and the one before it hold about twice this. */
export const BOUNDED_LOG_MAX_BYTES = 2 * 1024 * 1024;

/** How long after a move that failed the next one is tried: a program holding the file open may keep it for a while. */
export const LOG_MOVE_RETRY_MS = 60_000;

/** Where a bounded log's lines go. */
export interface BoundedLogPlaces {
  readonly log: string;
  /** Where the full log moves, in place of the one that moved there before. */
  readonly previous: string;
}

/** A log written line by line, in order; `flushed` waits for the lines written so far. */
export interface BoundedLog {
  write(line: string): void;
  flushed(): Promise<void>;
}

/**
 * A log that never grows without end (T8087): each line is appended by path, and a log that reached
 * {@link BOUNDED_LOG_MAX_BYTES} first moves to `previous`. A move that fails loses no line: the log grows on, and the
 * move is tried again after {@link LOG_MOVE_RETRY_MS}. A line that cannot be appended goes to `fallback`.
 */
export function boundedLog(files: Pick<Files, 'append' | 'move' | 'remove' | 'size'>, clock: Clock, places: BoundedLogPlaces, fallback: (line: string) => void): BoundedLog {
  let tail = Promise.resolve();
  let retryAt = -Infinity;
  const makeRoom = async (): Promise<void> => {
    if (clock.now() < retryAt) {
      return;
    }
    try {
      if (((await files.size(places.log)) ?? 0) >= BOUNDED_LOG_MAX_BYTES) {
        // A move never replaces a file, so the log moved before goes first.
        await files.remove(places.previous);
        await files.move(places.log, places.previous);
      }
    } catch {
      retryAt = clock.now() + LOG_MOVE_RETRY_MS;
    }
  };
  const append = async (line: string): Promise<void> => {
    await makeRoom();
    try {
      await files.append(places.log, `${line}\n`);
    } catch {
      fallback(line);
    }
  };
  return {
    write: (line) => {
      tail = tail.then(() => append(line));
    },
    flushed: () => tail,
  };
}
