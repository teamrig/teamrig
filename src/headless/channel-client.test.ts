import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HookClientReply, HookClientRequest } from '../serve/hook-client.ts';
import type { ServeHandler } from '../serve/listener.ts';
import { fakeBodyReader } from '../testing/serve-request.ts';
import { askRunner, type RunnerAsk } from './channel-client.ts';
import { runnerRecordText } from './channel-record.ts';
import { headlessRoute } from './channel-route.ts';
import { ORDER_ANSWER_MAC_HEADER, ORDER_NONCE_HEADER, ORDER_PATH, orderAnswerMac, RUNNER_PROOF_PATH } from './channel-signing.ts';
import { ORDER_BODY_LIMIT, type HeadlessOrder, type OrderAnswer } from './orders.ts';

const KEY = 'k'.repeat(43);
const OTHER_KEY = 'o'.repeat(43);
const RECORD = '/team/state/headless/runner.key';
const PORT = 5151;
const STOP: HeadlessOrder = { order: 'stop', id: 'dev' };

type Send = (request: HookClientRequest) => Promise<HookClientReply | undefined>;

/** Hands each request to `handler`, as the listener on the runner's port would. */
function through(handler: ServeHandler): Send {
  return async ({ method, path, headers, body }) => {
    const url = new URL(path, 'http://127.0.0.1');
    const reply = await handler({ method, path: url.pathname, query: url.searchParams, headers: new Map(Object.entries(headers)), readBody: fakeBodyReader(body) });
    assert.equal(reply.kind, 'answer');
    return { status: reply.status, answerMac: reply.headers[ORDER_ANSWER_MAC_HEADER], body: typeof reply.body === 'string' ? Buffer.from(reply.body, 'utf8') : reply.body };
  };
}

/** The route of a runner with `key` that ends each order with `answer`. */
function runner(key = KEY, answer: OrderAnswer = { kind: 'stopped' }): Send {
  return through(headlessRoute({ key, run: () => Promise.resolve(answer), report: () => undefined }));
}

/** A runner that proves its key, then replies to the order with what `reply` makes of its nonce. */
function replying(reply: (nonce: string) => HookClientReply | undefined): Send {
  const proving = runner();
  return (request) => (request.path === ORDER_PATH ? Promise.resolve(reply(request.headers[ORDER_NONCE_HEADER] ?? '')) : proving(request));
}

interface Asked {
  readonly ask: RunnerAsk;
  /** The path of each request, without its query. */
  readonly paths: readonly string[];
  readonly ports: readonly number[];
}

async function asking(send: Send, { order = STOP, record = runnerRecordText({ port: PORT, pid: 4242, version: '1.0.0', key: KEY }) }: { readonly order?: HeadlessOrder; readonly record?: string } = {}): Promise<Asked> {
  const sent: HookClientRequest[] = [];
  let minted = 0;
  const ask = await askRunner(order, RECORD, {
    readText: (path) => Promise.resolve(path === RECORD ? record : undefined),
    send: (request) => {
      sent.push(request);
      return send(request);
    },
    mint: () => {
      minted += 1;
      return `nonce-number-${String(minted).padStart(8, '0')}`;
    },
  });
  return { ask, paths: sent.map(({ path }) => path.split('?')[0] ?? ''), ports: sent.map(({ port }) => port) };
}

describe('askRunner', () => {
  it('asks for the proof first, then gives its order and takes the signed answer', async () => {
    const { ask, paths, ports } = await asking(runner());
    assert.deepEqual(ask, { kind: 'answered', answer: { kind: 'stopped' } });
    assert.deepEqual(paths, [RUNNER_PROOF_PATH, ORDER_PATH]);
    assert.deepEqual(ports, [PORT, PORT]);
  });

  it('sends nothing with no readable record, or for an order past the limit', async () => {
    const long: HeadlessOrder = { order: 'message', id: 'dev', message: { kind: 'message', from: 'owner', text: 'x'.repeat(ORDER_BODY_LIMIT), wake: false } };
    assert.deepEqual(await asking(runner(), { record: '{"port":' }), { ask: { kind: 'not-sent', reason: 'no-runner' }, paths: [], ports: [] });
    assert.deepEqual(await asking(runner(), { order: long }), { ask: { kind: 'not-sent', reason: 'too-large' }, paths: [], ports: [] });
  });

  it('never shows its order to one that does not prove the key', async () => {
    const gone = await asking(() => Promise.resolve(undefined));
    assert.deepEqual([gone.ask, gone.paths], [{ kind: 'not-sent', reason: 'unreachable' }, [RUNNER_PROOF_PATH]]);
    const stranger = await asking(runner(OTHER_KEY));
    assert.deepEqual([stranger.ask, stranger.paths], [{ kind: 'not-sent', reason: 'no-proof' }, [RUNNER_PROOF_PATH]]);
  });

  const text = '{"kind":"paused"}\n';
  const body = Buffer.from(text, 'utf8');
  const unknown: ReadonlyArray<readonly [string, Extract<RunnerAsk, { kind: 'unknown' }>['reason'], (nonce: string) => HookClientReply | undefined]> = [
    ['no answer', 'no-answer', () => undefined],
    ['a refusal', 'refused', () => ({ status: 409, answerMac: undefined, body })],
    ['an answer with no signature', 'unsigned', () => ({ status: 200, answerMac: undefined, body })],
    ['an answer signed with another key', 'unsigned', (nonce) => ({ status: 200, answerMac: orderAnswerMac(OTHER_KEY, nonce, text), body })],
    ['a signed answer it does not know', 'malformed', (nonce) => ({ status: 200, answerMac: orderAnswerMac(KEY, nonce, text), body })],
  ];
  for (const [what, reason, reply] of unknown) {
    it(`cannot say whether the order ran after ${what}, and sends it once`, async () => {
      const { ask, paths } = await asking(replying(reply));
      assert.deepEqual([ask, paths], [{ kind: 'unknown', reason }, [RUNNER_PROOF_PATH, ORDER_PATH]]);
    });
  }
});
