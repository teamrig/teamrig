import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMMITTED_CACHE_FORMAT, CommittedPathsCache } from './committed-cache.ts';

describe('CommittedPathsCache (T3190)', () => {
  it('reads no file, a broken one or one of another format as empty and unchanged', () => {
    for (const text of [undefined, '', 'not json', '{"v":2,"heads":{"c1 origin/main":["a.ts"]}}', `{"v":${COMMITTED_CACHE_FORMAT},"heads":[]}`]) {
      const cache = CommittedPathsCache.parse(text);
      assert.equal(cache.get('origin/main', 'c1'), undefined, String(text));
      assert.equal(cache.changed, false);
    }
  });

  it('keeps the paths of each head by its base, and reads back what it wrote', () => {
    const cache = CommittedPathsCache.parse(undefined);
    cache.set('origin/main', 'c1', ['a.ts', 'b.ts']);
    cache.set('origin/dev', 'c1', ['c.ts']);
    assert.equal(cache.changed, true);
    const read = CommittedPathsCache.parse(cache.format());
    assert.deepEqual([read.get('origin/main', 'c1'), read.get('origin/dev', 'c1'), read.get('origin/main', 'c2')], [['a.ts', 'b.ts'], ['c.ts'], undefined]);
    assert.equal(read.changed, false);
  });

  it('skips a stored entry that is not a list of paths', () => {
    const cache = CommittedPathsCache.parse(`{"v":${COMMITTED_CACHE_FORMAT},"heads":{"c1 origin/main":["a.ts"],"c2 origin/main":[1],"c3 origin/main":"a.ts"}}`);
    assert.deepEqual([cache.get('origin/main', 'c1'), cache.get('origin/main', 'c2'), cache.get('origin/main', 'c3')], [['a.ts'], undefined, undefined]);
  });

  it('keepOnly drops the heads no worktree holds, and changes nothing when every head is live', () => {
    const cache = CommittedPathsCache.parse(`{"v":${COMMITTED_CACHE_FORMAT},"heads":{"c1 origin/main":["a.ts"],"c2 origin/main":["b.ts"]}}`);
    cache.keepOnly([
      { base: 'origin/main', head: 'c1' },
      { base: 'origin/main', head: 'c2' },
    ]);
    assert.equal(cache.changed, false);
    cache.keepOnly([{ base: 'origin/main', head: 'c2' }]);
    assert.equal(cache.changed, true);
    assert.deepEqual([cache.get('origin/main', 'c1'), cache.get('origin/main', 'c2')], [undefined, ['b.ts']]);
  });
});
