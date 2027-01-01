import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { LockBusyError, type Mutex } from '../core/lock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import {
  formatWithheld,
  parseWithheld,
  WITHHELD_ENTRIES,
  WITHHELD_KEYS,
  withheldAfter,
  WithheldStore,
  type WithheldEntry,
  type WithheldRead,
} from './withheld-store.ts';

const PATH = join('/', 'team', 'state', 'withheld-names.json');
const T0 = Date.parse('2030-01-07T08:00:00.000Z');

/** Runs each task at once, counting how often the lock was taken. */
class CountingMutex implements Mutex {
  runs = 0;

  async run<T>(task: () => Promise<T>): Promise<T> {
    this.runs += 1;
    return task();
  }
}

const busy: Mutex = { run: () => Promise.reject(new LockBusyError(`${PATH}.lock`, 10)) };

function read(ref: string, keys: readonly string[], more: Partial<WithheldRead> = {}): WithheldRead {
  return { ref, part: 'comments', at: T0, keys, whole: true, ...more };
}

function entry(ref: string, keys: readonly string[], more: Partial<WithheldEntry> = {}): WithheldEntry {
  return { ref, part: 'comments', at: T0, keys, ...more };
}

describe('withheldAfter', () => {
  it("puts a whole read in place of its part's names, and leaves the thread's other part and the other threads", () => {
    const entries = [entry('a#1', ['k1', 'k2']), entry('a#1', ['k3'], { part: 'text' }), entry('a#2', ['k4'])];
    const after = withheldAfter(entries, read('a#1', ['k5'], { at: T0 + 1 }));
    assert.deepEqual(after, { entries: [entry('a#1', ['k5'], { at: T0 + 1 }), entry('a#1', ['k3'], { part: 'text' }), entry('a#2', ['k4'])], dropped: 0 });
  });

  it('takes the entry out once a whole read holds nothing', () => {
    assert.deepEqual(withheldAfter([entry('a#1', ['k1'])], read('a#1', [])).entries, []);
  });

  it('only adds the names of a page, as the names on the other pages still stand', () => {
    const after = withheldAfter([entry('a#1', ['k1', 'k2'])], read('a#1', ['k2', 'k3'], { whole: false }));
    assert.deepEqual(after.entries, [entry('a#1', ['k1', 'k2', 'k3'])]);
    assert.deepEqual(withheldAfter(after.entries, read('a#1', [], { whole: false })).entries, after.entries);
  });

  it('keeps the other threads whole when one names more than an entry holds, and tells how many it dropped', () => {
    const many = Array.from({ length: WITHHELD_KEYS + 2 }, (_key, at) => `k${at}`);
    const after = withheldAfter([entry('a#2', ['other'])], read('a#1', many, { at: T0 + 1 }));
    assert.equal(after.dropped, 2);
    assert.deepEqual(after.entries.map(({ ref, keys }) => [ref, keys.length]), [['a#1', WITHHELD_KEYS], ['a#2', 1]]);
  });

  it('drops the oldest entry over the most it keeps', () => {
    const full = Array.from({ length: WITHHELD_ENTRIES }, (_entry, at) => entry(`a#${at}`, ['k'], { at: T0 + at }));
    const refs = withheldAfter(full, read('b#1', ['k'], { at: T0 + WITHHELD_ENTRIES })).entries.map(({ ref }) => ref);
    assert.equal(refs.length, WITHHELD_ENTRIES);
    assert.equal(refs[0], 'b#1');
    assert.equal(refs.includes('a#0'), false);
  });
});

describe('parseWithheld', () => {
  it('reads back what was written', () => {
    const entries = [entry('a#1', ['k1']), entry('a#1', ['k2'], { part: 'text' })];
    assert.deepEqual(parseWithheld(formatWithheld(entries)), { entries, damaged: false });
  });

  it('tells a file it cannot read, or can read only in part, so a lost hold is never silent', () => {
    for (const text of ['', 'not json', '{"v":2,"entries":[]}', '{"v":1}']) {
      assert.deepEqual(parseWithheld(text), { entries: [], damaged: true }, text);
    }
    const good = entry('a#1', ['k1']);
    for (const bad of [null, { ...good, part: 'title' }, { ...good, keys: [1] }, { ...good, at: 'now' }, { ...good, ref: 1 }]) {
      assert.deepEqual(parseWithheld(JSON.stringify({ v: 1, entries: [good, bad] })), { entries: [good], damaged: true });
    }
  });
});

describe('WithheldStore', () => {
  it('holds nothing before the first text is held, and then what was kept', async () => {
    const store = new WithheldStore(new MemoryFiles(), PATH, new CountingMutex());
    assert.deepEqual(await store.read(), { entries: [], damaged: false });
    assert.equal(await store.keep(read('a#1', ['k1'])), 0);
    assert.deepEqual(await store.read(), { entries: [entry('a#1', ['k1'])], damaged: false });
  });

  it('takes no lock for a read that held nothing and had nothing kept', async () => {
    const mutex = new CountingMutex();
    const store = new WithheldStore(new MemoryFiles(), PATH, mutex);
    await store.keep(read('a#1', []));
    assert.equal(mutex.runs, 0);
    await store.keep(read('a#1', ['k1']));
    await store.keep(read('a#1', []));
    assert.equal(mutex.runs, 2);
    assert.deepEqual((await store.read()).entries, []);
  });

  it('tells its caller how many keys it dropped', async () => {
    const many = Array.from({ length: WITHHELD_KEYS + 3 }, (_key, at) => `k${at}`);
    assert.equal(await new WithheldStore(new MemoryFiles(), PATH, new CountingMutex()).keep(read('a#1', many)), 3);
  });

  it('keeps a read over a damaged file, which then reads whole', async () => {
    const files = new MemoryFiles();
    await files.write(PATH, 'not json');
    const store = new WithheldStore(files, PATH, new CountingMutex());
    assert.equal(await store.keep(read('a#1', ['k1'])), 0);
    assert.deepEqual(await store.read(), { entries: [entry('a#1', ['k1'])], damaged: false });
  });

  it('lets a busy lock reach its caller, who then knows the names were not kept', async () => {
    await assert.rejects(new WithheldStore(new MemoryFiles(), PATH, busy).keep(read('a#1', ['k1'])), LockBusyError);
  });
});
