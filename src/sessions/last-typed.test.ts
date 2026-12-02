import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { parseLastTyped, type LastTyped } from './last-typed-format.ts';
import { lastTypedPath, LastTypedStore } from './last-typed.ts';

const KIT_HOME = join('srv', 'kit');
const TYPED: LastTyped = { team: 'alpha', session: 'dev', tab: 'tab-1', at: '2026-11-22T18:00:00.000Z' };

describe('LastTypedStore', () => {
  it('reads nothing before a write, then the last write of any team', async () => {
    const files = new MemoryFiles();
    const store = new LastTypedStore(files, KIT_HOME);
    assert.equal(await store.read(), undefined);
    await store.write(TYPED);
    const later: LastTyped = { team: 'bravo', session: 'ops', tab: 'tab-2', at: '2026-11-22T18:01:00.000Z' };
    await store.write(later);
    assert.deepEqual(await store.read(), later);
    assert.deepEqual(parseLastTyped(files.get(lastTypedPath(KIT_HOME)) ?? ''), later);
  });

  it('keeps the file under the teamrig home, one for every team', () => {
    assert.equal(lastTypedPath(KIT_HOME), join(KIT_HOME, 'last-typed.json'));
  });

  it('reads a damaged file as no record', async () => {
    const files = new MemoryFiles({ [lastTypedPath(KIT_HOME)]: '{not json' });
    assert.equal(await new LastTypedStore(files, KIT_HOME).read(), undefined);
  });
});
