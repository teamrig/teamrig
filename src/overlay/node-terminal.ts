// The person's real terminal for the overlay's pass-through (T6118): Node's stdin and stdout, as process.stdin and
// process.stdout give them. Only the calls the pass-through makes are named, so a spec drives it with plain emitters.
import type { HostTerminal } from './pass-through.ts';
import type { PtySize } from './pty.ts';

/** The size a terminal is taken to have when its stream does not say, as most terminals open. */
export const FALLBACK_SIZE: PtySize = { cols: 80, rows: 24 };

/** Standard input as the pass-through reads it. */
export interface TerminalInput {
  readonly isTTY?: boolean | undefined;
  setRawMode?(isRaw: boolean): unknown;
  setEncoding(encoding: 'utf8'): unknown;
  on(event: 'data', listener: (data: string) => void): unknown;
  off(event: 'data', listener: (data: string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

/** Standard output as the pass-through draws on it. */
export interface TerminalOutput {
  readonly columns?: number | undefined;
  readonly rows?: number | undefined;
  write(data: string): unknown;
  on(event: 'resize', listener: () => void): unknown;
  off(event: 'resize', listener: () => void): unknown;
}

/** A whole number of cells over 0, else undefined. */
function cellsOf(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** The terminal on `input` and `output`; raw mode is set only where the input is a terminal. */
export function nodeHostTerminal(input: TerminalInput, output: TerminalOutput): HostTerminal {
  return {
    size: () => ({ cols: cellsOf(output.columns) ?? FALLBACK_SIZE.cols, rows: cellsOf(output.rows) ?? FALLBACK_SIZE.rows }),
    onInput: (listener) => {
      input.setEncoding('utf8');
      input.on('data', listener);
      input.resume();
      return () => {
        input.off('data', listener);
        // Paused again, so a stdin read for the pass-through alone does not hold the process open after it.
        input.pause();
      };
    },
    onResize: (listener) => {
      output.on('resize', listener);
      return () => output.off('resize', listener);
    },
    write: (data) => {
      output.write(data);
    },
    setRaw: (isRaw) => {
      if (input.isTTY === true && input.setRawMode !== undefined) {
        input.setRawMode(isRaw);
      }
    },
  };
}
