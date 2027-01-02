import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PlainLogFile } from '../core/log-file.ts';
import type { SessionRecord } from '../sessions/record.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { firstHint, JsonlHintLog } from './hint-log.ts';
import { movedStartOf, NO_START_MARKS, StartMarks } from './start-marks.ts';

const LOG = 'state/bind-hints.jsonl';
const TAB = '0a1b2c3d-1111-2222-3333-444455556666';
const OTHER_TAB = '9f8e7d6c-1111-2222-3333-444455556666';

/** 10:00 on the specs' day, `seconds` later. */
function at(seconds: number): Date {
  return new Date(Date.parse('2030-01-08T10:00:00Z') + seconds * 1000);
}

describe('StartMarks (T8093)', () => {
  it('reads a start begun and not given as open, and as given once it was', async () => {
    const marks = new StartMarks(new PlainLogFile(new MemoryFiles(), LOG));
    assert.deepEqual(await marks.of(TAB), NO_START_MARKS);
    await marks.begin(TAB, 'cleared', at(0));
    assert.deepEqual(await marks.of(TAB), { marked: true, givenAt: undefined, open: { kind: 'cleared', since: at(0).getTime() } });
    assert.deepEqual(await marks.of(OTHER_TAB), NO_START_MARKS, "another conversation's marks are not its own");
    await marks.give(TAB, at(5));
    assert.deepEqual(await marks.of(TAB), { marked: true, givenAt: at(5).getTime(), open: undefined });
    await marks.begin(TAB, 'compacted', at(60));
    assert.deepEqual(await marks.of(TAB), { marked: true, givenAt: at(5).getTime(), open: { kind: 'compacted', since: at(60).getTime() } });
  });

  it('keeps the first of two starts cut in a row, as nothing was given since it', async () => {
    const marks = new StartMarks(new PlainLogFile(new MemoryFiles(), LOG));
    await marks.begin(TAB, 'cleared', at(0));
    await marks.begin(TAB, 'compacted', at(90));
    assert.deepEqual((await marks.of(TAB)).open, { kind: 'cleared', since: at(0).getTime() });
  });

  it('reads a start of no kind, and of a kind it does not know, as open with none', async () => {
    const files = new MemoryFiles({ [LOG]: `{"v":1,"claudeSession":"${OTHER_TAB}","reason":"start-begun teleported","at":"${at(0).toISOString()}"}\n` });
    const marks = new StartMarks(new PlainLogFile(files, LOG));
    await marks.begin(TAB, undefined, at(0));
    const open = { kind: undefined, since: at(0).getTime() };
    assert.deepEqual((await marks.of(TAB)).open, open);
    assert.deepEqual((await marks.of(OTHER_TAB)).open, open);
  });

  it('shares its log with the hints: neither reads the other as its own', async () => {
    const files = new MemoryFiles();
    const hints = new JsonlHintLog(new PlainLogFile(files, LOG));
    const marks = new StartMarks(new PlainLogFile(files, LOG));
    assert.equal(await firstHint(hints, TAB, 'untitled', at(0)), true);
    assert.deepEqual(await marks.of(TAB), NO_START_MARKS);
    await marks.begin(TAB, 'new', at(1));
    assert.equal(await firstHint(hints, TAB, 'untitled', at(2)), false);
  });
});

describe('movedStartOf (T8093)', () => {
  const record = (hostSession: string, claudePid: number): SessionRecord => ({ hostSession, claudePid, at: at(0).toISOString() });

  it('tells a wiped context from a session opened anew by the process the record names', () => {
    assert.equal(movedStartOf(record(OTHER_TAB, 6900), record(TAB, 6900), TAB), 'cleared');
    assert.equal(movedStartOf(record(OTHER_TAB, 6900), record(TAB, 7000), TAB), 'new');
  });

  it('finds none without a record before, for a record already here, or one left on the live tab', () => {
    assert.equal(movedStartOf(undefined, record(TAB, 6900), TAB), undefined);
    assert.equal(movedStartOf(record(TAB, 6900), record(TAB, 7000), TAB), undefined);
    assert.equal(movedStartOf(record(OTHER_TAB, 6900), record(OTHER_TAB, 6900), TAB), undefined);
    assert.equal(movedStartOf(record(OTHER_TAB, 6900), undefined, TAB), undefined);
  });
});
