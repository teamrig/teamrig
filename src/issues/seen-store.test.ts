import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { outsideText } from '../outside-text/outside-text.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { markOf, type Seen } from './seen.ts';
import type { ThreadRead } from './thread-read.ts';
import { SEEN_KEEP, SeenStore, seenRef } from './seen-store.ts';

const DIR = join('state', 'seen');

const ISSUE: ThreadRead = { state: 'open', title: outsideText('Fix it'), body: outsideText(''), labels: [], assignees: [], comments: 0, pull: null };

function seen(number: number, at: number, read: ThreadRead = ISSUE): Seen {
  return { ref: seenRef({ repo: 'acme/web', number }), at, mark: markOf(read) };
}

describe('the seen store (T3211)', () => {
  it("keeps a thread's mark by its task's ref, in one file per session", async () => {
    const files = new MemoryFiles();
    const store = new SeenStore(files, DIR);
    assert.equal(seenRef({ repo: 'acme/web', number: 7 }), 'gh:acme/web#7');
    await store.keep('tr-a', [seen(7, 1_000)]);
    assert.deepEqual([...(await store.marks('tr-a')).values()], [seen(7, 1_000)]);
    assert.equal((await store.marks('tr-b')).size, 0);
    assert.deepEqual(files.paths(), ['state/seen/tr-a.json']);
  });

  it("replaces a ref's mark with the newer read and keeps the marks another run saved since this one read", async () => {
    const store = new SeenStore(new MemoryFiles(), DIR);
    await store.keep('tr-a', [seen(7, 1_000), seen(8, 1_000)]);
    await store.keep('tr-a', [seen(7, 2_000, { ...ISSUE, comments: 1 })]);
    const marks = await store.marks('tr-a');
    assert.deepEqual(marks.get('gh:acme/web#7'), seen(7, 2_000, { ...ISSUE, comments: 1 }));
    assert.deepEqual(marks.get('gh:acme/web#8'), seen(8, 1_000));
  });

  it('keeps only the newest marks, so a long-lived session file stays small', async () => {
    const store = new SeenStore(new MemoryFiles(), DIR);
    await store.keep('tr-a', Array.from({ length: SEEN_KEEP + 2 }, (_, index) => seen(index + 1, index)));
    const marks = await store.marks('tr-a');
    assert.equal(marks.size, SEEN_KEEP);
    assert.equal(marks.has('gh:acme/web#1'), false);
    assert.equal(marks.has('gh:acme/web#2'), false);
    assert.equal(marks.has(`gh:acme/web#${SEEN_KEEP + 2}`), true);
  });

  it('reads a damaged file as no marks, writes nothing for no entries, and refuses a session id that is no id', async () => {
    const files = new MemoryFiles({ [join(DIR, 'tr-a.json')]: '{not json' });
    const store = new SeenStore(files, DIR);
    assert.equal((await store.marks('tr-a')).size, 0);
    await store.keep('tr-b', []);
    assert.equal(files.get(join(DIR, 'tr-b.json')), undefined);
    await assert.rejects(store.marks('../x'), /not valid/);
  });
});
