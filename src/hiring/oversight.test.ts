import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ANCESTOR_ROLES } from '../config/roster.ts';
import { isOversightWord, OVERSIGHT_ROLES, OVERSIGHT_WORDS, oversightWordOf } from './oversight.ts';

describe('oversight roles', () => {
  it('takes only the words it names', () => {
    assert.equal(isOversightWord('security'), true);
    assert.equal(isOversightWord('delivery'), true);
    assert.equal(isOversightWord('performance'), true);
    assert.equal(isOversightWord('lead'), false);
    assert.equal(isOversightWord('Security'), false);
  });

  it('covers every role a child team may leave to a parent, each word naming back its own role', () => {
    assert.deepEqual(OVERSIGHT_WORDS.map((word) => OVERSIGHT_ROLES[word].role).sort(), [...ANCESTOR_ROLES].sort());
    for (const word of OVERSIGHT_WORDS) {
      assert.equal(oversightWordOf(OVERSIGHT_ROLES[word].role), word);
      assert.match(OVERSIGHT_ROLES[word].brief, new RegExp(`roles\\.${OVERSIGHT_ROLES[word].role}`));
    }
  });
});
