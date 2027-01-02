import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_WATCH_SCOPE, isWatchScopeWord, WATCH_SCOPE_WORDS } from './scope.ts';

describe('isWatchScopeWord', () => {
  it('takes each scope word and nothing else', () => {
    for (const word of WATCH_SCOPE_WORDS) {
      assert.equal(isWatchScopeWord(word), true, word);
    }
    assert.equal(isWatchScopeWord('Mine'), false);
    assert.equal(isWatchScopeWord('everyone'), false);
    assert.equal(isWatchScopeWord(''), false);
  });

  it('defaults to the smallest scope', () => {
    assert.equal(DEFAULT_WATCH_SCOPE, 'mine');
  });
});
