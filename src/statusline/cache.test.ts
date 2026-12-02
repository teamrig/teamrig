import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { CACHED_LINE_KEPT_MS, cacheFieldsText, publishCacheFields, pruneCachedLines } from './cache.ts';

const KIT = '/kit';
const FIELDS = '/kit/statusline/fields.json';
const CACHE = { session: ['session_id'], fields: [['session_id'], ['model', 'display_name']] };

describe('publishCacheFields', () => {
  it("writes the host's fields once, and again only when they change", async () => {
    const files = new MemoryFiles();
    assert.equal(await publishCacheFields(files, KIT, CACHE), true);
    assert.equal(files.get(FIELDS), '{"v":1,"session":["session_id"],"fields":[["session_id"],["model","display_name"]]}\n');
    assert.equal(await publishCacheFields(files, KIT, CACHE), false);
    const wider = { ...CACHE, fields: [...CACHE.fields, ['cwd']] };
    assert.equal(await publishCacheFields(files, KIT, wider), true);
    assert.equal(files.get(FIELDS), cacheFieldsText(wider));
  });

  it('removes the fields of a host that names none, so the launcher runs the core each time', async () => {
    const files = new MemoryFiles({ [FIELDS]: cacheFieldsText(CACHE) ?? '' });
    assert.equal(await publishCacheFields(files, KIT, undefined), true);
    assert.equal(files.get(FIELDS), undefined);
    assert.equal(await publishCacheFields(files, KIT, undefined), false);
  });
});

describe('pruneCachedLines', () => {
  const LINES = '/kit/statusline/lines';

  it('removes lines and temporaries unchanged for a day, at most once an hour', async () => {
    const clock = new FakeClock(1_000_000_000_000);
    const files = new MemoryFiles({ [`${LINES}/old.json`]: '{}', [`${LINES}/old.json.7.tmp`]: '{}' }, clock);
    clock.advance(CACHED_LINE_KEPT_MS);
    await files.write(`${LINES}/kept.json`, '{}');
    clock.advance(1);
    assert.equal(await pruneCachedLines(files, KIT, clock.now()), 2);
    assert.deepEqual(files.paths(), [`${LINES}/.pruned`, `${LINES}/kept.json`]);
    clock.advance(CACHED_LINE_KEPT_MS);
    assert.equal(await pruneCachedLines(files, KIT, clock.now()), 1, 'a day later the sweep is due again');
    const swept = clock.now();
    await files.write(`${LINES}/new.json`, '{}');
    assert.equal(await pruneCachedLines(files, KIT, swept + CACHED_LINE_KEPT_MS + 1), 1, 'a stale line is removed when the sweep is due');
    await files.write(`${LINES}/later.json`, '{}');
    assert.equal(await pruneCachedLines(files, KIT, swept + CACHED_LINE_KEPT_MS + 1 + 60_000), 0, 'within the hour after a sweep none runs');
    assert.notEqual(files.get(`${LINES}/later.json`), undefined);
  });

  it('sweeps when the marker is unreadable or dated ahead of now', async () => {
    for (const marker of ['not a date', new Date(2_000_000_000_000).toISOString()]) {
      const files = new MemoryFiles({ [`${LINES}/.pruned`]: marker });
      assert.equal(await pruneCachedLines(files, KIT, 1_000_000_000_000), 0);
      assert.equal(files.get(`${LINES}/.pruned`), new Date(1_000_000_000_000).toISOString());
    }
  });
});
