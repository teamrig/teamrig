import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { TurnLogEntry } from './entry.ts';
import { hourOf, TurnLog } from './store.ts';

const DIR = join('/', 'kit', 'teams', 'app', 'state', 'turn-log');
const CLAUDE = '0123abcd-0000-4000-8000-00000000000a';

function entry(at: string, text: string): TurnLogEntry {
  return { at, kind: 'prompt', text, claude: CLAUDE };
}

/** The log's files, below its folder. */
function namesOf(files: MemoryFiles): string[] {
  return files.paths().map((path) => path.slice(path.indexOf('/turn-log/') + '/turn-log/'.length));
}

describe('TurnLog', () => {
  it("names an entry's file by its UTC hour", () => {
    assert.equal(hourOf('2030-01-08T09:59:59.999Z'), '2030-01-08T09');
    assert.equal(hourOf('2030-01-08T12:30:00+02:00'), '2030-01-08T10');
  });

  it("appends each entry to its hour's file and reads the session's last one back", async () => {
    const files = new MemoryFiles();
    const log = new TurnLog(files, DIR);
    assert.equal(await log.last('alpha'), undefined);
    await log.append('alpha', entry('2030-01-08T09:59:00.000Z', 'first'));
    await log.append('alpha', entry('2030-01-08T10:01:00.000Z', 'second'));
    await log.append('bravo', entry('2030-01-08T10:02:00.000Z', 'other'));
    assert.deepEqual(namesOf(files), ['alpha/2030-01-08T09.jsonl', 'alpha/2030-01-08T10.jsonl', 'bravo/2030-01-08T10.jsonl']);
    assert.equal((await log.last('alpha'))?.text, 'second');
  });

  it('skips a torn last line, as one a crash cut short', async () => {
    const files = new MemoryFiles();
    const log = new TurnLog(files, DIR);
    await log.append('alpha', entry('2030-01-08T10:01:00.000Z', 'whole'));
    await files.append(join(DIR, 'alpha', '2030-01-08T10.jsonl'), '{"v":1,"at":"2030-01-08T10:02');
    assert.equal((await log.last('alpha'))?.text, 'whole');
  });

  it('lists the sessions with a folder, and no stray file', async () => {
    const files = new MemoryFiles({ [join(DIR, 'README.md')]: 'not a session' });
    const log = new TurnLog(files, DIR);
    await log.append('bravo', entry('2030-01-08T10:01:00.000Z', 'one'));
    await log.append('alpha', entry('2030-01-08T10:02:00.000Z', 'two'));
    assert.deepEqual([...(await log.sessions())].sort(), ['alpha', 'bravo']);
    assert.deepEqual(await new TurnLog(new MemoryFiles(), DIR).sessions(), []);
  });

  it("lists a session's hour files that end after the start, oldest first", async () => {
    const log = new TurnLog(new MemoryFiles(), DIR);
    for (const at of ['2030-01-08T10:10:00.000Z', '2030-01-08T08:10:00.000Z', '2030-01-08T09:10:00.000Z']) {
      await log.append('alpha', entry(at, at));
    }
    // The 08 hour ends at the start itself, so it holds nothing of the window.
    assert.deepEqual(await log.hourFiles('alpha', Date.parse('2030-01-08T09:00:00.000Z')), [
      { hour: '2030-01-08T09', path: join(DIR, 'alpha', '2030-01-08T09.jsonl') },
      { hour: '2030-01-08T10', path: join(DIR, 'alpha', '2030-01-08T10.jsonl') },
    ]);
    assert.deepEqual(await log.hourFiles('bravo', 0), []);
  });

  it("reads an hour file's entries from the start on with their line numbers, past every line it cannot read", async () => {
    const files = new MemoryFiles();
    const log = new TurnLog(files, DIR);
    const path = join(DIR, 'alpha', '2030-01-08T10.jsonl');
    await log.append('alpha', entry('2030-01-08T10:01:00.000Z', 'before the start'));
    await files.append(path, 'not json\n');
    await log.append('alpha', entry('2030-01-08T10:30:00.000Z', 'at the start'));
    await files.append(path, `${JSON.stringify({ v: 1, ...entry('no time', 'undated') })}\n`);
    await log.append('alpha', entry('2030-01-08T10:31:00.000Z', 'after it'));
    await files.append(path, '{"v":1,"at":"2030-01-08T10:32');
    const read = await log.entries({ hour: '2030-01-08T10', path }, Date.parse('2030-01-08T10:30:00.000Z'));
    assert.deepEqual(read, [
      { line: 3, entry: entry('2030-01-08T10:30:00.000Z', 'at the start') },
      { line: 5, entry: entry('2030-01-08T10:31:00.000Z', 'after it') },
    ]);
  });

  it('reads no entries of an hour file pruned since it was listed', async () => {
    const log = new TurnLog(new MemoryFiles(), DIR);
    assert.deepEqual(await log.entries({ hour: '2030-01-08T10', path: join(DIR, 'alpha', '2030-01-08T10.jsonl') }, 0), []);
  });

  it("removes every session's hours that ended before the kept hours, and leaves stray files alone", async () => {
    const files = new MemoryFiles({ [join(DIR, 'README.md')]: 'not a session' });
    const log = new TurnLog(files, DIR);
    for (const at of ['2030-01-08T08:10:00.000Z', '2030-01-08T09:10:00.000Z', '2030-01-08T10:10:00.000Z']) {
      await log.append('alpha', entry(at, at));
    }
    await log.append('bravo', entry('2030-01-07T23:00:00.000Z', 'yesterday'));
    // Kept from 09:30: the 09 hour still holds kept entries, so only 08 and yesterday's 23 go.
    assert.equal(await log.prune(Date.parse('2030-01-08T10:30:00.000Z'), 1), 2);
    assert.deepEqual(namesOf(files), ['README.md', 'alpha/2030-01-08T09.jsonl', 'alpha/2030-01-08T10.jsonl']);
  });
});
