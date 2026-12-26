import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Files } from '../core/files.ts';
import { NewerDataError, toJsonlLine } from '../core/jsonl.ts';
import type { HostAsk } from '../ports/host/driver.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { AskLog, askHash } from './ask-log.ts';
import type { AskClosing } from './records.ts';

const LIVE = 'state/headless/asks.jsonl';
const DAY_MS = 24 * 60 * 60 * 1000;
const ALLOWED: AskClosing = { outcome: 'answered', answer: { kind: 'allow' }, by: 'owner', where: 'pane' };
const DENIED: AskClosing = { outcome: 'answered', answer: { kind: 'deny', reason: 'it prints hunter2' }, by: 'owner', where: 'pane' };

function permission(id: string, text = 'Bash: npm test'): HostAsk {
  return { id, kind: 'permission', text, options: [] };
}

/** The ask log over `files`; a second one over the same files is a restarted runner's. */
function logOn(files: Files, clock = new FakeClock('2030-01-01T10:00:00Z')): AskLog {
  return new AskLog({ files, clock, mutex: new InlineMutex(), redact: (text) => text.replaceAll('hunter2', '[hidden]') }, { live: LIVE, archive: 'state/archive' });
}

async function openIds(log: AskLog): Promise<string[]> {
  return (await log.openAsks()).map(({ session, ask }) => `${session}/${ask}`);
}

describe('AskLog', () => {
  it('keeps an ask open until it is closed, read back the same by a restarted runner', async () => {
    const files = new MemoryFiles();
    const log = logOn(files);
    const question: HostAsk = { id: 'q1', kind: 'question', text: 'Which one?', options: ['this', 'that'] };
    const open = await log.open('dev', question);
    assert.deepEqual(open, { session: 'dev', ask: 'q1', at: '2030-01-01T10:00:00.000Z', type: 'question', text: 'Which one?', options: ['this', 'that'], sha256: askHash('Which one?') });
    assert.deepEqual(await logOn(files).openAsks(), [open]);
    assert.equal(await log.close('dev', 'q1', { outcome: 'gone' }), true);
    assert.deepEqual(await logOn(files).openAsks(), []);
  });

  it('tells two sessions\' asks of the same id apart', async () => {
    const log = logOn(new MemoryFiles());
    await log.open('dev', permission('a1'));
    await log.open('docs', permission('a1'));
    await log.close('dev', 'a1', ALLOWED);
    assert.deepEqual(await openIds(log), ['docs/a1']);
  });

  it('closes an ask once, however many closings come at the same time', async () => {
    const files = new MemoryFiles();
    const log = logOn(files);
    await log.open('dev', permission('a1'));
    assert.deepEqual(await Promise.all([log.close('dev', 'a1', ALLOWED), log.close('dev', 'a1', DENIED)]), [true, false]);
    assert.equal(files.get(LIVE)?.trim().split('\n').length, 2);
    assert.equal(await log.close('dev', 'never asked', ALLOWED), false);
  });

  it('opens an id anew once its ask before it closed', async () => {
    const log = logOn(new MemoryFiles());
    await log.open('dev', permission('a1', 'first'));
    await log.close('dev', 'a1', { outcome: 'lost' });
    await log.open('dev', permission('a1', 'second'));
    assert.deepEqual((await log.openAsks()).map(({ text }) => text), ['second']);
  });

  it('hides a secret in what it stores, and keeps the hash of the exact text', async () => {
    const files = new MemoryFiles();
    const log = logOn(files);
    const text = 'Bash: login hunter2';
    const open = await log.open('dev', { id: 'a1', kind: 'question', text, options: ['use hunter2'] });
    assert.deepEqual([open.text, open.options, open.sha256], ['Bash: login [hidden]', ['use [hidden]'], askHash(text)]);
    await log.close('dev', 'a1', DENIED);
    assert.ok(files.get(LIVE)?.includes('it prints [hidden]'));
    assert.ok(!files.get(LIVE)?.includes('hunter2'));
  });

  it('keeps an open ask past the 14 days, and archives a closed one', async () => {
    const files = new MemoryFiles();
    const clock = new FakeClock('2030-01-01T10:00:00Z');
    const log = logOn(files, clock);
    await log.open('dev', permission('closed'));
    await log.open('dev', permission('open'));
    await log.close('dev', 'closed', ALLOWED);
    clock.advance(20 * DAY_MS);
    await log.open('docs', permission('new'));
    assert.deepEqual(await openIds(log), ['dev/open', 'docs/new']);
    assert.ok(!files.get(LIVE)?.includes('"closed"'));
    const archived = files.paths().filter((path) => path.includes('headless-asks-'));
    assert.equal(archived.length, 1);
    assert.equal(files.get(archived[0] ?? '')?.trim().split('\n').length, 2);
    clock.advance(20 * DAY_MS);
    assert.equal(await log.close('dev', 'open', ALLOWED), true);
    assert.deepEqual(await openIds(log), ['docs/new']);
  });

  it('leaves an ask open when its closing was not stored, and takes the next one', async () => {
    const files = new FaultyFiles(new MemoryFiles());
    const log = logOn(files);
    await log.open('dev', permission('a1'));
    files.fail('append', LIVE, systemError('ENOSPC'));
    await assert.rejects(log.close('dev', 'a1', ALLOWED), /ENOSPC/);
    files.mend('append', LIVE);
    assert.deepEqual(await openIds(log), ['dev/a1']);
    assert.equal(await log.close('dev', 'a1', ALLOWED), true);
  });

  it('reads past a damaged line, and refuses to write beside asks of a newer format', async () => {
    const files = new MemoryFiles();
    await logOn(files).open('dev', permission('a1'));
    await files.append(LIVE, 'torn {\n{"v":1,"kind":"open","session":"dev","ask":"a2"}\n');
    assert.deepEqual(await openIds(logOn(files)), ['dev/a1']);
    await files.append(LIVE, toJsonlLine({ v: 2, kind: 'open' }));
    await assert.rejects(logOn(files).open('dev', permission('a3')), NewerDataError);
  });
});
