import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DriverDelivery } from '../ports/host/driver.ts';
import type { AskReply, MessageOutcome } from './held-session.ts';
import { orderAnswerOf, orderOf, runOrder, wireJson, type HeadlessOrder, type OrderAnswer, type OrderedRunner } from './orders.ts';
import type { MessageFact } from './records.ts';
import type { StartOutcome } from './runner.ts';
import type { OwnedSession } from './session-list.ts';

const SESSION: OwnedSession = {
  id: 'dev',
  host: 'claude-code',
  start: {
    folder: 'C:/work/shop',
    name: 'dev',
    model: undefined,
    effort: 'high',
    settingsFile: undefined,
    sandbox: 'read-only',
    approval: undefined,
    network: false,
    pinsInConfig: false,
    writeFolders: ['C:/work/shop/out'],
  },
  conversation: undefined,
};
const MESSAGE: MessageFact = { kind: 'message', from: 'owner', text: 'go on', wake: true };
const REPLY: AskReply = { ask: 'a1', answer: { kind: 'deny', reason: 'not now' }, by: 'owner', where: 'app' };

const ORDERS: readonly HeadlessOrder[] = [
  { order: 'start', session: SESSION },
  { order: 'stop', id: 'dev' },
  { order: 'message', id: 'dev', message: MESSAGE },
  { order: 'answer', id: 'dev', reply: REPLY },
  { order: 'interrupt', id: 'dev' },
  { order: 'sessions' },
];

/** What crosses the wire for `value`. */
function sent(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

/** A runner that owns `dev` alone and keeps the calls it got. */
class RecordingRunner implements OrderedRunner {
  readonly calls: unknown[][] = [];
  readonly sessions: readonly string[] = ['dev'];

  start(session: OwnedSession): Promise<StartOutcome> {
    this.calls.push(['start', session]);
    return Promise.resolve({ kind: 'started' });
  }

  stop(id: string): Promise<boolean> {
    this.calls.push(['stop', id]);
    return Promise.resolve(this.sessions.includes(id));
  }

  message(id: string, message: MessageFact): Promise<MessageOutcome> {
    this.calls.push(['message', id, message]);
    return Promise.resolve({ kind: 'taken', seq: 7 });
  }

  answer(id: string, reply: AskReply): Promise<DriverDelivery> {
    this.calls.push(['answer', id, reply]);
    return Promise.resolve({ kind: 'delivered' });
  }

  interrupt(id: string): Promise<DriverDelivery> {
    this.calls.push(['interrupt', id]);
    return Promise.resolve({ kind: 'unknown', reason: 'the program is gone' });
  }
}

describe('orderOf', () => {
  it('reads every order back as it was sent', () => {
    assert.deepEqual(ORDERS.map((order) => orderOf(sent(order))), ORDERS);
  });

  const unreadable: ReadonlyArray<readonly [string, unknown]> = [
    ['no object', ['stop', 'dev']],
    ['an order it does not know', { order: 'restart', id: 'dev' }],
    ['a stop that names no session', { order: 'stop' }],
    ['a start whose sandbox is none it knows', { order: 'start', session: { ...SESSION, start: { ...SESSION.start, sandbox: 'loose' } } }],
    ['a message with no sender', { order: 'message', id: 'dev', message: { ...MESSAGE, from: undefined } }],
    ['a message of another kind', { order: 'message', id: 'dev', message: { ...MESSAGE, kind: 'answer' } }],
    ['a reply with an answer it does not know', { order: 'answer', id: 'dev', reply: { ...REPLY, answer: { kind: 'maybe' } } }],
    ['a reply that names nobody', { order: 'answer', id: 'dev', reply: { ...REPLY, by: undefined } }],
  ];
  for (const [what, value] of unreadable) {
    it(`refuses ${what}`, () => {
      assert.equal(orderOf(sent(value)), undefined);
    });
  }
});

describe('wireJson', () => {
  it('reads JSON, and nothing from torn text or bytes that are no UTF-8', () => {
    assert.deepEqual(wireJson(Buffer.from('{"order":"sessions"}', 'utf8')), { order: 'sessions' });
    assert.equal(wireJson(Buffer.from('{"order":', 'utf8')), undefined);
    assert.equal(wireJson(Uint8Array.of(0x22, 0xff, 0x22)), undefined);
  });
});

describe('runOrder', () => {
  it('hands each order to the runner and tells its outcome', async () => {
    const runner = new RecordingRunner();
    const answers: OrderAnswer[] = [];
    for (const order of ORDERS) {
      answers.push(await runOrder(runner, order));
    }
    assert.deepEqual(runner.calls, [
      ['start', SESSION],
      ['stop', 'dev'],
      ['message', 'dev', MESSAGE],
      ['answer', 'dev', REPLY],
      ['interrupt', 'dev'],
    ]);
    assert.deepEqual(answers, [
      { kind: 'started' },
      { kind: 'stopped' },
      { kind: 'taken', seq: 7 },
      { kind: 'delivered' },
      { kind: 'unknown', reason: 'the program is gone' },
      { kind: 'sessions', sessions: ['dev'] },
    ]);
  });

  it('refuses to stop a session the runner does not own', async () => {
    const answer = await runOrder(new RecordingRunner(), { order: 'stop', id: 'ops' });
    assert.deepEqual(answer, { kind: 'refused', reason: 'no session ops runs with no tab' });
  });
});

describe('orderAnswerOf', () => {
  it('reads every answer back as it was sent', () => {
    const answers: readonly OrderAnswer[] = [
      { kind: 'started' },
      { kind: 'stopped' },
      { kind: 'delivered' },
      { kind: 'taken', seq: 7 },
      { kind: 'refused', reason: 'session dev runs already' },
      { kind: 'unknown', reason: 'the program is gone' },
      { kind: 'sessions', sessions: ['dev', 'ops'] },
    ];
    assert.deepEqual(answers.map((answer) => orderAnswerOf(sent(answer))), answers);
  });

  it('refuses an answer it does not know or cannot read whole', () => {
    const damaged: readonly unknown[] = ['started', { kind: 'paused' }, { kind: 'taken', seq: -1 }, { kind: 'refused' }, { kind: 'sessions', sessions: ['dev', 3] }];
    assert.deepEqual(damaged.map((answer) => orderAnswerOf(answer)), damaged.map(() => undefined));
  });
});
