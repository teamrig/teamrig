import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseObject, toJsonlLine } from '../core/jsonl.ts';
import { conversationAfter, headlessEventOf, NO_CONVERSATION, redactedFact, type Conversation, type HeadlessEvent, type HeadlessFact } from './records.ts';

const AT = '2030-01-20T10:00:00.000Z';
const USAGE = { input: 1, cacheWrite5m: 2, cacheWrite1h: 3, cacheWriteUnsplit: 0, cacheRead: 5, output: 6 };

/** One fact of every kind, and of every form a kind takes. */
const FACTS: readonly HeadlessFact[] = [
  { kind: 'message', from: 'owner', text: 'Fix the build', wake: false },
  { kind: 'message', from: 'lead', text: 'Read your inbox', wake: true },
  { kind: 'answer', text: 'Done.\nTwo files changed.' },
  { kind: 'needs-user', ask: 'a1', type: 'permission', text: 'Bash: npm test', options: [] },
  { kind: 'needs-user', ask: 'a2', type: 'question', text: 'Which one?', options: ['this', 'that'] },
  { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'allow' }, by: 'owner', where: 'pane' } },
  { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'deny', reason: 'too wide' }, by: 'owner', where: 'pane' } },
  { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'deny', reason: undefined }, by: 'owner', where: 'pane' } },
  { kind: 'answered', ask: 'a2', closing: { outcome: 'answered', answer: { kind: 'text', text: 'this' }, by: 'owner', where: 'pane' } },
  { kind: 'answered', ask: 'a3', closing: { outcome: 'answered', answer: { kind: 'retry' }, by: 'owner', where: 'pane' } },
  { kind: 'answered', ask: 'a3', closing: { outcome: 'answered', answer: { kind: 'stop' }, by: 'owner', where: 'pane' } },
  { kind: 'answered', ask: 'a4', closing: { outcome: 'gone' } },
  { kind: 'answered', ask: 'a5', closing: { outcome: 'lost' } },
  { kind: 'turn-end', result: 'completed', usage: USAGE, error: undefined, unsent: false },
  { kind: 'turn-end', result: 'interrupted', usage: undefined, error: undefined, unsent: false },
  { kind: 'turn-end', result: 'failed', usage: undefined, error: 'the input was closed', unsent: true },
  { kind: 'state', state: 'working', took: [1, 2] },
  { kind: 'state', state: 'idle', took: [] },
];

function event(seq: number, fact: HeadlessFact): HeadlessEvent {
  return { ...fact, session: 'dev', seq, at: AT };
}

/** What a reader gets back of `value` once it was one line of a log. */
function readBack(value: object): HeadlessEvent | undefined {
  const record = parseObject(toJsonlLine({ v: 1, ...value }));
  assert.ok(record);
  return headlessEventOf(record);
}

describe('headlessEventOf', () => {
  it('reads back every kind of event as it was written', () => {
    for (const [index, fact] of FACTS.entries()) {
      const written = event(index + 1, fact);
      assert.deepEqual(readBack(written), written);
    }
  });

  it('takes no event without its session, number or time, or of a kind it does not know', () => {
    const whole = event(1, { kind: 'answer', text: 'Done.' });
    for (const damage of [{ session: undefined }, { seq: undefined }, { seq: -1 }, { seq: '1' }, { at: undefined }, { kind: undefined }, { kind: 'thinking' }]) {
      assert.equal(readBack({ ...whole, ...damage }), undefined, JSON.stringify(damage));
    }
  });

  it('takes no event whose own fields are damaged', () => {
    const stamp = { session: 'dev', seq: 1, at: AT };
    const damaged = [
      { kind: 'message', from: 'owner', text: 'Go on' },
      { kind: 'message', text: 'Go on', wake: false },
      { kind: 'answer' },
      { kind: 'needs-user', ask: 'a1', type: 'wish', text: 'May I?', options: [] },
      { kind: 'needs-user', ask: 'a1', type: 'question', text: 'Which?', options: [1] },
      { kind: 'answered', ask: 'a1' },
      { kind: 'answered', ask: 'a1', closing: { outcome: 'forgotten' } },
      { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'always' }, by: 'owner', where: 'pane' } },
      { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'text' }, by: 'owner', where: 'pane' } },
      { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'allow' }, where: 'pane' } },
      { kind: 'turn-end', result: 'vanished', unsent: false },
      { kind: 'state', state: 'asleep', took: [] },
      { kind: 'state', state: 'working', took: ['1'] },
      { kind: 'state', state: 'working' },
    ];
    for (const fields of damaged) {
      assert.equal(readBack({ ...stamp, ...fields }), undefined, JSON.stringify(fields));
    }
  });

  it('reads a turn end whose usage lost a count as one that names no usage', () => {
    const end = event(1, { kind: 'turn-end', result: 'completed', usage: undefined, error: undefined, unsent: false });
    assert.deepEqual(readBack({ ...end, usage: { ...USAGE, cacheRead: undefined } }), end);
  });
});

describe('redactedFact', () => {
  const redact = (text: string): string => text.replaceAll('hunter2', '[hidden]');

  it('hides a secret in every text of every kind', () => {
    const said = 'it is hunter2';
    const facts: readonly HeadlessFact[] = [
      { kind: 'message', from: 'owner', text: said, wake: false },
      { kind: 'answer', text: said },
      { kind: 'needs-user', ask: 'a1', type: 'question', text: said, options: [said, 'no'] },
      { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'text', text: said }, by: 'owner', where: 'pane' } },
      { kind: 'answered', ask: 'a1', closing: { outcome: 'answered', answer: { kind: 'deny', reason: said }, by: 'owner', where: 'pane' } },
      { kind: 'turn-end', result: 'failed', usage: undefined, error: said, unsent: false },
    ];
    for (const fact of facts) {
      const stored = JSON.stringify(redactedFact(fact, redact));
      assert.ok(!stored.includes('hunter2'), stored);
      assert.ok(stored.includes('it is [hidden]'), stored);
    }
  });

  it('leaves every fact that holds no secret as it is', () => {
    for (const fact of FACTS) {
      assert.deepEqual(redactedFact(fact, redact), fact);
    }
  });
});

describe('conversationAfter', () => {
  const message = (seq: number, wake = false): HeadlessEvent => event(seq, { kind: 'message', from: 'lead', text: `message ${seq}`, wake });
  const working = (seq: number, took: readonly number[]): HeadlessEvent => event(seq, { kind: 'state', state: 'working', took });
  const ended = (seq: number, unsent: boolean): HeadlessEvent => event(seq, { kind: 'turn-end', result: unsent ? 'failed' : 'completed', usage: undefined, error: undefined, unsent });

  /** Where the events leave the session, its messages by their numbers. */
  function after(...events: readonly HeadlessEvent[]): { last: number; waiting: number[]; running: number[] | undefined } {
    const { last, waiting, running }: Conversation = events.reduce(conversationAfter, NO_CONVERSATION);
    return { last, waiting: waiting.map(({ seq }) => seq), running: running?.map(({ seq }) => seq) };
  }

  it('keeps a message waiting until a turn takes it, and only that one', () => {
    assert.deepEqual(after(message(1), message(2)), { last: 2, waiting: [1, 2], running: undefined });
    assert.deepEqual(after(message(1), message(2), working(3, [1])), { last: 3, waiting: [2], running: [1] });
  });

  it('lets go of a turn\'s messages once it ended, one that arrived meanwhile waiting on', () => {
    assert.deepEqual(after(message(1), working(2, [1]), message(3), ended(4, false)), { last: 4, waiting: [3], running: undefined });
  });

  it('gives back the messages of a turn that never reached the host, in the order they were sent', () => {
    const events = [message(1, true), message(2), message(3, true), working(4, [1, 3]), message(5)];
    assert.deepEqual(after(...events), { last: 5, waiting: [2, 5], running: [1, 3] });
    assert.deepEqual(after(...events, ended(6, true)), { last: 6, waiting: [1, 2, 3, 5], running: undefined });
  });

  it('starts no turn on a state that took no message, and leaves a running one running', () => {
    assert.deepEqual(after(working(1, [])), { last: 1, waiting: [], running: undefined });
    assert.deepEqual(after(message(1), working(2, [1]), event(3, { kind: 'state', state: 'waiting', took: [] }), working(4, [])), { last: 4, waiting: [], running: [1] });
  });
});
