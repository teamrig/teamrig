import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseShard } from './shard.ts';

describe('parseShard', () => {
  it('reads <i>/<n>, the first and the last shard included', () => {
    assert.deepEqual(parseShard('1/2'), { index: 1, count: 2 });
    assert.deepEqual(parseShard('12/12'), { index: 12, count: 12 });
  });

  it('refuses a shard outside 1 to n, and anything else', () => {
    for (const value of ['3/2', '0/2', '1/0', 'a/b', '1-2', '1/2/3', '']) {
      assert.equal(parseShard(value), `--shard needs <i>/<n> with 1 <= i <= n, not "${value}"`);
    }
  });
});
