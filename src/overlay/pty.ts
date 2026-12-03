// The overlay port (docs/design/overlay.md, T6118): a pseudo-terminal teamrig starts an AI CLI in, so it sees every
// byte the AI CLI draws and can draw over that screen and put it back. Only its adapter names a package; everything
// else is tested over the fake in src/testing/fake-pty.ts. What passes through it may hold anything the AI CLI prints,
// secrets included, so no code behind this port writes it to disk, a log or an error message.
import type { Env } from '../core/home.ts';
import type { ShellEnd } from '../core/shell-end.ts';

/** A terminal's size in character cells. */
export interface PtySize {
  readonly cols: number;
  readonly rows: number;
}

/** The program to start in a pseudo-terminal: its arguments are a list no shell reads, its environment as given. */
export interface PtyStart {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Env;
  readonly size: PtySize;
}

/** A program running in a pseudo-terminal. */
export interface PtyChild {
  /** Sends what the person typed, as the terminal would. */
  write(data: string): void;
  resize(size: PtySize): void;
  kill(): void;
  /** Hands each piece the program draws to `listener`, in order. */
  onData(listener: (data: string) => void): void;
  /** How the program ended. */
  readonly ended: Promise<ShellEnd>;
}

/** Starts programs in pseudo-terminals; `start` throws when the program cannot start. */
export interface PtyStarter {
  start(request: PtyStart): PtyChild;
}
