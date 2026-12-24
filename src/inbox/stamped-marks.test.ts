import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { WatchedFiles } from '../testing/watched-files.ts';
import { MARK_VERSION, type InboxMark } from './marks.ts';
import { StampedMarks } from './stamped-marks.ts';
import { inboxMarkLogOf } from './store.ts';

const MARKS = join('team', 'state', 'inbox-marks.jsonl');

function markAt(area: string, line: number): InboxMark {
  return { v: MARK_VERSION, area, line, at: '2030-01-07T09:00:00.000Z', hostSession: null, lastLineHash: 'abcd' };
}

/** Files whose next read of the marks fails once, as one refused by a virus scanner does. */
class RefusingFiles extends MemoryFiles {
  refuse = false;

  override async read(path: string): Promise<string | undefined> {
    if (this.refuse) {
      this.refuse = false;
      throw new Error('EPERM');
    }
    return await super.read(path);
  }
}

describe('StampedMarks', () => {
  it('reads the log once however often it is asked, and again only when it moved', async () => {
    const files = new MemoryFiles();
    const log = inboxMarkLogOf(files, MARKS);
    await log.append(markAt('alpha', 1));
    const watched = new WatchedFiles(files);
    const marks = new StampedMarks(watched, MARKS);

    assert.equal((await marks.look()).byArea.get('alpha')?.line, 1);
    await Promise.all([marks.look(), marks.look()]);
    assert.equal(watched.opened().length, 1);

    await log.append(markAt('alpha', 2));
    assert.equal((await marks.look()).byArea.get('alpha')?.line, 2);
    assert.equal(watched.opened().length, 2);
  });

  it('holds no mark for a log that is not there, and sees it once it is written', async () => {
    const files = new MemoryFiles();
    const marks = new StampedMarks(files, MARKS);
    assert.deepEqual(await marks.look(), { byArea: new Map(), unreadable: 0, newer: 0 });
    await inboxMarkLogOf(files, MARKS).append(markAt('bravo', 3));
    assert.equal((await marks.look()).byArea.get('bravo')?.line, 3);
  });

  it('counts the lines it left out', async () => {
    const files = new MemoryFiles();
    await files.write(MARKS, `not json\n${JSON.stringify({ ...markAt('alpha', 1), v: 99 })}\n`);
    const { unreadable, newer } = await new StampedMarks(files, MARKS).look();
    assert.deepEqual({ unreadable, newer }, { unreadable: 1, newer: 1 });
  });

  it('keeps no failed read: the next ask reads again though the log did not move', async () => {
    const files = new RefusingFiles();
    await inboxMarkLogOf(files, MARKS).append(markAt('alpha', 1));
    const marks = new StampedMarks(files, MARKS);
    files.refuse = true;
    await assert.rejects(marks.look(), /EPERM/);
    assert.equal((await marks.look()).byArea.get('alpha')?.line, 1);
  });
});
