import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { WatchedFiles } from '../testing/watched-files.ts';
import type { HostShare } from './host-lock.ts';
import { parseShare, SHARE_NAME, stored } from './lock-records.ts';
import { entryText, RecordFolder, type RecordState } from './record-folder.ts';

const FOLDER = join('state', 'host.lock.shared');
const A = join(FOLDER, 'a.json');

/** Memory files whose stamps and change times a spec can hold still, and which run a spec's act while a read is under way. */
class StillFiles extends MemoryFiles {
  /** While true, every file has one stamp, whatever is written. */
  still = false;
  /** While true, every file last changed long ago, as one renamed into place may say. */
  longAgo = false;
  /** Runs once, after the next read took its text and before it answers. */
  duringRead: (() => Promise<void>) | undefined;

  override async stamp(path: string): Promise<string | undefined> {
    const stamp = await super.stamp(path);
    return this.still && stamp !== undefined ? 'one stamp' : stamp;
  }

  override async modifiedAt(path: string): Promise<number | undefined> {
    const at = await super.modifiedAt(path);
    return this.longAgo && at !== undefined ? 0 : at;
  }

  override async read(path: string): Promise<string | undefined> {
    const text = await super.read(path);
    const act = this.duringRead;
    this.duringRead = undefined;
    await act?.();
    return text;
  }
}

function share(id: string, expiresAt = '2030-01-08T11:00:00.000Z'): HostShare {
  return { id, pid: 7, session: 'po', purpose: 'test', acquiredAt: '2030-01-08T10:00:00.000Z', expiresAt, reserveMb: 100 };
}

function world() {
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  const memory = new StillFiles({}, clock);
  const faulty = new FaultyFiles(memory);
  const files = new WatchedFiles(faulty);
  const folder = new RecordFolder(FOLDER, SHARE_NAME, parseShare, { files, clock });
  return { clock, memory, faulty, files, folder };
}

const isExpired = (at: string) => (state: RecordState<HostShare>) => state.kind === 'record' && state.record.expiresAt <= at;

describe('RecordFolder (T8438)', () => {
  it('reads a settled file once, and again only once its stamp changes', async () => {
    const { clock, memory, files, folder } = world();
    await memory.write(A, stored(share('a')));
    clock.advance(2_000);
    assert.deepEqual(await folder.refresh('stamps'), { changed: true, failed: [] });
    assert.deepEqual(await folder.refresh('stamps'), { changed: false, failed: [] });
    assert.equal(files.opened().length, 1);
    await memory.write(A, stored(share('a', '2030-01-08T12:00:00.000Z')));
    assert.equal((await folder.refresh('stamps')).changed, true);
    assert.deepEqual(folder.entries(), [{ name: 'a.json', state: { kind: 'record', record: share('a', '2030-01-08T12:00:00.000Z') } }]);
  });

  it('looks only at the stamps of the names it is given, and still finds a new file and one that left', async () => {
    const { clock, memory, folder } = world();
    const B = join(FOLDER, 'b.json');
    await memory.write(A, stored(share('a')));
    await memory.write(B, stored(share('b')));
    clock.advance(2_000);
    await folder.refresh('stamps');
    await memory.write(A, stored(share('a', '2030-01-08T12:00:00.000Z')));
    assert.equal((await folder.refresh(new Set(['b.json']))).changed, false);
    assert.equal((await folder.refresh(new Set(['a.json']))).changed, true);
    await memory.remove(B);
    await memory.write(join(FOLDER, 'c.json'), stored(share('c')));
    assert.equal((await folder.refresh(new Set())).changed, true);
    assert.deepEqual(folder.entries().map(({ name }) => name), ['a.json', 'c.json']);
  });

  it('reads a file changed less than 2 s ago again, so a second write under one stamp is seen', async () => {
    const { memory, folder } = world();
    memory.still = true;
    await memory.write(A, stored(share('a')));
    await folder.refresh('stamps');
    await memory.write(A, stored(share('a', '2030-01-08T12:00:00.000Z')));
    assert.equal((await folder.refresh('stamps')).changed, true);
  });

  it('sees at the next look a write that came while it read, whatever change time the file says', async () => {
    const { memory, folder } = world();
    memory.longAgo = true;
    await memory.write(A, stored(share('a')));
    memory.duringRead = () => memory.write(A, stored(share('a', '2030-01-08T12:00:00.000Z')));
    await folder.refresh('stamps');
    assert.equal((await folder.refresh('stamps')).changed, true);
    assert.deepEqual(folder.entries()[0]?.state, { kind: 'record', record: share('a', '2030-01-08T12:00:00.000Z') });
  });

  it('removes a file only on its text of now: one kept as expired and renewed under the same stamp stays', async () => {
    const { clock, memory, folder } = world();
    await memory.write(A, stored(share('a', '2030-01-08T10:00:01.000Z')));
    clock.advance(60_000);
    memory.still = true;
    await folder.refresh('stamps');
    await memory.write(A, stored(share('a', '2030-01-08T12:00:00.000Z')));
    assert.deepEqual(await folder.removeWhen('a.json', isExpired('2030-01-08T10:01:00.000Z')), { kind: 'kept' });
    assert.notEqual(memory.get(A), undefined);
    assert.deepEqual(await folder.removeWhen('a.json', isExpired('2030-01-08T13:00:00.000Z')), { kind: 'gone' });
    assert.equal(memory.get(A), undefined);
    assert.deepEqual(folder.entries(), []);
  });

  it('keeps what it last read of a file that cannot be read now, tells its code alone, and reads it again', async () => {
    const { clock, memory, faulty, folder } = world();
    await memory.write(A, stored(share('a')));
    clock.advance(60_000);
    await folder.refresh('stamps');
    faulty.fail('read', A, systemError('EBUSY', 'a message with the content'));
    const failed = [{ folder: FOLDER, name: 'a.json', code: 'EBUSY' }];
    assert.deepEqual(await folder.refresh('read'), { changed: false, failed });
    assert.equal(folder.entries()[0]?.state.kind, 'record');
    assert.deepEqual(await folder.removeWhen('a.json', () => true), { kind: 'failed', entry: failed[0] });
    faulty.mend('read', A);
    assert.deepEqual(await folder.refresh(new Set()), { changed: false, failed: [] });
  });

  it('holds a new file it could not read as unread, beside the others, and a text that is no record as damaged', async () => {
    const { memory, faulty, folder } = world();
    await memory.write(A, stored(share('a')));
    await memory.write(join(FOLDER, 'b.json'), '{');
    faulty.fail('read', A, systemError('EACCES'));
    assert.equal((await folder.refresh('stamps')).failed.length, 1);
    assert.deepEqual(folder.entries().map(({ state }) => state.kind), ['unread', 'damaged']);
  });

  it('asks for no read of a file it wrote itself, and tells when another process removed it', async () => {
    const { memory, files, folder } = world();
    await folder.add('a.json', share('a'));
    assert.equal(await folder.replace('a.json', share('a', '2030-01-08T12:00:00.000Z')), true);
    assert.deepEqual(await folder.refresh(new Set(['a.json'])), { changed: false, failed: [] });
    assert.deepEqual(files.opened(), []);
    await memory.remove(A);
    assert.equal(await folder.replace('a.json', share('a')), false);
    assert.equal(memory.get(A), undefined);
    assert.equal(folder.has('a.json'), false);
    assert.equal(await folder.drop('a.json'), false);
  });

  it('never reads the moment its own file is gone, while it is written again, as a file that left', async () => {
    const { memory, folder } = world();
    await folder.add('a.json', share('a'));
    const write = memory.write.bind(memory);
    let during: boolean | undefined;
    memory.write = async (path, text) => {
      during = (await folder.refresh('stamps')).changed;
      await write(path, text);
    };
    await folder.replace('a.json', share('a', '2030-01-08T12:00:00.000Z'));
    assert.equal(during, false);
    assert.equal(folder.has('a.json'), true);
  });

  it('names an entry in a message only when its name is plain', () => {
    assert.equal(entryText(FOLDER, 'a-1_b.json'), join(FOLDER, 'a-1_b.json'));
    for (const name of ['a\nb.json', `a${String.fromCharCode(27)}.json`, `${'a'.repeat(121)}.json`]) {
      assert.equal(entryText(FOLDER, name), `an entry with an unusual name in ${FOLDER}`);
    }
  });
});
