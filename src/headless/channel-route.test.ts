import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SECURITY_HEADERS } from '../serve/app.ts';
import type { ServeHandler, ServeReply, ServeRequest } from '../serve/listener.ts';
import { fakeBodyReader, type FakeBody } from '../testing/serve-request.ts';
import { headlessRoute } from './channel-route.ts';
import { isOrderAnswerMac, isRunnerProof, ORDER_ANSWER_MAC_HEADER, ORDER_MAC_HEADER, ORDER_NONCE_HEADER, ORDER_PATH, orderMac, RUNNER_PROOF_PATH } from './channel-signing.ts';
import { ORDER_BODY_LIMIT, type HeadlessOrder, type OrderAnswer } from './orders.ts';

const KEY = 'k'.repeat(43);
const NONCE = 'n'.repeat(43);
const STOP: HeadlessOrder = { order: 'stop', id: 'dev' };
const STOP_TEXT = JSON.stringify(STOP);

interface Routed {
  readonly route: ServeHandler;
  readonly ran: HeadlessOrder[];
  readonly problems: string[];
}

/** A route whose runner ends each order with `outcome`, and keeps those it got. */
function routed(outcome: () => Promise<OrderAnswer> = () => Promise.resolve({ kind: 'stopped' })): Routed {
  const ran: HeadlessOrder[] = [];
  const problems: string[] = [];
  const route = headlessRoute({
    key: KEY,
    run: (order) => {
      ran.push(order);
      return outcome();
    },
    report: (problem) => problems.push(problem),
  });
  return { route, ran, problems };
}

function request(method: string, path: string, query = '', headers: Readonly<Record<string, string>> = {}, body: FakeBody = ''): ServeRequest {
  return { method, path, query: new URLSearchParams(query), headers: new Map(Object.entries(headers)), readBody: fakeBodyReader(body) };
}

/** An order whose body is `body`, signed under `key` and `nonce` over the text `signed`. */
function posted(body: FakeBody, { key = KEY, nonce = NONCE, signed = typeof body === 'string' ? body : '' } = {}): ServeRequest {
  return request('POST', ORDER_PATH, '', { [ORDER_NONCE_HEADER]: nonce, [ORDER_MAC_HEADER]: orderMac(key, nonce, signed) }, body);
}

function answered(reply: ServeReply): { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly text: string } {
  assert.equal(reply.kind, 'answer');
  const { status, headers, body } = reply;
  return { status, headers, text: typeof body === 'string' ? body : new TextDecoder().decode(body) };
}

describe('headlessRoute', () => {
  it('proves its key under the nonce it was asked with, and asks for one', async () => {
    const { route } = routed();
    const proof = answered(await route(request('GET', RUNNER_PROOF_PATH, `n=${NONCE}`)));
    assert.equal(proof.status, 200);
    assert.equal(isRunnerProof(KEY, NONCE, proof.text.trim()), true);
    assert.equal(answered(await route(request('GET', RUNNER_PROOF_PATH))).status, 400);
    assert.equal(answered(await route(request('GET', RUNNER_PROOF_PATH, 'n=short'))).status, 400);
  });

  it('runs a signed order and signs its answer under the same nonce, with the security headers', async () => {
    const { route, ran } = routed();
    const { status, headers, text } = answered(await route(posted(STOP_TEXT)));
    assert.deepEqual([status, JSON.parse(text), headers['cache-control']], [200, { kind: 'stopped' }, 'no-store']);
    assert.equal(isOrderAnswerMac(KEY, NONCE, text, headers[ORDER_ANSWER_MAC_HEADER] ?? ''), true);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(headers[name], value, name);
    }
    assert.deepEqual(ran, [STOP]);
  });

  it('runs an order once, however often it comes', async () => {
    const { route, ran } = routed();
    await route(posted(STOP_TEXT));
    assert.equal(answered(await route(posted(STOP_TEXT))).status, 409);
    assert.equal(answered(await route(posted(STOP_TEXT, { nonce: 'm'.repeat(43) }))).status, 200);
    assert.equal(ran.length, 2);
  });

  it('keeps a nonce free when the order under it was not signed with the key', async () => {
    const { route, ran } = routed();
    assert.equal(answered(await route(posted(STOP_TEXT, { key: 'o'.repeat(43) }))).status, 401);
    assert.equal(answered(await route(posted(STOP_TEXT))).status, 200);
    assert.equal(ran.length, 1);
  });

  const refused: ReadonlyArray<readonly [string, number, ServeRequest]> = [
    ['an order with no signature', 401, request('POST', ORDER_PATH, '', {}, STOP_TEXT)],
    ['an order changed after it was signed', 401, posted(STOP_TEXT, { signed: `${STOP_TEXT} ` })],
    ['an order past the limit', 413, posted('x'.repeat(ORDER_BODY_LIMIT + 1))],
    ['an order that did not come whole', 408, posted({ kind: 'failed' })],
    ['a signed body that is no order', 400, posted('{"order":"restart"}')],
    ['an order that is not posted', 405, request('GET', ORDER_PATH)],
    ['a proof that is not got', 405, request('POST', RUNNER_PROOF_PATH, `n=${NONCE}`)],
    ['any other path', 404, request('GET', '/')],
  ];
  for (const [what, status, asked] of refused) {
    it(`refuses ${what} with ${status}, unsigned, and runs nothing`, async () => {
      const { route, ran } = routed();
      const reply = answered(await route(asked));
      assert.deepEqual([reply.status, reply.headers[ORDER_ANSWER_MAC_HEADER], ran], [status, undefined, []]);
    });
  }

  it('reports an order that failed, and tells the caller no more than that', async () => {
    const { route, problems } = routed(() => Promise.reject(new Error('the disk is full')));
    const { status, headers, text } = answered(await route(posted(STOP_TEXT)));
    assert.deepEqual([status, headers[ORDER_ANSWER_MAC_HEADER], text], [500, undefined, 'the order failed\n']);
    assert.deepEqual(problems, ['the order stop failed: the disk is full']);
  });
});
