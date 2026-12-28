import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { claimPathOf, claimsDirOf } from './claims.ts';
import { RUN_LOG_MAX_KEEP_MS, RUN_LOG_MIN_KEEP_MS, RUN_LOGS_MAX_BYTES, previewRunLogs, trimRunLogs } from './detached-logs.ts';
import { runRecordPathOf } from './detached-runs.ts';
import { parkedDirOf, parkedPathOf } from './parked.ts';

const DIR = resolve('/', 'deploys', 'detached');
const NOW = Date.parse('2030-02-20T10:00:00.000Z');
const HOUR_MS = 60 * 60 * 1_000;

/** Files whose logs were last written at set times and, where a spec says so, hold more bytes than their text. */
class AgedFiles extends MemoryFiles {
  private readonly ages = new Map<string, number>();
  private readonly sizes = new Map<string, number>();
  readonly refused = new Set<string>();

  async log(id: string, ageMs: number, bytes?: number): Promise<string> {
    const path = join(DIR, `${id}.log`);
    await this.write(path, 'output\n');
    this.ages.set(path, NOW - ageMs);
    if (bytes !== undefined) {
      this.sizes.set(path, bytes);
    }
    return path;
  }

  override async modifiedAt(path: string): Promise<number | undefined> {
    return this.ages.get(path) ?? (await super.modifiedAt(path));
  }

  override async size(path: string): Promise<number | undefined> {
    const real = await super.size(path);
    return real === undefined ? undefined : (this.sizes.get(path) ?? real);
  }

  override async remove(path: string): Promise<boolean> {
    if (this.refused.has(path)) {
      throw new Error('EPERM: held open');
    }
    return super.remove(path);
  }
}

const OLD = RUN_LOG_MAX_KEEP_MS + HOUR_MS;

/** The names left in the detached folder itself, its subfolders aside. */
async function left(files: MemoryFiles): Promise<string[]> {
  return (await files.list(DIR)).filter((name) => name.includes('.'));
}

describe('trimRunLogs (T8087)', () => {
  it('removes the log of a run that ended past the keep time and keeps a younger one', async () => {
    const files = new AgedFiles();
    await files.log('20300201-100000-1', OLD);
    await files.log('20300210-100000-2', RUN_LOG_MAX_KEEP_MS - HOUR_MS);
    assert.deepEqual(await trimRunLogs(files, DIR, NOW), { removed: 1, bytes: 7 });
    assert.deepEqual(await left(files), ['20300210-100000-2.log']);
  });

  it('keeps the log of a parked, a claimed and a recorded run however old and however much the logs hold', async () => {
    const files = new AgedFiles();
    const [parked, claimed, recorded] = ['20300101-100000-1', '20300101-100000-2', '20300101-100000-3'];
    for (const id of [parked, claimed, recorded]) {
      await files.log(id, OLD, RUN_LOGS_MAX_BYTES);
    }
    await files.write(parkedPathOf(parkedDirOf(DIR), parked), 'not read as a step');
    await files.write(claimPathOf(claimsDirOf(DIR), claimed, 77), 'not read as a claim');
    await files.write(runRecordPathOf(DIR, recorded), 'not read as a record');
    assert.deepEqual(await trimRunLogs(files, DIR, NOW), { removed: 0, bytes: 0 });
    assert.deepEqual((await left(files)).filter((name) => name.endsWith('.log')), [parked, claimed, recorded].map((id) => `${id}.log`));
  });

  it('sees a step that moves from parked to claimed while its log is looked at', async () => {
    const id = '20300101-100000-1';
    const parkedPath = parkedPathOf(parkedDirOf(DIR), id);
    class Moving extends AgedFiles {
      override async size(path: string): Promise<number | undefined> {
        if (path === parkedPath) {
          await this.write(claimPathOf(claimsDirOf(DIR), id, 77), 'claim');
          await this.remove(parkedPath);
        }
        return super.size(path);
      }
    }
    const files = new Moving();
    const log = await files.log(id, OLD);
    await files.write(parkedPath, 'step');
    await trimRunLogs(files, DIR, NOW);
    assert.equal(files.get(log), 'output\n');
  });

  it('takes a claim of another run whose id only starts the same for no claim of this one', async () => {
    const files = new AgedFiles();
    await files.log('20300101-100000-1', OLD);
    await files.write(claimPathOf(claimsDirOf(DIR), '20300101-100000-12', 77), 'claim');
    assert.equal((await trimRunLogs(files, DIR, NOW)).removed, 1);
  });

  it('past the total removes the oldest first, only down to the total', async () => {
    const files = new AgedFiles();
    const half = RUN_LOGS_MAX_BYTES / 2;
    await files.log('20300217-100000-3', 3 * RUN_LOG_MIN_KEEP_MS, half);
    await files.log('20300215-100000-1', 5 * RUN_LOG_MIN_KEEP_MS, half);
    await files.log('20300216-100000-2', 4 * RUN_LOG_MIN_KEEP_MS, half);
    assert.deepEqual(await trimRunLogs(files, DIR, NOW), { removed: 1, bytes: half });
    assert.deepEqual(await left(files), ['20300216-100000-2.log', '20300217-100000-3.log']);
  });

  it('keeps a log written within the last day even past the total', async () => {
    const files = new AgedFiles();
    await files.log('20300101-100000-1', RUN_LOG_MIN_KEEP_MS - HOUR_MS, 3 * RUN_LOGS_MAX_BYTES);
    assert.deepEqual(await trimRunLogs(files, DIR, NOW), { removed: 0, bytes: 0 });
  });

  it("never touches a file no run's id names", async () => {
    const files = new AgedFiles();
    const names = ['dispatcher', 'dispatcher.previous', 'notes', '20300101-100000-1.old'];
    for (const name of names) {
      await files.log(name, OLD, RUN_LOGS_MAX_BYTES);
    }
    assert.deepEqual(await trimRunLogs(files, DIR, NOW), { removed: 0, bytes: 0 });
    assert.equal((await left(files)).length, names.length);
  });

  it('leaves a log that cannot be removed, says why, and trims the rest', async () => {
    const files = new AgedFiles();
    const held = await files.log('20300101-100000-1', OLD + HOUR_MS);
    await files.log('20300101-100000-2', OLD);
    files.refused.add(held);
    assert.deepEqual(await trimRunLogs(files, DIR, NOW), { removed: 1, bytes: 7, failure: `${held}: EPERM: held open` });
    assert.deepEqual(await left(files), ['20300101-100000-1.log']);
  });

  it('finds nothing to trim in a folder not there yet', async () => {
    assert.deepEqual(await trimRunLogs(new MemoryFiles(), DIR, NOW), { removed: 0, bytes: 0 });
  });
});

describe('previewRunLogs (T8087)', () => {
  /** Logs past the keep time, past the total, of a run still parked and too young to go. */
  async function mixed(): Promise<AgedFiles> {
    const files = new AgedFiles();
    const half = RUN_LOGS_MAX_BYTES / 2;
    await files.log('20300101-100000-1', OLD + HOUR_MS, 5);
    await files.log('20300101-100000-2', OLD, 9);
    await files.write(parkedPathOf(parkedDirOf(DIR), '20300101-100000-2'), 'step');
    await files.log('20300215-100000-3', 5 * RUN_LOG_MIN_KEEP_MS, half);
    await files.log('20300216-100000-4', 4 * RUN_LOG_MIN_KEEP_MS, half - 9);
    await files.log('20300220-090000-5', HOUR_MS, half);
    return files;
  }

  it('counts what a trim would remove and keep, and removes nothing', async () => {
    const files = await mixed();
    const before = await left(files);
    assert.deepEqual(await previewRunLogs(files, DIR, NOW), {
      trimmed: { count: 2, bytes: RUN_LOGS_MAX_BYTES / 2 + 5, oldestAt: NOW - OLD - HOUR_MS },
      kept: { count: 3, bytes: RUN_LOGS_MAX_BYTES, oldestAt: NOW - OLD },
    });
    assert.deepEqual(await left(files), before);
  });

  it('names just what the trim then removes', async () => {
    const files = await mixed();
    const { trimmed, kept } = await previewRunLogs(files, DIR, NOW);
    assert.deepEqual(await trimRunLogs(files, DIR, NOW), { removed: trimmed.count, bytes: trimmed.bytes });
    assert.deepEqual(await previewRunLogs(files, DIR, NOW), { trimmed: { count: 0, bytes: 0 }, kept });
  });

  it('counts a log it cannot look at as kept, and says why', async () => {
    const parked = parkedPathOf(parkedDirOf(DIR), '20300101-100000-1');
    class Unreadable extends AgedFiles {
      override async size(path: string): Promise<number | undefined> {
        if (path === parked) {
          throw new Error('EACCES: no look');
        }
        return super.size(path);
      }
    }
    const files = new Unreadable();
    const log = await files.log('20300101-100000-1', OLD);
    assert.deepEqual(await previewRunLogs(files, DIR, NOW), { trimmed: { count: 0, bytes: 0 }, kept: { count: 1, bytes: 7, oldestAt: NOW - OLD }, failure: `${log}: EACCES: no look` });
  });
});
