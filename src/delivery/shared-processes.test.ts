import { describe, it } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { Files } from '../core/files.ts';
import { FileLock, type LockTimings } from '../core/lock.ts';
import type { Every, ProcessRow } from './memory.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { nodeProcessSharing, parseSample, type ProcessSharing, sampleText, sharedHostMemory, sharedProcessList } from './shared-processes.ts';

const FILE = '/kit/process-sample-v2.txt';
const CLAIM = '/kit/process-sample-v2.claim';
const INTERVAL = 15_000;
const TIMINGS: LockTimings = { ttlMs: 60_000, pollMs: 50, waitMs: 0 };
/** This process (42) and another step's (7). */
const RUNNING = new Set([42, 7]);
const MB = 1024 * 1024;
const ROWS: readonly ProcessRow[] = [
  { pid: 10, parent: 1, bytes: 2000 * MB, startedMs: 500, committed: 2500 * MB },
  { pid: 11, parent: 10, bytes: 1000 * MB },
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

  it('write six cells a row, - for a number its lister does not give, and read the - back as absent (T7734)', () => {
    const rows: readonly ProcessRow[] = [
      { pid: 4, parent: 1, bytes: 8, startedMs: 3, committed: 16, cpuMs: 1250 },
      { pid: 5, parent: 4, bytes: 8, cpuMs: 40 },
      { pid: 6, parent: 4, bytes: 8, committed: 16 },
    ];
    const text = sampleText(5, rows);
    assert.equal(text, 'taken 5\n4,1,8,3,16,1250\n5,4,8,-,-,40\n6,4,8,-,16,-\n');
    assert.deepEqual(parseSample(text), { takenAt: 5, rows });
  });

  it('leave out a line that is not six cells, or whose pid, parent or bytes is unknown or damaged', () => {
    assert.deepEqual(parseSample('taken 5\r\n4,1,8,3,16\n4,1,8,3,16,1,2\n-,1,8,-,-,-\n4,1,x,-,-,-\n4,1,8,,-,-\n7,1,8,-,-,-\r\n'), { takenAt: 5, rows: [{ pid: 7, parent: 1, bytes: 8 }] });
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

/** Host memory that counts how often it lists the host's processes. */
class CountingMemory extends FakeHostMemory {
  listed = 0;

  override async processes(): Promise<readonly ProcessRow[] | undefined> {
    this.listed += 1;
    return this.rows;
  }
}

/** A timer that never ticks: a watch samples only once, when it starts. */
const NO_TICKS: Every = () => () => undefined;

describe('sharedHostMemory', () => {
  it('two watches of one process list the processes once for both', async () => {
    const clock = new FakeClock(100_000);
    const memory = new CountingMemory().lists(ROWS);
    const shared = sharedHostMemory(memory, sharingOf(new MemoryFiles({}, clock), clock), NO_TICKS);
    const first = shared.watch(() => 10, INTERVAL);
    const second = shared.watch(() => 11, INTERVAL);
    assert.deepEqual(await first.stop(), { peakTreeMb: 3000, lowFreeMb: 8000, startFreeMb: 8000 });
    await second.stop();
    assert.equal(memory.listed, 1);
  });

  it('a watch in another process reads the sample the first one wrote', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({}, clock);
    const one = new CountingMemory().lists(ROWS);
    const other = new CountingMemory().lists(OLD_ROWS);
    await sharedHostMemory(one, sharingOf(files, clock, 42), NO_TICKS).watch(() => 10, INTERVAL).stop();
    const peaks = await sharedHostMemory(other, sharingOf(files, clock, 7), NO_TICKS).watch(() => 10, INTERVAL).stop();
    assert.deepEqual(peaks.peakTreeMb, 3000, 'measured from the shared sample, not its own list');
    assert.equal(other.listed, 0);
  });

  it('a look at the processes outside a watch lists them fresh', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({ [FILE]: sampleText(100_000, OLD_ROWS) }, clock);
    const memory = new CountingMemory().lists(ROWS);
    assert.deepEqual(await sharedHostMemory(memory, sharingOf(files, clock), NO_TICKS).processes(), ROWS);
    assert.equal(memory.listed, 1);
  });
});

describe('nodeProcessSharing', () => {
  it('keeps the sample in the kit home', () => {
    const home = join('kit', 'home');
    assert.equal(nodeProcessSharing(home, { alive: () => true }).file, join(home, 'process-sample-v2.txt'));
  });
});

describe('sharedHostMemory, outside its watches', () => {
  it('answers free memory, RAM, commit charge and holders as the host memory does', async () => {
    const clock = new FakeClock(100_000);
    const memory = new CountingMemory(6000);
    memory.charge = { usedMb: 10, limitMb: 20 };
    const shared = sharedHostMemory(memory, sharingOf(new MemoryFiles({}, clock), clock), NO_TICKS);
    assert.deepEqual([shared.freeMb(), shared.totalMb(), await shared.commit(), await shared.holders()], [6000, 32768, { usedMb: 10, limitMb: 20 }, []]);
  });

  it('lists the processes with their holders fresh, whatever sample is there (T8494)', async () => {
    const clock = new FakeClock(100_000);
    const files = new MemoryFiles({ [FILE]: sampleText(100_000, OLD_ROWS) }, clock);
    const memory = new CountingMemory().lists(ROWS).holds([{ name: 'node', mb: 3000, processes: 2 }]);
    const shared = sharedHostMemory(memory, sharingOf(files, clock), NO_TICKS);
    assert.deepEqual(await shared.processesWithHolders(), { rows: ROWS, holders: [{ name: 'node', mb: 3000, processes: 2 }] });
    assert.equal(memory.listed, 1);
  });
});

describe('nodeProcessSharing, on real files', () => {
  it('takes over a claim whose holder has ended, then writes the sample beside it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'teamrig-sample-'));
    try {
      await writeFile(join(home, 'process-sample-v2.claim'), JSON.stringify({ pid: 999_999, at: Date.now(), id: 'gone' }));
      const sharing = nodeProcessSharing(home, { alive: (pid) => pid !== 999_999 });
      assert.deepEqual(await sharedProcessList(sharing, INTERVAL, lister(ROWS).list)(), ROWS);
      assert.deepEqual(parseSample((await sharing.files.read(sharing.file)) ?? '')?.rows, ROWS);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
