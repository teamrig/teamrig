import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KEPT_ANSWERS, LruAnswerCache } from './answer-cache.ts';

const A = { document: 'tasks' };
const B = { document: 'sessions' };
const C = { document: 'plan' };

describe('LruAnswerCache', () => {
  it('gives an answer back only at the revision it was kept at', () => {
    const cache = new LruAnswerCache();
    cache.set('k', 'r1', A);
    assert.deepEqual([cache.get('k', 'r1'), cache.get('k', 'r2'), cache.get('other', 'r1')], [A, undefined, undefined]);
  });

  it('keeps one answer per key, the newest revision taking the older one\'s place', () => {
    const cache = new LruAnswerCache();
    cache.set('k', 'r1', A);
    cache.set('k', 'r2', B);
    assert.deepEqual([cache.size, cache.get('k', 'r1'), cache.get('k', 'r2')], [1, undefined, B]);
  });

  it('drops the least recently used past its limit, a get counting as a use', () => {
    const cache = new LruAnswerCache(2);
    cache.set('a', 'r', A);
    cache.set('b', 'r', B);
    assert.equal(cache.get('a', 'r'), A);
    cache.set('c', 'r', C);
    assert.deepEqual([cache.size, cache.get('a', 'r'), cache.get('b', 'r'), cache.get('c', 'r')], [2, A, undefined, C]);
  });

  it('keeps 256 answers by default', () => {
    const cache = new LruAnswerCache();
    for (let index = 0; index <= KEPT_ANSWERS; index += 1) {
      cache.set(`k${index}`, 'r', A);
    }
    assert.deepEqual([KEPT_ANSWERS, cache.size, cache.get('k0', 'r'), cache.get(`k${KEPT_ANSWERS}`, 'r')], [256, 256, undefined, A]);
  });

  it('refuses a limit that keeps nothing', () => {
    assert.throws(() => new LruAnswerCache(0), /keeps at least one answer; got 0/);
    assert.throws(() => new LruAnswerCache(1.5), /got 1.5/);
  });
});
