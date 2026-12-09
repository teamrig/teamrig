import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import {
  AgedLogFile,
  BY_AGE,
  byAge,
  splitByAge,
  splitSupersededBefore,
  SUPERSEDED_KEEP_MS,
  supersededBefore,
  type AgePolicy,
  type AgeRule,
  type RecordKey,
  type Superseding,
} from './aged-log.ts';
import { stringField } from './guards.ts';
import { parseObject } from './jsonl.ts';
import type { Files } from './files.ts';

const LIVE = 'state/inbox-shown.jsonl';
const ARCHIVE = 'state/archive';
const NOW = '2030-01-20T10:00:00.000Z';
const ARCHIVE_FILE = join(ARCHIVE, 'inbox-shown-20300120.jsonl');
const POLICY: AgePolicy = { keepDays: 7, slackDays: 1 };

/** One record line for `key` written at `at`. */
function line(key: string, at: string): string {
  return `${JSON.stringify({ v: 1, key, at })}\n`;
}

/** The newest line for each key, by file order, as the dedup logs' readers take it. */
function newestByKey(text: string): Map<string, string> {
  const newest = new Map<string, string>();
  for (const raw of text.split('\n').filter((entry) => entry !== '')) {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && 'key' in parsed && typeof parsed.key === 'string') {
      newest.set(parsed.key, raw);
    }
  }
  return newest;
}

/** The test records' key; a record without one is no key's. */
const KEY_OF: RecordKey = (record) => stringField(record, 'key');
/** Superseding as a run at NOW reads it: a record goes once a newer one of its key is a day old. */
const SUPERSEDING: Superseding = { keyOf: KEY_OF, beforeMs: Date.parse(NOW) - SUPERSEDED_KEEP_MS };

function logOn(files: Files, clock: FakeClock, mutex = new InlineMutex(), rule: AgeRule = BY_AGE): AgedLogFile {
  return new AgedLogFile({ files, mutex, clock }, { live: LIVE, archive: ARCHIVE, name: 'inbox-shown' }, POLICY, rule);
}

describe('splitByAge', () => {
  const cutoff = Date.parse('2030-01-13T10:00:00Z');

  it('moves the leading records dated before the cutoff, and a damaged line among them', () => {
    const text = line('a', '2030-01-01T00:00:00Z') + 'torn {\n' + line('b', '2030-01-12T00:00:00Z') + line('c', '2030-01-14T00:00:00Z') + line('d', '2030-01-19T00:00:00Z');
    const split = splitByAge(text, cutoff);
    assert.equal(split.moved, line('a', '2030-01-01T00:00:00Z') + 'torn {\n' + line('b', '2030-01-12T00:00:00Z'));
    assert.equal(split.kept, line('c', '2030-01-14T00:00:00Z') + line('d', '2030-01-19T00:00:00Z'));
    assert.deepEqual([split.movedLines, split.keptLines], [3, 2]);
  });

  it('keeps an old record written after a newer one, so no key loses its newest record', () => {
    const text = line('a', '2030-01-01T00:00:00Z') + line('b', '2030-01-14T00:00:00Z') + line('a', '2030-01-02T00:00:00Z') + line('b', '2030-01-03T00:00:00Z');
    const split = splitByAge(text, cutoff);
    assert.equal(split.moved, line('a', '2030-01-01T00:00:00Z'));
    const kept = newestByKey(split.kept);
    for (const [key, newest] of newestByKey(text)) {
      assert.equal(kept.get(key), newest, `key ${key}`);
    }
  });

  it('given a key, also moves each recent record a later one of its key supersedes, keeping every key\'s newest in order', () => {
    const old = line('a', '2030-01-01T00:00:00Z');
    const a1 = line('a', '2030-01-14T00:00:00Z');
    const b1 = line('b', '2030-01-14T01:00:00Z');
    const a2 = line('a', '2030-01-15T00:00:00Z');
    const keyless = `${JSON.stringify({ v: 1, at: '2030-01-15T01:00:00Z' })}\n`;
    const b2 = line('b', '2030-01-16T00:00:00Z');
    const text = old + a1 + b1 + 'torn {\n' + a2 + keyless + keyless + b2;
    const split = splitByAge(text, cutoff, SUPERSEDING);
    assert.equal(split.moved, old + a1 + b1);
    assert.equal(split.kept, 'torn {\n' + a2 + keyless + keyless + b2);
    assert.deepEqual([split.movedLines, split.supersededLines, split.keptLines], [3, 2, 5]);
  });

  it('given a key, keeps a superseded record, however old itself, until a record superseding it is dated before the limit', () => {
    const a1 = line('a', '2030-01-14T00:00:00Z');
    const a2 = line('a', '2030-01-19T09:59:59Z');
    const a3 = line('a', '2030-01-19T10:00:00Z');
    const a4 = line('a', '2030-01-20T09:00:00Z');
    const undated = `${JSON.stringify({ v: 1, key: 'b' })}\n`;
    const b1 = line('b', '2030-01-14T00:00:00Z');
    assert.equal(splitByAge(a1 + a3 + a4, cutoff, SUPERSEDING).moved, '', 'superseded only by recent records');
    assert.equal(splitByAge(b1 + undated, cutoff, SUPERSEDING).moved, '', 'superseded at a time no one can read');
    const split = splitByAge(a1 + a2 + a3 + a4, cutoff, SUPERSEDING);
    assert.deepEqual([split.moved, split.kept], [a1, a2 + a3 + a4]);
  });

  it('given a key, moves nothing more from a log whose recent records each hold their own key', () => {
    const text = line('a', '2030-01-01T00:00:00Z') + line('a', '2030-01-14T00:00:00Z') + line('b', '2030-01-14T00:00:00Z');
    assert.deepEqual(splitByAge(text, cutoff, SUPERSEDING), { ...splitByAge(text, cutoff), supersededLines: 0 });
  });

  it('moves nothing from an empty log or one whose first record is recent, and everything from an old one', () => {
    assert.deepEqual(splitByAge('', cutoff), { moved: '', movedLines: 0, supersededLines: 0, kept: '', keptLines: 0 });
    const recent = line('a', '2030-01-14T00:00:00Z') + line('b', '2030-01-01T00:00:00Z');
    assert.equal(splitByAge(recent, cutoff).moved, '');
    const old = line('a', '2030-01-01T00:00:00Z') + line('b', '2030-01-02T00:00:00Z');
    assert.deepEqual(splitByAge(old, cutoff), { moved: old, movedLines: 2, supersededLines: 0, kept: '', keptLines: 0 });
  });
});

describe('splitSupersededBefore (T4689)', () => {
  const cutoff = Date.parse('2030-01-13T10:00:00Z');

  /** The newest line of `key` dated at or before `atMs`, by file order: how readSinceOf picks a handover's mark. */
  function newestAsOf(text: string, key: string, atMs: number): string | undefined {
    return text
      .split(/(?<=\n)/)
      .filter((entry) => {
        const record = parseObject(entry.trim());
        const at = record === undefined ? undefined : stringField(record, 'at');
        return record !== undefined && KEY_OF(record) === key && at !== undefined && Date.parse(at) <= atMs;
      })
      .at(-1);
  }

  it("keeps each key's newest old record and all its recent ones, moving only old records a newer old one supersedes", () => {
    const a1 = line('a', '2030-01-01T00:00:00Z');
    const b1 = line('b', '2030-01-02T00:00:00Z');
    const a2 = line('a', '2030-01-03T00:00:00Z');
    const a3 = line('a', '2030-01-14T00:00:00Z');
    const a4 = line('a', '2030-01-15T00:00:00Z');
    const split = splitSupersededBefore(a1 + b1 + a2 + a3 + a4, cutoff, KEY_OF);
    assert.equal(split.moved, a1);
    assert.equal(split.kept, b1 + a2 + a3 + a4);
    assert.deepEqual([split.movedLines, split.supersededLines, split.keptLines], [1, 1, 4]);
  });

  it('keeps keyless, undated and damaged lines at any age', () => {
    const keyless = `${JSON.stringify({ v: 1, at: '2030-01-01T00:00:00Z' })}\n`;
    const undated = `${JSON.stringify({ v: 1, key: 'a' })}\n`;
    const text = keyless + keyless + undated + 'torn {\n' + undated + line('a', '2030-01-02T00:00:00Z');
    assert.deepEqual(splitSupersededBefore(text, cutoff, KEY_OF), { moved: '', movedLines: 0, supersededLines: 0, kept: text, keptLines: 6 });
  });

  it("leaves every key's newest record as of any time since the cutoff as it was", () => {
    const text =
      line('a', '2030-01-01T00:00:00Z') +
      line('b', '2030-01-04T00:00:00Z') +
      line('a', '2030-01-05T00:00:00Z') +
      line('b', '2030-01-06T00:00:00Z') +
      line('a', '2030-01-16T00:00:00Z') +
      line('b', '2030-01-18T00:00:00Z');
    const kept = splitSupersededBefore(text, cutoff, KEY_OF).kept;
    for (const at of ['2030-01-13T10:00:00Z', '2030-01-16T00:00:00Z', '2030-01-17T00:00:00Z', '2030-01-20T00:00:00Z']) {
      for (const key of ['a', 'b']) {
        assert.equal(newestAsOf(kept, key, Date.parse(at)), newestAsOf(text, key, Date.parse(at)), `${key} at ${at}`);
      }
    }
  });

  it('is due only once an old record has a newer old one of its key, and says what it moves', () => {
    const rule = supersededBefore(KEY_OF, 'key');
    assert.equal(rule.due(line('a', '2030-01-01T00:00:00Z') + line('b', '2030-01-02T00:00:00Z'), cutoff), false);
    assert.equal(rule.due(line('a', '2030-01-01T00:00:00Z') + line('a', '2030-01-02T00:00:00Z'), cutoff), true);
    assert.equal(rule.moves(14), 'its records older than 14 days that a newer one of their key supersedes');
    assert.equal(BY_AGE.moves(7), 'its records older than 7 days');
  });
});

describe('AgedLogFile', () => {
  it('appends under its lock and leaves the log alone while its oldest record is inside the keep days and slack', async () => {
    const files = new MemoryFiles();
    const mutex = new InlineMutex();
    const log = logOn(files, new FakeClock(NOW), mutex);
    await files.write(LIVE, line('a', '2030-01-12T11:00:00Z'));
    await log.append(line('b', NOW));
    assert.equal(await log.read(), line('a', '2030-01-12T11:00:00Z') + line('b', NOW));
    assert.equal(await files.read(ARCHIVE_FILE), undefined);
    assert.equal(mutex.runs, 1);
  });

  it('once its oldest record is past the keep days and slack, moves every record older than the keep days to the archive', async () => {
    const files = new MemoryFiles();
    const log = logOn(files, new FakeClock(NOW));
    const old = line('a', '2030-01-11T09:00:00Z') + line('b', '2030-01-13T09:00:00Z');
    const recent = line('c', '2030-01-13T11:00:00Z');
    await files.write(LIVE, old + recent);
    await log.append(line('d', NOW));
    assert.equal(await files.read(ARCHIVE_FILE), old);
    assert.equal(await log.read(), recent + line('d', NOW));
  });

  it('adds a later run of the same day to that day’s archive file', async () => {
    const files = new MemoryFiles();
    const clock = new FakeClock(NOW);
    const log = logOn(files, clock);
    await files.write(ARCHIVE_FILE, line('earlier', '2030-01-10T00:00:00Z'));
    await files.write(LIVE, line('a', '2030-01-11T09:00:00Z'));
    await log.append(line('b', NOW));
    assert.equal(await files.read(ARCHIVE_FILE), line('earlier', '2030-01-10T00:00:00Z') + line('a', '2030-01-11T09:00:00Z'));
  });

  it('keeps the append when the archive’s rewrite fails, the records then in both files, and the next write finishes it', async () => {
    const memory = new MemoryFiles();
    const faulty = new FaultyFiles(memory).fail('write', LIVE, systemError('EPERM'));
    const old = line('a', '2030-01-11T09:00:00Z');
    await memory.write(LIVE, old);
    await logOn(faulty, new FakeClock(NOW)).append(line('b', NOW));
    assert.equal(await memory.read(LIVE), old + line('b', NOW));
    assert.equal(await memory.read(ARCHIVE_FILE), old);
    await logOn(memory, new FakeClock(NOW)).append(line('c', NOW));
    assert.equal(await memory.read(LIVE), line('b', NOW) + line('c', NOW));
    assert.equal(await memory.read(ARCHIVE_FILE), old + old);
  });

  it('plans what an archive run would move without the lock and without writing', async () => {
    const files = new MemoryFiles();
    const mutex = new InlineMutex();
    const log = logOn(files, new FakeClock(NOW), mutex);
    const text = line('a', '2030-01-12T11:00:00Z') + line('b', NOW);
    await files.write(LIVE, text);
    const plan = await log.plan();
    assert.deepEqual(
      { name: plan.name, cutoff: plan.cutoff.toISOString(), moved: plan.split.movedLines, kept: plan.split.keptLines, archiveFile: plan.archiveFile },
      { name: 'inbox-shown', cutoff: '2030-01-13T10:00:00.000Z', moved: 1, kept: 1, archiveFile: ARCHIVE_FILE },
    );
    assert.equal(mutex.runs, 0);
    assert.equal(await files.read(LIVE), text);
    assert.equal(await files.read(ARCHIVE_FILE), undefined);
  });

  it('given a key, moves the superseded records with the old ones once a write finds the log due, never before', async () => {
    const files = new MemoryFiles();
    const log = logOn(files, new FakeClock(NOW), new InlineMutex(), byAge(KEY_OF));
    const recent = line('a', '2030-01-14T00:00:00Z') + line('a', '2030-01-15T00:00:00Z') + line('b', '2030-01-15T00:00:00Z');
    await files.write(LIVE, recent);
    await log.append(line('b', NOW));
    assert.equal(await log.read(), recent + line('b', NOW));
    assert.equal(await files.read(ARCHIVE_FILE), undefined);
    const old = line('c', '2030-01-11T09:00:00Z');
    await files.write(LIVE, old + recent);
    await log.append(line('b', NOW));
    assert.equal(await files.read(ARCHIVE_FILE), old + line('a', '2030-01-14T00:00:00Z'));
    assert.equal(await log.read(), line('a', '2030-01-15T00:00:00Z') + line('b', '2030-01-15T00:00:00Z') + line('b', NOW), 'b was superseded only now');
  });

  it('archives by hand under the lock whatever the slack, and writes nothing when nothing is old', async () => {
    const files = new MemoryFiles();
    const mutex = new InlineMutex();
    const log = logOn(files, new FakeClock(NOW), mutex);
    await files.write(LIVE, line('a', '2030-01-12T11:00:00Z') + line('b', NOW));
    const plan = await log.archive();
    assert.equal(plan.split.movedLines, 1);
    assert.equal(await files.read(ARCHIVE_FILE), line('a', '2030-01-12T11:00:00Z'));
    assert.equal(await log.read(), line('b', NOW));
    assert.equal((await log.archive()).split.moved, '');
    assert.equal(await files.read(ARCHIVE_FILE), line('a', '2030-01-12T11:00:00Z'));
    assert.equal(mutex.runs, 2);
  });
});
