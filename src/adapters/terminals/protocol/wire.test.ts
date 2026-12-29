import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANSWER_CAP_BYTES,
  QUOTE_CAP,
  capabilitiesOf,
  deliverAnswerOf,
  idleAnswerOf,
  listAnswerOf,
  openAnswerOf,
  openParams,
  paneAnswerOf,
  replyOf,
  requestLine,
  secretEnvUnreadOf,
  splitAnswerOf,
  splitParams,
} from './wire.ts';

const RESULT = { interface: '1.0', kind: 'done' };

function line(message: unknown): string {
  return JSON.stringify(message);
}

describe('the terminal protocol wire', () => {
  it('writes one JSON-RPC 2.0 request a line, the window of an open sent as null when it names none', () => {
    const open = openParams({ title: 't', folder: '/w', argv: ['a'], window: undefined, focus: 'take', identity: { session: 's' }, wakeToken: 'k' });
    const written = requestLine(7, 'open', open);
    assert.equal(written.endsWith('\n'), true);
    assert.deepEqual(JSON.parse(written), { jsonrpc: '2.0', id: 7, method: 'open', params: { title: 't', folder: '/w', argv: ['a'], window: null, focus: 'take', identity: { session: 's' }, wakeToken: 'k' } });
  });

  it('writes a split with no window, since its pane opens beside the one the person works in', () => {
    const split = splitParams({ title: 't', folder: '/w', argv: ['a'], focus: 'keep', identity: { session: 's' }, wakeToken: 'k' });
    assert.deepEqual(JSON.parse(requestLine(8, 'split', split)), { jsonrpc: '2.0', id: 8, method: 'split', params: { title: 't', folder: '/w', argv: ['a'], focus: 'keep', identity: { session: 's' }, wakeToken: 'k' } });
  });

  it('reads the result of the request it sent, whatever else the answer holds', () => {
    assert.deepEqual(replyOf(3, line({ jsonrpc: '2.0', id: 3, result: { ...RESULT, extra: 1 }, other: true })), { kind: 'result', result: { ...RESULT, extra: 1 } });
  });

  const refused: readonly (readonly [string, string, string])[] = [
    ['text that is no JSON', 'not json', "the terminal's answer is not a JSON-RPC 2.0 message"],
    ['another JSON-RPC version', line({ jsonrpc: '1.0', id: 1, result: RESULT }), "the terminal's answer is not a JSON-RPC 2.0 message"],
    ['an answer to another request', line({ jsonrpc: '2.0', id: 2, result: RESULT }), 'the terminal answered another request than 1'],
    ['no result', line({ jsonrpc: '2.0', id: 1 }), "the terminal's answer holds no result"],
    ['a result naming no interface', line({ jsonrpc: '2.0', id: 1, result: { kind: 'done' } }), "the terminal's answer names no interface 1.x version"],
    ['a result of another major', line({ jsonrpc: '2.0', id: 1, result: { interface: '2.0', kind: 'done' } }), "the terminal's answer names no interface 1.x version"],
    ['a result whose version is no version', line({ jsonrpc: '2.0', id: 1, result: { interface: '1.x', kind: 'done' } }), "the terminal's answer names no interface 1.x version"],
  ];
  for (const [name, output, why] of refused) {
    it(`takes ${name} for no answer`, () => {
      assert.deepEqual(replyOf(1, output), { kind: 'unanswered', why });
    });
  }

  it('takes an answer past the cap for none before reading it', () => {
    const big = line({ jsonrpc: '2.0', id: 1, result: { ...RESULT, pad: 'x'.repeat(ANSWER_CAP_BYTES) } });
    assert.deepEqual(replyOf(1, big), { kind: 'unanswered', why: `the terminal's answer is over ${ANSWER_CAP_BYTES} bytes` });
  });

  it("quotes a JSON-RPC error's message as one printable line, cut to the cap", () => {
    assert.deepEqual(replyOf(1, line({ jsonrpc: '2.0', id: 1, error: { code: 1, message: 'bad\u001b[31m\nthing' } })), { kind: 'failed', why: 'the terminal refused the request: bad [31m thing' });
    const long = replyOf(1, line({ jsonrpc: '2.0', id: 1, error: { code: 1, message: 'y'.repeat(QUOTE_CAP * 2) } }));
    assert.equal(long.kind === 'failed' && long.why.length, 'the terminal refused the request: '.length + QUOTE_CAP + 3);
  });

  it("takes the request's wake token out of a quoted text before the cut, one the program printed in part too", () => {
    const token = 'aB1-'.repeat(11);
    const said = (message: string): string => {
      const reply = replyOf(1, line({ jsonrpc: '2.0', id: 1, error: { code: 1, message } }), token);
      return reply.kind === 'failed' ? reply.why.replace('the terminal refused the request: ', '') : reply.kind;
    };
    assert.equal(said(`bad {"wakeToken":"${token}"} and ${token}`), 'bad {"wakeToken":"[token]"} and [token]');
    const pad = 'x'.repeat(QUOTE_CAP - 10);
    assert.equal(said(`${pad} ${token}`), `${pad} [token]`, 'the cut would have left a part of it');
    assert.equal(said(`bad wakeToken=${token.slice(0, 20)}... or ${token.slice(5, 13)}`), 'bad wakeToken=[token]... or [token]');
    assert.equal(said(`${token.slice(0, 15)}\n${token.slice(15)}`), '[token] [token]');
    assert.equal(said(`code ${token.slice(0, 7)}`), `code ${token.slice(0, 7)}`);
  });

  it('keeps of a capabilities answer only the requests the protocol has and the texts that are versions', () => {
    assert.deepEqual(capabilitiesOf({ requests: ['open', 'paint', 'open', 'list'], interfaces: ['1.0', 'one', '1.2'], seesDraft: false }), { requests: ['open', 'list'], interfaces: ['1.0', '1.2'], seesDraft: false });
    assert.equal(capabilitiesOf({ requests: ['open'], interfaces: ['1.0'] }), undefined);
    assert.equal(capabilitiesOf({ requests: 'open', interfaces: ['1.0'], seesDraft: true }), undefined);
  });

  const CAPABLE = { requests: ['open'], interfaces: ['1.0'], seesDraft: false };

  it('keeps the texts a program lists in secretEnv as they came, and tells nothing of a program that lists none', () => {
    const secretEnv = ['TERM_KEY', 'no name', 'PATH', 'TERM_KEY'];
    assert.deepEqual(capabilitiesOf({ ...CAPABLE, secretEnv }), { ...CAPABLE, secretEnv });
    assert.deepEqual(capabilitiesOf({ ...CAPABLE, secretEnv: [] }), { ...CAPABLE, secretEnv: [] });
    assert.deepEqual(capabilitiesOf(CAPABLE), CAPABLE);
    assert.deepEqual([secretEnvUnreadOf({ ...CAPABLE, secretEnv }), secretEnvUnreadOf(CAPABLE)], [undefined, undefined]);
  });

  it('reads the rest of an answer whose secretEnv is no list or holds what is no text, and says what it left out', () => {
    for (const secretEnv of ['TERM_KEY', 7, null, true, { 0: 'TERM_KEY' }]) {
      assert.deepEqual(capabilitiesOf({ ...CAPABLE, secretEnv }), CAPABLE, JSON.stringify(secretEnv));
      assert.equal(secretEnvUnreadOf({ ...CAPABLE, secretEnv }), 'secretEnv, which is no list');
    }
    assert.deepEqual(capabilitiesOf({ ...CAPABLE, secretEnv: [1, 'TERM_KEY', null, ['X']] }), { ...CAPABLE, secretEnv: ['TERM_KEY'] });
    assert.equal(secretEnvUnreadOf({ ...CAPABLE, secretEnv: [1, 'TERM_KEY', null, ['X']] }), '3 items of secretEnv that are no text');
    assert.equal(secretEnvUnreadOf({ ...CAPABLE, secretEnv: [1] }), '1 item of secretEnv that is no text');
  });

  it('reads each answer kind its request may give, and unserved or a quoted failure for any', () => {
    assert.deepEqual(openAnswerOf({ kind: 'opened', pane: 'p1', more: 1 }), { kind: 'opened', pane: 'p1' });
    assert.deepEqual(openAnswerOf({ kind: 'opened', pane: 'p1', focusLost: true }), { kind: 'opened', pane: 'p1', focusLost: true });
    for (const focusLost of [false, 'true', 1, null]) {
      assert.deepEqual(openAnswerOf({ kind: 'opened', pane: 'p1', focusLost }), { kind: 'opened', pane: 'p1' }, `focusLost ${JSON.stringify(focusLost)} is no claim`);
    }
    assert.deepEqual(splitAnswerOf({ kind: 'split', pane: 'p1' }), { kind: 'split' });
    assert.deepEqual(splitAnswerOf({ kind: 'unserved' }), { kind: 'unserved' });
    assert.deepEqual(paneAnswerOf('close', { kind: 'gone' }), { kind: 'gone' });
    assert.deepEqual(paneAnswerOf('focus', { kind: 'selected' }), { kind: 'selected' });
    assert.deepEqual(deliverAnswerOf({ kind: 'held', why: 'draft' }), { kind: 'held', why: 'draft' });
    assert.deepEqual(deliverAnswerOf({ kind: 'refused', why: 'wrong\ttoken' }), { kind: 'refused', why: 'wrong token' });
    assert.deepEqual(idleAnswerOf({ kind: 'state', state: 'asking' }), { kind: 'state', state: 'asking' });
    assert.deepEqual(listAnswerOf({ kind: 'listed', panes: [{ pane: 'p1', state: 'busy', identity: { session: 's' }, extra: 1 }] }), { kind: 'listed', panes: [{ pane: 'p1', state: 'busy', identity: { session: 's' } }] });
    assert.deepEqual(focusOf({ kind: 'unserved' }), { kind: 'unserved' });
    assert.deepEqual(focusOf({ kind: 'failed', why: 'no\u0007window' }), { kind: 'failed', why: 'no window' });
    assert.deepEqual(focusOf({ kind: 'failed' }), { kind: 'failed', why: 'the terminal gave no reason' });
  });

  const mismatched: readonly (readonly [string, () => { readonly kind: string }])[] = [
    ['a split answered opened, which only an open answers', () => splitAnswerOf({ kind: 'opened', pane: 'p1' })],
    ['a pane request answered delivered',() => paneAnswerOf('focus', { kind: 'delivered' })],
    ['a close answered selected, which only a focus answers', () => paneAnswerOf('close', { kind: 'selected' })],
    ['a wake held by idle, which never holds one', () => deliverAnswerOf({ kind: 'held', why: 'idle' })],
    ['a wake held by a state the protocol lacks', () => deliverAnswerOf({ kind: 'held', why: 'sleepy' })],
    ['an idle answer of a state the protocol lacks', () => idleAnswerOf({ kind: 'state', state: 'sleepy' })],
    ['a list holding one pane with a state the protocol lacks', () => listAnswerOf({ kind: 'listed', panes: [{ pane: 'p1', state: 'idle', identity: {} }, { pane: 'p2', state: 'sleepy', identity: {} }] })],
    ['a list holding one pane whose identity is not text', () => listAnswerOf({ kind: 'listed', panes: [{ pane: 'p1', state: 'idle', identity: { role: 1 } }] })],
    ['a list that is no list', () => listAnswerOf({ kind: 'listed', panes: 'p1' })],
  ];
  for (const [name, read] of mismatched) {
    it(`answers failed for ${name}`, () => {
      assert.equal(read().kind, 'failed');
    });
  }

  it('answers unanswered for an open whose answer names no pane or is of another kind: it may have opened one', () => {
    for (const result of [{ kind: 'opened', pane: '' }, { kind: 'opened' }, { kind: 'opened', pane: 7 }, { kind: 'split' }, {}]) {
      assert.deepEqual(openAnswerOf(result), { kind: 'unanswered', why: "the terminal's answer to open is not one the protocol has" }, JSON.stringify(result));
    }
  });
});

function focusOf(result: Readonly<Record<string, unknown>>): { readonly kind: string } {
  return paneAnswerOf('focus', result);
}
