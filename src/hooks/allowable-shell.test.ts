import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ShellCall } from '../ports/host/index.ts';
import { allowableShell } from './allowable-shell.ts';

const LINE: ShellCall = { kind: 'shell', name: 'Bash', input: {}, dialect: 'bash', command: 'git status', readings: ['git status'] };

describe('allowableShell', () => {
  it('takes a shell call with a command line whose output the hooks see', () => {
    assert.equal(allowableShell(LINE), true);
    assert.equal(allowableShell({ ...LINE, dialect: 'powershell' }), true);
  });

  it('refuses a line whose output no hook sees, a call with no command, and a call of another kind', () => {
    assert.equal(allowableShell({ ...LINE, outputUnseen: true }), false);
    assert.equal(allowableShell({ ...LINE, command: undefined, readings: [] }), false);
    assert.equal(allowableShell({ kind: 'other', name: 'Task', input: { command: 'git status' } }), false);
    assert.equal(allowableShell(undefined), false);
  });
});
