import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { Files } from '../core/files.ts';
import { FileLock, type LockTimings } from '../core/lock.ts';
import type { ProcessRow } from './memory.ts';
import { parseSample, type ProcessSharing, sampleText, sharedProcessList } from './shared-processes.ts';

const FILE = '/kit/process-sample.txt';
const CLAIM = '/kit/process-sample.claim';
const INTERVAL = 15_000;
const TIMINGS: LockTimings = { ttlMs: 60_000, pollMs: 50, waitMs: 0 };
/** This process (42) and another step's (7). */
const RUNNING = new Set([42, 7]);
const ROWS: readonly ProcessRow[] = [
  { pid: 10, parent: 1, bytes: 2048, startedMs: 500, committed: 4096 },
  { pid: 11, parent: 10, bytes: 1024 },
];
const OLD_ROWS: readonly ProcessRow[] = [{ pid: 3, parent: 1, bytes: 99 }];

/** A lister that counts its calls. */
function lister(rows: readonly ProcessRow[] | undefined): { readonly list: () => Promise<readonly ProcessRow[] | undefined>; calls: number } {
  const counted = {
    calls: 0,
    list: async (): Promise<readonly ProcessRow[] | undefined> => {
      counted.calls += 1;
      return rows;
    },
  };
  return counted;
}

function sharingOf(files: Files, clock: FakeClock, pid = 42): ProcessSharing {
  const claim = new FileLock(CLAIM, TIMINGS, { files, clock, sleep: clock.sleep, pid, alive: (other) => RUNNING.has(other), newId: () => `take-${pid}` });
  return { file: FILE, files, clock, claim };
}

describe('sampleText and parseSample', () => {
  it('read back a sample as written, Windows rows with their commit and ps rows without', () => {
    assert.deepEqual(parseSample(sampleText(1_000, ROWS)), { takenAt: 1_000, rows: ROWS });
  });

  it('write a start of 0 for a row that tells only what it committed, so the commit stays in its column', () => {
    const text = sampleText(5, [{ pid: 4, parent: 1, bytes: 8, committed: 16 }]);
    assert.equal(text, 'taken 5\n4,1,8,0,16\n');
  });

  it('find no sample in text without a taken line', () => {
    assert.equal(parseSample('10,1,2048\n'), undefined);
  });
});

describe('sharedProcessList', () => {
  it('reads back a sample younger than one interval and lists nothing', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({ [FILE]: sampleText(100_000 - INTERVAL + 1, OLD_ROWS) }, clock);
    const counted = lister(ROWS);
    const rows = await sharedProcessList(sharingOf(files, clock), INTERVAL, counted.list)();
    assert.deepEqual(rows, OLD_ROWS);
    assert.equal(counted.calls, 0);
  });

  it('lists once for a sample an interval old, writes it for the other steps and releases the claim', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({ [FILE]: sampleText(100_000 - INTERVAL, OLD_ROWS) }, clock);
    const counted = lister(ROWS);
    const rows = await sharedProcessList(sharingOf(files, clock), INTERVAL, counted.list)();
    assert.deepEqual(rows, ROWS);
    assert.equal(counted.calls, 1);
    assert.deepEqual(parseSample((await files.read(FILE)) ?? ''), { takenAt: 100_000, rows: ROWS });
    assert.equal(await files.read(CLAIM), undefined);
  });

  it('lists anew for a sample dated ahead of the clock', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({ [FILE]: sampleText(100_500, OLD_ROWS) }, clock);
    const counted = lister(ROWS);
    assert.deepEqual(await sharedProcessList(sharingOf(files, clock), INTERVAL, counted.list)(), ROWS);
    assert.equal(counted.calls, 1);
  });

  it('a step that writes the sample spares the next step its list', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({}, clock);
    const first = lister(ROWS);
    const second = lister(OLD_ROWS);
    await sharedProcessList(sharingOf(files, clock, 42), INTERVAL, first.list)();
    clock.advance(INTERVAL - 1);
    assert.deepEqual(await sharedProcessList(sharingOf(files, clock, 7), INTERVAL, second.list)(), ROWS);
    assert.equal(second.calls, 0);
  });

  it('reads the older sample while another step holds the claim', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles(
      { [FILE]: sampleText(100_000 - 2 * INTERVAL, OLD_ROWS), [CLAIM]: JSON.stringify({ pid: 7, at: 100_000, id: 'take-7' }) },
      clock,
    );
    const counted = lister(ROWS);
    assert.deepEqual(await sharedProcessList(sharingOf(files, clock), INTERVAL, counted.list)(), OLD_ROWS);
    assert.equal(counted.calls, 0);
  });

  it('lists on its own, writing nothing, when the claim is held and the sample is three intervals old', async () => {
    const clock = new FakeClock(100_000);
    const old = sampleText(100_000 - 3 * INTERVAL, OLD_ROWS);
    const files = new MemoryFiles({ [FILE]: old, [CLAIM]: JSON.stringify({ pid: 7, at: 100_000, id: 'take-7' }) }, clock);
    const counted = lister(ROWS);
    assert.deepEqual(await sharedProcessList(sharingOf(files, clock), INTERVAL, counted.list)(), ROWS);
    assert.equal(counted.calls, 1);
    assert.equal(await files.read(FILE), old);
  });

  it('lists on its own when the claim is held and there is no sample', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({ [CLAIM]: JSON.stringify({ pid: 7, at: 100_000, id: 'take-7' }) }, clock);
    const counted = lister(ROWS);
    assert.deepEqual(await sharedProcessList(sharingOf(files, clock), INTERVAL, counted.list)(), ROWS);
    assert.equal(counted.calls, 1);
  });

  it('lists once for calls that overlap in one process', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({}, clock);
    const counted = lister(ROWS);
    const sampled = sharedProcessList(sharingOf(files, clock), INTERVAL, counted.list);
    const both = await Promise.all([sampled(), sampled()]);
    assert.deepEqual(both, [ROWS, ROWS]);
    assert.equal(counted.calls, 1);
  });

  it('writes no sample when the processes cannot be listed', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({}, clock);
    assert.equal(await sharedProcessList(sharingOf(files, clock), INTERVAL, lister(undefined).list)(), undefined);
    assert.equal(await files.read(FILE), undefined);
  });

  it('still returns the rows when the sample cannot be written', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({}, clock);
    const failing: ProcessSharing = {
      ...sharingOf(files, clock),
      files: {
        read: async (path) => files.read(path),
        write: async () => {
          throw new Error('disk full');
        },
      },
    };
    const counted = lister(ROWS);
    assert.deepEqual(await sharedProcessList(failing, INTERVAL, counted.list)(), ROWS);
    assert.equal(counted.calls, 1);
  });

  it('lists when the sample cannot be read', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({}, clock);
    const failing: ProcessSharing = {
      ...sharingOf(files, clock),
      files: {
        read: async () => {
          throw new Error('denied');
        },
        write: async (path, text) => files.write(path, text),
      },
    };
    const counted = lister(ROWS);
    assert.deepEqual(await sharedProcessList(failing, INTERVAL, counted.list)(), ROWS);
    assert.equal(counted.calls, 1);
  });
});
