// The overlay's pass-through (docs/design/overlay.md, T6118): the person's terminal and an AI CLI in a pseudo-terminal
// joined both ways, so the AI CLI runs as it would in the terminal itself. The terminal is put in raw mode for the run,
// so every key reaches the AI CLI as typed, and is always put back, however the run ends.
import type { ShellEnd } from '../core/shell-end.ts';
import type { PtySize, PtyStart, PtyStarter } from './pty.ts';

/** The person's own terminal, as the pass-through drives it. */
export interface HostTerminal {
  size(): PtySize;
  /** Hands each piece the person types to `listener`; the answer stops it. */
  onInput(listener: (data: string) => void): () => void;
  /** Calls `listener` when the terminal's size changes; the answer stops it. */
  onResize(listener: () => void): () => void;
  write(data: string): void;
  /** Raw mode on: keys are passed as typed, with no line editing and no signal keys. */
  setRaw(isRaw: boolean): void;
}

/** What to run, the size aside: the pass-through takes it from the terminal. */
export type PassThroughRun = Omit<PtyStart, 'size'>;

/**
 * Runs `run` in a pseudo-terminal joined to `terminal` until it ends, and answers how it ended. Throws as the starter
 * does when the program cannot start, the terminal left as it was.
 */
export async function passThrough(starter: PtyStarter, terminal: HostTerminal, run: PassThroughRun): Promise<ShellEnd> {
  const child = starter.start({ ...run, size: terminal.size() });
  terminal.setRaw(true);
  const stops: (() => void)[] = [];
  try {
    child.onData((data) => terminal.write(data));
    stops.push(terminal.onInput((data) => child.write(data)));
    stops.push(terminal.onResize(() => child.resize(terminal.size())));
    return await child.ended;
  } finally {
    for (const stop of stops) {
      stop();
    }
    terminal.setRaw(false);
  }
}
