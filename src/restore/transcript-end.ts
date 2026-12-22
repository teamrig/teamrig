import { readLines, type TranscriptBytes } from '../budget/cursor.ts';
import type { TranscriptReader } from '../ports/host/index.ts';
import { HOOKLESS_TAIL_BYTES, lastReplyAt } from './hookless.ts';

/**
 * The main thread's last reply in the end of a transcript (`HOOKLESS_TAIL_BYTES`), in epoch ms; undefined with no
 * file or no reply there. Both readers of a tab's hooks use it: the Stop hooks' team check (hook-hookless.ts) and the
 * status line's own segment (hooks-off.ts).
 */
export async function replyAtEnd(bytes: TranscriptBytes, reader: TranscriptReader, path: string): Promise<number | undefined> {
  const size = await bytes.size(path);
  if (size === undefined) {
    return undefined;
  }
  const offset = Math.max(0, size - HOOKLESS_TAIL_BYTES);
  const { lines } = await readLines(bytes, path, offset, size, HOOKLESS_TAIL_BYTES);
  // A read from inside the file starts mid-line.
  return lastReplyAt(reader, offset === 0 ? lines : lines.slice(1));
}
