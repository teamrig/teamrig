import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:os';
import { endOf, endText, exitCodeOfEnd } from './shell-end.ts';

describe('exitCodeOfEnd', () => {
  it("answers the program's own code, or 128 + the signal's number, SIGTERM's for one it does not know", () => {
    assert.equal(exitCodeOfEnd({ kind: 'exited', code: 7 }), 7);
    assert.equal(exitCodeOfEnd({ kind: 'signal', signal: 'SIGINT' }), 128 + constants.signals.SIGINT);
    assert.equal(exitCodeOfEnd({ kind: 'signal', signal: 'SIGUNKNOWN' }), 128 + 15);
  });
});

describe('endOf', () => {
  it('reads an exit code, or the signal when there is none', () => {
    assert.deepEqual(endOf(3, null), { kind: 'exited', code: 3 });
    assert.deepEqual(endOf(null, 'SIGTERM'), { kind: 'signal', signal: 'SIGTERM' });
    assert.deepEqual(endOf(null, null), { kind: 'signal', signal: 'an unknown signal' });
  });
});

describe('endText', () => {
  it('says the exit code, or the signal that stopped the program', () => {
    assert.equal(endText({ kind: 'exited', code: 3 }), 'exited 3');
    assert.equal(endText({ kind: 'signal', signal: 'SIGTERM' }), 'was stopped (SIGTERM)');
  });
});
