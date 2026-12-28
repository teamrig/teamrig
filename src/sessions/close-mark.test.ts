import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { CLOSE_MARK_FRESH_MS, CloseMarks } from './close-mark.ts';
import type { CloseRecord } from './log.ts';

const CLOSING = '/team/state/closing';
const AT = Date.parse('2030-01-08T10:00:00.000Z');
const CLOSE: CloseRecord = { kind: 'close', session: 'alpha', by: 'idle-pass', at: new Date(AT).toISOString(), hostSession: 'c1', idleMinutes: 75, freedMb: 1300, folder: '/work/app' };

async function marked(close: CloseRecord = CLOSE): Promise<{ readonly files: MemoryFiles; readonly marks: CloseMarks }> {
  const files = new MemoryFiles();
  const marks = new CloseMarks(files, { closing: CLOSING });
  await marks.write(close);
  return { files, marks };
}

describe('the close marks (T8281)', () => {
  it('reads back the close it marked, for its own session only', async () => {
    const { files, marks } = await marked();
    assert.deepEqual(files.paths(), ['/team/state/closing/alpha.json']);
    assert.deepEqual(await marks.read('alpha', AT, AT), CLOSE);
    assert.equal(await marks.read('bravo', AT, AT), undefined);
  });

  it('keeps only the newest mark of a session', async () => {
    const { marks } = await marked();
    const later: CloseRecord = { ...CLOSE, at: new Date(AT + 1_000).toISOString(), idleMinutes: 90 };
    await marks.write(later);
    assert.deepEqual(await marks.read('alpha', AT, AT + 1_000), later);
  });

  it('explains no end of a run that started after it', async () => {
    const { marks } = await marked();
    assert.equal(await marks.read('alpha', AT + 1, AT + 1), undefined);
  });

  it('explains no end once it is old, so a closer that died before its end hides no later crash', async () => {
    const { marks } = await marked();
    assert.deepEqual(await marks.read('alpha', AT - 1, AT + CLOSE_MARK_FRESH_MS), CLOSE);
    assert.equal(await marks.read('alpha', AT - 1, AT + CLOSE_MARK_FRESH_MS + 1), undefined);
  });

  it('reads a damaged mark as none', async () => {
    for (const text of ['', '{"v":1,"kind":"clo', 'null\n']) {
      const marks = new CloseMarks(new MemoryFiles({ [join(CLOSING, 'alpha.json')]: text }), { closing: CLOSING });
      assert.equal(await marks.read('alpha', AT, AT), undefined, JSON.stringify(text));
    }
  });

  it('drops a mark, and one that is not there without a word', async () => {
    const { files, marks } = await marked();
    await marks.drop('alpha');
    await marks.drop('alpha');
    assert.deepEqual(files.paths(), []);
  });
});
