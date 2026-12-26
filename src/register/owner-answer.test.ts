import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isCardRead, parseOwnerAnswer } from './owner-answer.ts';

describe('isCardRead: the digest of the card read, as a Decided keeps it (T8018)', () => {
  it('takes 64 lowercase hex characters and nothing else', () => {
    assert.equal(isCardRead('a1'.repeat(32)), true);
    for (const value of ['A1'.repeat(32), 'a1'.repeat(31), `${'a1'.repeat(32)}\n`, '', 7, null, undefined]) {
      assert.equal(isCardRead(value), false, JSON.stringify(value));
    }
  });
});

describe('parseOwnerAnswer: the answer a Decided keeps (T5900)', () => {
  it('reads an option by its number, and yes or no', () => {
    assert.deepEqual(parseOwnerAnswer({ kind: 'option', option: 2 }), { kind: 'option', option: 2 });
    assert.deepEqual(parseOwnerAnswer({ kind: 'approve' }), { kind: 'approve' });
    assert.deepEqual(parseOwnerAnswer({ kind: 'decline' }), { kind: 'decline' });
  });

  it('drops a key an answer of its kind does not have', () => {
    assert.deepEqual(parseOwnerAnswer({ kind: 'approve', option: 1 }), { kind: 'approve' });
  });

  it('refuses an answer out of form', () => {
    assert.equal(parseOwnerAnswer('approve'), 'answer is not an object');
    assert.equal(parseOwnerAnswer({ kind: 'maybe' }), 'unknown answer kind "maybe"');
    assert.equal(parseOwnerAnswer({ kind: 'option', option: 0 }), "answer option 0 is not an option's number from 1");
    assert.equal(parseOwnerAnswer({ kind: 'option', option: 1.5 }), "answer option 1.5 is not an option's number from 1");
    assert.equal(parseOwnerAnswer({ kind: 'option' }), "answer option undefined is not an option's number from 1");
  });
});
