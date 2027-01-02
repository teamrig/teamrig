import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LockBusyError, type Mutex } from '../core/lock.ts';
import { BusyMutex } from '../testing/busy-mutex.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { ANSWER_RECORD_VERSION, AnswerRecordError, AnswerRecords, answersText, parseAnswers, RESEND_AFTER_MS, type AnswerKey, type AnswerRecord } from './answer-record.ts';

const PATH = 'team/state/advisory-answers.json';
const KEY: AnswerKey = { repo: 'acme/app', id: 'GHSA-aaaa-bbbb-cccc', code: 'a'.repeat(32) };
const OTHER: AnswerKey = { ...KEY, code: 'b'.repeat(32) };

function recordsOf(files: MemoryFiles, clock: FakeClock, mutex: Mutex = new InlineMutex()): AnswerRecords {
  return new AnswerRecords({ files, mutex, clock, path: PATH });
}

function written(files: MemoryFiles): readonly AnswerRecord[] {
  return parseAnswers(files.get(PATH), PATH);
}

describe('AnswerRecords', () => {
  it('records a first answer as sending, before anything is posted', async () => {
    const files = new MemoryFiles();
    assert.deepEqual(await recordsOf(files, new FakeClock(1000)).start(KEY, false), { kind: 'started' });
    assert.deepEqual(written(files), [{ ...KEY, state: 'sending', at: 1000, resent: false }]);
  });

  it("writes the key's own fields alone, so a text beside them never reaches the file", async () => {
    const files = new MemoryFiles();
    const records = recordsOf(files, new FakeClock(1000));
    const wider = { ...KEY, text: 'the private answer' };
    await records.start(wider, false);
    assert.doesNotMatch(files.get(PATH) ?? '', /private answer/);
    await records.posted(wider, 7);
    assert.doesNotMatch(files.get(PATH) ?? '', /private answer/);
  });

  it('never starts a posted answer again, resend or not', async () => {
    const files = new MemoryFiles();
    const clock = new FakeClock(1000);
    const records = recordsOf(files, clock);
    await records.start(KEY, false);
    await records.posted(KEY, 7);
    clock.advance(RESEND_AFTER_MS);
    assert.deepEqual(await records.start(KEY, false), { kind: 'posted', commentId: 7 });
    assert.deepEqual(await records.start(KEY, true), { kind: 'posted', commentId: 7 });
    assert.deepEqual(written(files), [{ ...KEY, state: 'posted', at: 1000, commentId: 7 }]);
  });

  it('starts an answer with no known end only as a resend, once it is old enough', async () => {
    const files = new MemoryFiles();
    const clock = new FakeClock(1000);
    const records = recordsOf(files, clock);
    await records.start(KEY, false);
    clock.advance(RESEND_AFTER_MS - 1);
    assert.deepEqual(await records.start(KEY, false), { kind: 'unfinished', at: 1000 });
    assert.deepEqual(await records.start(KEY, true), { kind: 'too-soon', at: 1000 });
    clock.advance(1);
    assert.deepEqual(await records.start(KEY, false), { kind: 'unfinished', at: 1000 });
    assert.deepEqual(await records.start(KEY, true), { kind: 'started' });
    assert.deepEqual(written(files), [{ ...KEY, state: 'sending', at: 1000 + RESEND_AFTER_MS, resent: true }]);
  });

  it('lets only one of two resends at once go', async () => {
    const clock = new FakeClock(1000);
    const records = recordsOf(new MemoryFiles(), clock);
    await records.start(KEY, false);
    clock.advance(RESEND_AFTER_MS);
    assert.deepEqual(await records.start(KEY, true), { kind: 'started' });
    assert.deepEqual(await records.start(KEY, true), { kind: 'too-soon', at: 1000 + RESEND_AFTER_MS });
  });

  it('holds a resend while the clock stands before the send', async () => {
    const files = new MemoryFiles();
    await recordsOf(files, new FakeClock(5_000_000)).start(KEY, false);
    assert.deepEqual(await recordsOf(files, new FakeClock(1000)).start(KEY, true), { kind: 'too-soon', at: 5_000_000 });
  });

  it('resends nothing that was never sent, and writes nothing', async () => {
    const files = new MemoryFiles();
    const records = recordsOf(files, new FakeClock(1000));
    assert.deepEqual(await records.start(KEY, true), { kind: 'nothing-to-resend' });
    assert.equal(files.get(PATH), undefined);
    await records.start(OTHER, false);
    assert.deepEqual(await records.start(KEY, true), { kind: 'nothing-to-resend' });
  });

  it('takes a refused first send off the record, so the answer may start again', async () => {
    const files = new MemoryFiles();
    const records = recordsOf(files, new FakeClock(1000));
    await records.start(OTHER, false);
    await records.start(KEY, false);
    await records.refused(KEY);
    assert.deepEqual(written(files).map((answer) => answer.code), [OTHER.code]);
    assert.deepEqual(await records.start(KEY, false), { kind: 'started' });
  });

  it('keeps a refused resend unfinished, since the first send may have reached the thread', async () => {
    const files = new MemoryFiles();
    const clock = new FakeClock(1000);
    const records = recordsOf(files, clock);
    await records.start(KEY, false);
    clock.advance(RESEND_AFTER_MS);
    await records.start(KEY, true);
    await records.refused(KEY);
    assert.deepEqual(await records.start(KEY, false), { kind: 'unfinished', at: 1000 + RESEND_AFTER_MS });
  });

  it('never takes a posted answer off the record', async () => {
    const files = new MemoryFiles();
    const records = recordsOf(files, new FakeClock(1000));
    await records.posted(KEY, 7);
    await records.refused(KEY);
    assert.deepEqual(written(files), [{ ...KEY, state: 'posted', at: 1000, commentId: 7 }]);
  });

  it("gives one advisory's answers, the repository and the id matched case aside", async () => {
    const records = recordsOf(new MemoryFiles(), new FakeClock(1000));
    await records.start(KEY, false);
    await records.posted(OTHER, 7);
    await records.start({ ...KEY, id: 'GHSA-dddd-eeee-ffff', code: 'c'.repeat(32) }, false);
    await records.start({ ...KEY, repo: 'acme/site', code: 'd'.repeat(32) }, false);
    assert.deepEqual((await records.of('Acme/App', 'ghsa-AAAA-bbbb-cccc')).map((answer) => answer.code), [KEY.code, OTHER.code]);
  });

  it('holds the mutex for every read and write', async () => {
    const mutex = new InlineMutex();
    const records = recordsOf(new MemoryFiles(), new FakeClock(1000), mutex);
    await records.start(KEY, false);
    await records.posted(KEY, 7);
    await records.refused(KEY);
    await records.of(KEY.repo, KEY.id);
    assert.equal(mutex.runs, 4);
  });

  it('starts nothing while another process holds the record', async () => {
    const files = new MemoryFiles();
    await assert.rejects(recordsOf(files, new FakeClock(1000), new BusyMutex()).start(KEY, false), LockBusyError);
    assert.equal(files.get(PATH), undefined);
  });

  const sending = { ...KEY, state: 'sending', at: 1, resent: false };
  const posted = { ...KEY, state: 'posted', at: 1, commentId: 7 };
  const holding = (answer: unknown): string => JSON.stringify({ v: ANSWER_RECORD_VERSION, answers: [answer] });
  for (const [name, text] of [
    ['text that is not JSON', '{'],
    ['another version', JSON.stringify({ v: ANSWER_RECORD_VERSION + 1, answers: [] })],
    ['no answer list', JSON.stringify({ v: ANSWER_RECORD_VERSION })],
    ['an entry that is no object', holding('sending')],
    ['an entry with an empty repository', holding({ ...sending, repo: '' })],
    ['an entry with no advisory', holding({ ...sending, id: undefined })],
    ['an entry with a short code', holding({ ...sending, code: 'abc' })],
    ['an entry with no time', holding({ ...sending, at: undefined })],
    ['an entry of an unknown state', holding({ ...sending, state: 'sent' })],
    ['a sending entry that does not say whether it was resent', holding({ ...sending, resent: undefined })],
    ['a posted entry with no comment id', holding({ ...posted, commentId: undefined })],
  ] as const) {
    it(`refuses a record file holding ${name}, and leaves the file as it was`, async () => {
      const files = new MemoryFiles({ [PATH]: text });
      const records = recordsOf(files, new FakeClock(1000));
      await assert.rejects(records.start(KEY, false), AnswerRecordError);
      await assert.rejects(records.of(KEY.repo, KEY.id), AnswerRecordError);
      assert.equal(files.get(PATH), text);
    });
  }
});

describe('answersText', () => {
  it('reads back as the answers it was written from, sending or posted', () => {
    const answers: readonly AnswerRecord[] = [
      { ...KEY, state: 'sending', at: 42, resent: true },
      { ...OTHER, state: 'posted', at: 43, commentId: 7 },
    ];
    assert.deepEqual(parseAnswers(answersText(answers), PATH), answers);
  });
});
