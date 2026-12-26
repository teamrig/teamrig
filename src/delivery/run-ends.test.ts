import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { fieldPaths } from '../testing/field-paths.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { formatRunEnd, keepRunEnd, parseRunEnd, passed, readRunEnd, RUN_END_FORMAT, runEndPathOf, type RunEnd } from './run-ends.ts';

const DETACHED = resolve('/', 'deploys', 'detached');
const END: RunEnd = { v: RUN_END_FORMAT, id: '20300108-100000-4242', session: 'alpha', last: 'DONE exit 0', endedAt: '2030-01-08T10:20:00.000Z' };

describe('a run end record', () => {
  it('reads back what it wrote, in the ended folder of the detached folder', () => {
    assert.deepEqual(parseRunEnd(formatRunEnd(END)), END);
    assert.equal(runEndPathOf(DETACHED, END.id), join(DETACHED, 'ended', '20300108-100000-4242.end.json'));
  });

  it('writes the fields of format 1: a field added is a new format', () => {
    const written: unknown = JSON.parse(formatRunEnd(END));
    assert.deepEqual(fieldPaths(written), ['endedAt', 'id', 'last', 'session', 'v']);
  });

  it('reads back the end of a quiet run in format 2, and none from one not quiet or a format past it', () => {
    const quiet: unknown = { ...END, v: 2, quiet: true };
    assert.deepEqual(parseRunEnd(JSON.stringify(quiet)), quiet);
    for (const damaged of [{ ...END, v: 2, quiet: 'yes' }, { ...END, v: 3, quiet: true }]) {
      assert.equal(parseRunEnd(JSON.stringify(damaged)), undefined, JSON.stringify(damaged));
    }
  });

  it('reads none from a torn file, another format or a missing field', () => {
    assert.equal(parseRunEnd('{"v":1,'), undefined);
    assert.equal(parseRunEnd(JSON.stringify({ ...END, v: 2 })), undefined);
    assert.equal(parseRunEnd(JSON.stringify({ ...END, last: undefined })), undefined);
  });

  it('passes only on a DONE last line', () => {
    assert.equal(passed(END), true);
    for (const last of ['FAILED exit 1', 'REFUSED the cutoff', 'TIMED OUT killed, recorded as exit 124', 'NOT RUN: x ended FAILED exit 1']) {
      assert.equal(passed({ ...END, last }), false, last);
    }
  });
});

describe('keeping run end records', () => {
  it('writes one, reads it back, and has none for a run with no end', async () => {
    const files = new MemoryFiles();
    await keepRunEnd(files, DETACHED, END);
    assert.deepEqual(await readRunEnd(files, DETACHED, END.id), END);
    assert.equal(await readRunEnd(files, DETACHED, '20300108-100000-1'), undefined);
  });

  it('removes those older than a day as it writes, and leaves other files and newer records', async () => {
    const old: RunEnd = { ...END, id: '20300107-090000-1', endedAt: '2030-01-07T10:19:59.000Z' };
    const recent: RunEnd = { ...END, id: '20300107-110000-2', endedAt: '2030-01-07T10:20:00.000Z' };
    const other = join(DETACHED, 'ended', 'notes.txt');
    const files = new MemoryFiles({ [runEndPathOf(DETACHED, old.id)]: formatRunEnd(old), [runEndPathOf(DETACHED, recent.id)]: formatRunEnd(recent), [other]: 'x' });
    await keepRunEnd(files, DETACHED, END);
    assert.equal(await readRunEnd(files, DETACHED, old.id), undefined);
    assert.deepEqual(await readRunEnd(files, DETACHED, recent.id), recent);
    assert.equal(files.get(other), 'x');
  });
});
