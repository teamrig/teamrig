import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandInterpreter, systemProgram } from './windows-system.ts';

const DEFAULT_CMD = 'C:\\Windows\\System32\\cmd.exe';

describe('the programs Windows ships (T3272)', () => {
  it('names a System32 program under SystemRoot, read in any case and with or without a trailing backslash', () => {
    for (const env of [{ SystemRoot: 'D:\\Win' }, { SYSTEMROOT: 'D:\\Win\\' }]) {
      assert.equal(systemProgram(env, 'conhost.exe'), 'D:\\Win\\System32\\conhost.exe');
    }
  });

  it('takes C:\\Windows when SystemRoot is missing, blank or no full path', () => {
    for (const env of [{}, { SystemRoot: '  ' }, { SystemRoot: 'Windows' }, { SystemRoot: '\\Windows' }, { SystemRoot: 'D:Windows' }]) {
      assert.equal(systemProgram(env, 'cmd.exe'), DEFAULT_CMD, JSON.stringify(env));
    }
  });

  it('takes the command interpreter ComSpec names by a full path, read in any case', () => {
    for (const env of [{ ComSpec: 'D:\\tools\\cmd.exe' }, { COMSPEC: ' D:\\tools\\cmd.exe ' }]) {
      assert.equal(commandInterpreter(env), 'D:\\tools\\cmd.exe');
    }
  });

  it('never gives a bare or relative command interpreter: it falls back to System32', () => {
    for (const ComSpec of ['', '  ', 'cmd.exe', '.\\cmd.exe', '\\cmd.exe', 'C:cmd.exe']) {
      assert.equal(commandInterpreter({ ComSpec }), DEFAULT_CMD, JSON.stringify(ComSpec));
    }
    assert.equal(commandInterpreter({}), DEFAULT_CMD);
    assert.equal(commandInterpreter({ ComSpec: 'cmd.exe', SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\cmd.exe');
  });
});
