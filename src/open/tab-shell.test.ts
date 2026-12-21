import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TAB_SHELLS } from '../config/types.ts';
import { isKeepShell, keepShellArgv } from './tab-shell.ts';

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

describe('isKeepShell (T7481)', () => {
  const LAUNCH = ['node', '/kit/bin/session-launch.mjs', 'launch', 'alpha'];
  const shellOf = (name: string, commandLine: string) => ({ pid: 10, parentPid: 1, name, commandLine });

  it('tells the shell keepShellArgv starts for a session launch, for every shell the key takes', () => {
    for (const shell of TAB_SHELLS) {
      assert.ok(isKeepShell(shellOf(`${shell}.exe`, keepShellArgv(shell, LAUNCH).join(' '))), shell);
      assert.ok(isKeepShell(shellOf(shell, keepShellArgv(shell, LAUNCH).join(' '))), shell);
    }
  });

  it("takes no person's own shell, no shell without the keep-open shape, and no other program for one", () => {
    assert.equal(isKeepShell(shellOf('powershell.exe', 'powershell -NoExit -Command claude --resume 1')), false, 'a hand-reopened tab runs no launch');
    assert.equal(isKeepShell(shellOf('powershell.exe', "powershell -Command & 'node' 'launch'")), false, 'no -NoExit');
    assert.equal(isKeepShell(shellOf('bash', "bash -c 'node' 'launch'")), false, 'no interactive shell after it');
    assert.equal(isKeepShell(shellOf('node.exe', keepShellArgv('powershell', LAUNCH).join(' '))), false, 'not a shell');
    assert.equal(isKeepShell(shellOf('bash', 'bash -i')), false);
  });
});
