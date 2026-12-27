import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { FileCounters, type FileCountersDeps } from './counters.ts';

const KIT = '/me/kit';
const COUNTERS_JSON = `${KIT}/relay/counters.json`;
const HOME = new Uint8Array(32).fill(9);
const laptop = new Uint8Array(32).fill(1);
const desktop = new Uint8Array(32).fill(2);
const epoch = new Uint8Array(8).fill(4);

function setUp(over: Partial<FileCountersDeps> = {}) {
  const files = new MemoryFiles();
  const lock = new InlineMutex();
  const deps: FileCountersDeps = {
    files,
    writeDurable: (path, text) => files.write(path, text),
    kitHome: KIT,
    homeId: HOME,
    lock,
    random: (bytes) => new Uint8Array(randomBytes(bytes)),
    ...over,
  };
  return { files, lock, deps, counters: new FileCounters(deps) };
}

/** A file with one counter each way, as the store writes it. */
async function written() {
  const made = setUp();
  await made.counters.next(laptop);
  await made.counters.raise(laptop, { epoch, seq: 5n });
  return { ...made, text: made.files.get(COUNTERS_JSON) ?? '' };
}

describe('FileCounters', () => {
  it('counts each recipient on its own, in one epoch, never giving a seq twice over a restart', async () => {
    const { counters, deps, lock } = setUp();
    const first = await counters.next(laptop);
    assert.equal(first.epoch.length, 8);
    const later = [await counters.next(laptop), await counters.next(desktop)];
    const again = new FileCounters(deps);
    later.push(await again.next(laptop), await again.next(desktop));
    assert.deepEqual(later.map(({ seq }) => seq), [2n, 1n, 3n, 2n]);
    assert.equal(first.seq, 1n);
    assert.ok(later.every((position) => Buffer.from(position.epoch).equals(first.epoch)));
    assert.equal(lock.runs, 5);
  });

  it('gives a position only once the disk holds it', async () => {
    const steps: string[] = [];
    const { counters } = setUp({
      writeDurable: async () => {
        await Promise.resolve();
        steps.push('on disk');
      },
    });
    await counters.next(laptop);
    steps.push('given');
    await counters.raise(laptop, { epoch, seq: 1n });
    steps.push('raised');
    assert.deepEqual(steps, ['on disk', 'given', 'on disk', 'raised']);
  });

  it('gives no position the disk did not take', async () => {
    const { counters } = setUp({ writeDurable: () => Promise.reject(new Error('the disk is full')) });
    await assert.rejects(counters.next(laptop), /the disk is full/);
    await assert.rejects(counters.raise(laptop, { epoch, seq: 1n }), /the disk is full/);
  });

  it('keeps a mark per sender and epoch that only rises, over a restart', async () => {
    const { counters, deps, files } = setUp();
    assert.equal(await counters.highWater(laptop, epoch), undefined);
    assert.deepEqual(files.paths(), []);
    await counters.raise(laptop, { epoch, seq: 5n });
    await counters.raise(laptop, { epoch, seq: 3n });
    await counters.raise(laptop, { epoch: new Uint8Array(8), seq: 0n });
    const again = new FileCounters(deps);
    assert.equal(await again.highWater(laptop, epoch), 5n);
    assert.equal(await again.highWater(laptop, new Uint8Array(8)), 0n);
    assert.equal(await again.highWater(desktop, epoch), undefined);
  });

  it('holds the largest seq the wire carries', async () => {
    const { counters } = setUp();
    const largest = 2n ** 64n - 1n;
    await counters.raise(laptop, { epoch, seq: largest });
    assert.equal(await counters.highWater(laptop, epoch), largest);
  });

  it('writes nothing for a seq at or below the mark', async () => {
    const { counters, files, text } = await written();
    await counters.raise(laptop, { epoch, seq: 5n });
    assert.equal(files.get(COUNTERS_JSON), text);
  });

  it('starts another epoch, with no counter kept, when its file is gone or is another home\'s', async () => {
    const { counters, deps, files } = await written();
    const before = await counters.next(laptop);
    const other = new FileCounters({ ...deps, homeId: desktop });
    assert.equal(await other.highWater(laptop, epoch), undefined);
    const moved = await other.next(laptop);
    assert.equal(moved.seq, 1n);
    assert.notDeepEqual(moved.epoch, before.epoch);
    await files.remove(COUNTERS_JSON);
    const anew = await counters.next(laptop);
    assert.equal(anew.seq, 1n);
    assert.notDeepEqual(anew.epoch, before.epoch);
  });

  it('refuses every call, and leaves the file as it is, when it is damaged or a newer teamrig wrote it', async () => {
    const edits: readonly (readonly [string, string, RegExp])[] = [
      ['"format": 1', '"format": 2', /written by a newer teamrig \(format 2\)/],
      ['{', '[', /cannot be read/],
      ['"homeId"', '"home"', /not as teamrig wrote them/],
      ['"epoch"', '"era"', /not as teamrig wrote them/],
      ['"sent": [', '"sent": ["laptop",', /not as teamrig wrote them/],
      ['"sent"', '"mailed"', /not as teamrig wrote them/],
      ['"taken"', '"seen"', /not as teamrig wrote them/],
      ['"to"', '"for"', /not as teamrig wrote them/],
      ['"from"', '"of"', /not as teamrig wrote them/],
      ['"seq": "5"', '"seq": 5', /not as teamrig wrote them/],
      ['"seq": "1"', '"seq": "-1"', /not as teamrig wrote them/],
    ];
    for (const [from, to, problem] of edits) {
      const { counters, files, text } = await written();
      const edited = text.replace(from, to);
      assert.notEqual(edited, text, from);
      await files.write(COUNTERS_JSON, edited);
      await assert.rejects(counters.next(laptop), problem, from);
      await assert.rejects(counters.raise(laptop, { epoch, seq: 9n }), problem, from);
      await assert.rejects(counters.highWater(laptop, epoch), problem, from);
      assert.equal(files.get(COUNTERS_JSON), edited);
    }
  });

  it('takes no id or epoch of another length, which it could not read back', async () => {
    const { counters, files } = setUp();
    await assert.rejects(counters.next(new Uint8Array(31)));
    await assert.rejects(counters.raise(new Uint8Array(31), { epoch, seq: 1n }));
    await assert.rejects(counters.raise(laptop, { epoch: new Uint8Array(7), seq: 1n }));
    assert.deepEqual(files.paths(), []);
  });
});
