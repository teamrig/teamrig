import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeTerminalModes, TERMINAL_RESET, type ModeStream } from './terminal-reset.ts';

/** An output stream that keeps what is written to it. */
function stream(isTTY: boolean | undefined): ModeStream & { readonly written: string[] } {
  const written: string[] = [];
  return {
    ...(isTTY === undefined ? {} : { isTTY }),
    written,
    write: (text) => {
      written.push(text);
      return true;
    },
  };
}

describe('terminal modes (T7708)', () => {
  it('turns the modes off on a terminal, each time it is asked', () => {
    const tty = stream(true);
    const modes = nodeTerminalModes(tty);
    modes.reset();
    modes.reset();
    assert.deepEqual(tty.written, [TERMINAL_RESET, TERMINAL_RESET]);
  });

  it('writes nothing to a pipe or a file, whose reader would get escape codes as text', () => {
    for (const isTTY of [false, undefined]) {
      const piped = stream(isTTY);
      nodeTerminalModes(piped).reset();
      assert.deepEqual(piped.written, [], String(isTTY));
    }
  });

  it('turns mouse, focus and paste reports off, pops the keyboard flags and shows the cursor, and leaves the alternate screen alone', () => {
    for (const mode of ['?1000l', '?1002l', '?1003l', '?1005l', '?1006l', '?1015l', '?1004l', '?2004l', '<u', '?25h']) {
      assert.ok(TERMINAL_RESET.includes(`\u001b[${mode}`), mode);
    }
    assert.ok(!TERMINAL_RESET.includes('1049'));
  });
});
