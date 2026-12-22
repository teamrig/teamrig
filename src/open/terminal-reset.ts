/**
 * The terminal modes an AI CLI's full-screen view turns on, turned off again: mouse reports (1000, 1002, 1003, with
 * their 1005, 1006 and 1015 encodings), focus reports (1004), bracketed paste (2004), the keyboard protocol's pushed
 * flags (`CSI < u`), and the cursor shown again (25). An AI CLI undoes them when it ends well; one that is killed or
 * crashes leaves them on, and the shell the tab falls back to then gets every mouse move typed into its prompt as a
 * report like `[<35;39;5M`, without end (T7708). Each is harmless when already off, so it is written after every end.
 * The alternate screen (1049) is left alone: switching back from it restores a saved cursor, which can move the prompt
 * over output the AI CLI printed last.
 */
export const TERMINAL_RESET = '\u001b[?1000l\u001b[?1002l\u001b[?1003l\u001b[?1005l\u001b[?1006l\u001b[?1015l\u001b[?1004l\u001b[?2004l\u001b[<u\u001b[?25h';

/** The terminal a CLI that holds a tab runs its host program on: turns the modes the program may have left on off. */
export interface TerminalModes {
  /** Turns them off (TERMINAL_RESET) when the output is a terminal; writes nothing to a pipe or a file. */
  reset(): void;
}

/** The part of a Node.js output stream TerminalModes writes to. */
export interface ModeStream {
  readonly isTTY?: boolean;
  write(text: string): boolean;
}

/** The terminal modes of a Node.js output stream, such as `process.stdout`. */
export function nodeTerminalModes(stream: ModeStream): TerminalModes {
  return {
    reset: () => {
      if (stream.isTTY === true) {
        stream.write(TERMINAL_RESET);
      }
    },
  };
}
