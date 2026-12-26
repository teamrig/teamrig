import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TERMINALS } from '../config/types.ts';
import { isTerminalId, TERMINAL_ADAPTERS, TERMINAL_IDS } from './adapters.ts';

describe('the terminal ids (T6335)', () => {
  it('are the rows of the adapter table, in its order', () => {
    assert.deepEqual(TERMINAL_IDS, Object.keys(TERMINAL_ADAPTERS));
  });

  it('accept a row of the table and nothing else, not even an inherited key', () => {
    assert.equal(isTerminalId('tmux'), true);
    assert.equal(isTerminalId('kitty'), false);
    assert.equal(isTerminalId('toString'), false);
    assert.equal(isTerminalId(7), false);
  });

  it('give open.terminal the closed list it had: auto, each terminal of the table, then print', () => {
    assert.deepEqual(TERMINALS, ['auto', 'tmux', 'windows-terminal', 'windows-console', 'macos-terminal', 'iterm2', 'gnome-terminal', 'konsole', 'x-terminal-emulator', 'headless', 'print']);
  });
});
