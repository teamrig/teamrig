import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { NewerDataError, parseJsonl, toJsonlLine } from '../core/jsonl.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { EventLog, staysInEventLog, type EventNotice } from './event-log.ts';
import type { HeadlessFact } from './records.ts';

const PATHS = { folder: 'state/headless/events', archive: 'state/archive' };
const LIVE = join(PATHS.folder, 'dev.jsonl');
const DAY_MS = 24 * 60 * 60 * 1000;

const IDLE: HeadlessFact = { kind: 'state', state: 'idle', took: [] };
const COMPLETED: HeadlessFact = { kind: 'turn-end', result: 'completed', usage: undefined, error: undefined, unsent: false };
const UNSENT: HeadlessFact = { kind: 'turn-end', result: 'failed', usage: undefined, error: 'the input was closed', unsent: true };

function message(text: string): HeadlessFact {
  return { kind: 'message', from: 'owner', text, wake: false };
}

function working(...took: readonly number[]): HeadlessFact {
  return { kind: 'state', state: 'working', took };
}

/** The `dev` session's log over `files`, with what it announced; a second one over the same files is a restarted runner's. */
function logOn(files: Files, clock = new FakeClock('2030-01-01T10:00:00Z')): { log: EventLog; clock: FakeClock; notices: EventNotice[] } {
  const notices: EventNotice[] = [];
  const redact = (text: string): string => text.replaceAll('hunter2', '[hidden]');
  const log = new EventLog({ files, clock, mutex: new InlineMutex(), redact, announce: (notice) => notices.push(notice) }, PATHS, 'dev');
  return { log, clock, notices };
}

async function seqsIn(log: EventLog): Promise<number[]> {
  return (await log.after(0)).map(({ seq }) => seq);
}

describe('EventLog', () => {
  it('numbers events from 1 in the order they were asked for, each with its time, and reads them back', async () => {
    const { log } = logOn(new MemoryFiles());
    const recorded = await Promise.all([log.record(message('one')), log.record(message('two')), log.record(working(1))]);
    assert.deepEqual(recorded.map(({ seq }) => seq), [1, 2, 3]);
    assert.equal(recorded[0]?.at, '2030-01-01T10:00:00.000Z');
    assert.deepEqual(await log.after(0), recorded);
    assert.deepEqual(await log.after(2), recorded.slice(2));
  });

  it('goes on from the highest number after a restart, and tells what waits and what ran', async () => {
    const files = new MemoryFiles();
    const { log } = logOn(files);
    await log.record(message('one'));
    await log.record(message('two'));
    await log.record(working(1));
    const restarted = logOn(files).log;
    const { last, waiting, running } = await restarted.conversation();
    assert.deepEqual([last, waiting.map(({ seq }) => seq), running?.map(({ seq }) => seq)], [3, [2], [1]]);
    assert.equal((await restarted.record(COMPLETED)).seq, 4);
  });

  it('announces an event only once it is on disk, and never what it says', async () => {
    const files = new MemoryFiles();
    const onDisk: boolean[] = [];
    const notices: EventNotice[] = [];
    const announce = (notice: EventNotice): void => {
      notices.push(notice);
      onDisk.push(files.get(LIVE)?.includes(`"seq":${notice.seq}`) === true);
    };
    const log = new EventLog({ files, clock: new FakeClock(), mutex: new InlineMutex(), redact: (text) => text, announce }, PATHS, 'dev');
    await log.record(message('one'));
    await log.record(IDLE);
    assert.deepEqual(onDisk, [true, true]);
    assert.deepEqual(notices, [{ session: 'dev', seq: 1, kind: 'message' }, { session: 'dev', seq: 2, kind: 'state' }]);
  });

  it('stores no secret', async () => {
    const files = new MemoryFiles();
    await logOn(files).log.record(message('the word is hunter2'));
    assert.ok(files.get(LIVE)?.includes('the word is [hidden]'));
    assert.ok(!files.get(LIVE)?.includes('hunter2'));
  });

  it('announces nothing for an event the disk refused, and numbers the next one from the file', async () => {
    const files = new FaultyFiles(new MemoryFiles());
    const { log, notices } = logOn(files);
    await log.record(message('one'));
    files.fail('append', LIVE, systemError('ENOSPC'));
    await assert.rejects(log.record(message('two')), /ENOSPC/);
    files.mend('append', LIVE);
    assert.equal((await log.record(message('three'))).seq, 2);
    assert.deepEqual(notices.map(({ seq }) => seq), [1, 2]);
  });

  it('gives no number twice when an append that failed had reached the disk', async () => {
    const files = new MemoryFiles();
    const { log } = logOn(files);
    const first = await log.record(message('one'));
    const faulty = new FaultyFiles(files);
    const again = logOn(faulty).log;
    await again.conversation();
    faulty.fail('append', LIVE, systemError('EIO'));
    await assert.rejects(again.record(message('two')), /EIO/);
    await files.append(LIVE, toJsonlLine({ v: 1, ...first, seq: 2, text: 'two' }));
    faulty.mend('append', LIVE);
    assert.equal((await again.record(message('three'))).seq, 3);
  });

  it('reads past a torn line and starts the next event on a line of its own', async () => {
    const files = new MemoryFiles();
    await logOn(files).log.record(message('one'));
    await files.append(LIVE, '{"v":1,"kind":"mess');
    const { log } = logOn(files);
    assert.equal((await log.record(IDLE)).seq, 2);
    assert.deepEqual(await seqsIn(log), [1, 2]);
  });

  it('refuses to write beside events of a newer format', async () => {
    const files = new MemoryFiles({ [LIVE]: toJsonlLine({ v: 2, kind: 'message' }) });
    await assert.rejects(logOn(files).log.record(IDLE), NewerDataError);
    assert.equal(files.get(LIVE), toJsonlLine({ v: 2, kind: 'message' }));
  });

  it('archives events over two weeks old, but no waiting message', async () => {
    const files = new MemoryFiles();
    const { log, clock } = logOn(files);
    await log.record(message('taken'));
    await log.record(message('waits'));
    await log.record(working(1));
    await log.record(COMPLETED);
    clock.advance(20 * DAY_MS);
    await log.record(IDLE);
    assert.deepEqual(await seqsIn(log), [2, 5]);
    const archived = files.paths().filter((path) => path.includes('headless-events-dev-'));
    assert.equal(archived.length, 1);
    assert.deepEqual((await logOn(files).log.conversation()).waiting.map(({ seq }) => seq), [2]);
  });

  it('keeps an old running turn whole, so a restart does not take its message for one still waiting', async () => {
    const files = new MemoryFiles();
    const { log, clock } = logOn(files);
    await log.record(IDLE);
    await log.record(message('runs long'));
    await log.record(working(2));
    clock.advance(20 * DAY_MS);
    await log.record({ kind: 'needs-user', ask: 'a1', type: 'permission', text: 'Bash: npm test', options: [] });
    assert.deepEqual(await seqsIn(log), [2, 3, 4]);
    const { waiting, running } = await logOn(files).log.conversation();
    assert.deepEqual([waiting, running?.map(({ seq }) => seq)], [[], [2]]);
    await log.record(UNSENT);
    assert.deepEqual((await logOn(files).log.conversation()).waiting.map(({ seq }) => seq), [2]);
  });

});

describe('staysInEventLog', () => {
  it('keeps the last event of a session with nothing waiting, so its numbers never start over', async () => {
    const files = new MemoryFiles();
    const { log } = logOn(files);
    await log.record(message('one'));
    await log.record(working(1));
    await log.record(COMPLETED);
    const records = parseJsonl(files.get(LIVE) ?? '').records.map(({ record }) => record);
    assert.deepEqual(records.filter(staysInEventLog(records)).map((record) => record['seq']), [3]);
  });
});
