import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TAB_SHELLS } from '../config/types.ts';
import { keepShellArgv } from './tab-shell.ts';

describe('keepShellArgv', () => {
  const argv = ['C:/Tools/teamrig.cmd', 'launch', "it's here"];

  it('runs the command under PowerShell -NoExit, each argument single-quoted, the program named in plain text (T7481)', () => {
    for (const shell of ['powershell', 'pwsh'] as const) {
      assert.deepEqual(keepShellArgv(shell, argv), [shell, '-NoExit', '-Command', "& 'C:/Tools/teamrig.cmd' 'launch' 'it''s here'"]);
    }
  });

  it('runs the command in a POSIX shell, then an interactive one of the same shell in its place (T7481)', () => {
    for (const shell of ['bash', 'zsh', 'sh'] as const) {
      assert.deepEqual(keepShellArgv(shell, ['claude', '$(rm -rf ~)', "a'b"]), [shell, '-c', `'claude' '$(rm -rf ~)' 'a'\\''b'; exec ${shell} -i`]);
    }
  });

  it('wraps for every shell the key takes and hands back an empty command unchanged (T7481)', () => {
    for (const shell of TAB_SHELLS) {
      assert.equal(keepShellArgv(shell, ['x'])[0], shell);
      assert.deepEqual(keepShellArgv(shell, []), []);
    }
  });
});
