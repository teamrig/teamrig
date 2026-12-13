import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

/** One line read from a stream: its text without the line break, or undefined when the stream ended first. */
export type LineReader = () => Promise<string | undefined>;

/**
 * Reads the next line a person types on `input`, then lets go of it, so the process can still end; end of input (Ctrl-D,
 * a closed pipe) reads as undefined, which a question takes as no answer.
 */
export function nodeLineReader(input: Readable): LineReader {
  return () =>
    new Promise((resolve) => {
      const lines = createInterface({ input, terminal: false });
      let read: string | undefined;
      lines.once('line', (line) => {
        read = line;
        lines.close();
      });
      lines.once('close', () => resolve(read));
    });
}
