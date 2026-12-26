import { errorMessage } from '../core/guards.ts';
import { isWireValue } from '../core/wire-mac.ts';
import { NO_STORE, SECURITY_HEADERS, textAnswer } from '../serve/app.ts';
import type { ServeHandler, ServeReply, ServeRequest } from '../serve/listener.ts';
import { isOrderMac, ORDER_ANSWER_MAC_HEADER, ORDER_MAC_HEADER, ORDER_NONCE_HEADER, ORDER_PATH, orderAnswerMac, RUNNER_PROOF_NONCE_KEY, RUNNER_PROOF_PATH, runnerProof } from './channel-signing.ts';
import { ORDER_BODY_LIMIT, orderOf, wireJson, type HeadlessOrder, type OrderAnswer } from './orders.ts';

/** How long the route waits for an order's whole body. */
export const ORDER_BODY_WAIT_MS = 10_000;

export interface HeadlessRouteParts {
  /** This start's key (RunnerRecord.key). */
  readonly key: string;
  readonly run: (order: HeadlessOrder) => Promise<OrderAnswer>;
  /** Told of an order that failed. It never throws. */
  readonly report: (problem: string) => void;
}

/**
 * The runner's side of its channel (T7985): the proof of its key, and the orders signed with it. The MAC of an order
 * is checked before a byte of it is parsed, and each nonce runs one order, so an order caught on its way never runs
 * twice. The answer is signed under the order's nonce; every refusal is unsigned plain text.
 */
export function headlessRoute({ key, run, report }: HeadlessRouteParts): ServeHandler {
  // One short text an order, for one runner's life. A new start has a new key, so it need not know the old ones.
  const seen = new Set<string>();

  const order = async (request: ServeRequest): Promise<ServeReply> => {
    const nonce = request.headers.get(ORDER_NONCE_HEADER);
    const mac = request.headers.get(ORDER_MAC_HEADER);
    if (!isWireValue(nonce) || !isWireValue(mac)) {
      return textAnswer(401, 'an order is signed\n');
    }
    const body = await request.readBody(ORDER_BODY_LIMIT, ORDER_BODY_WAIT_MS);
    if (body.kind === 'too-large') {
      return textAnswer(413, 'the order is too large\n');
    }
    if (body.kind === 'failed') {
      return textAnswer(408, 'the order did not come whole\n');
    }
    if (!isOrderMac(key, nonce, body.bytes, mac)) {
      return textAnswer(401, 'the order is not signed with this runner\'s key\n');
    }
    if (seen.has(nonce)) {
      return textAnswer(409, 'the order came before\n');
    }
    seen.add(nonce);
    const asked = orderOf(wireJson(body.bytes));
    if (asked === undefined) {
      return textAnswer(400, 'no order this runner knows\n');
    }
    try {
      return signedAnswer(key, nonce, await run(asked));
    } catch (error) {
      report(`the order ${asked.order} failed: ${errorMessage(error)}`);
      return textAnswer(500, 'the order failed\n');
    }
  };

  return async (request) => {
    switch (request.path) {
      case RUNNER_PROOF_PATH:
        return request.method === 'GET' ? proof(key, request) : textAnswer(405, 'GET only\n');
      case ORDER_PATH:
        return request.method === 'POST' ? order(request) : textAnswer(405, 'POST only\n');
      default:
        return textAnswer(404, 'not found\n');
    }
  };
}

function proof(key: string, request: ServeRequest): ServeReply {
  const nonce = request.query.get(RUNNER_PROOF_NONCE_KEY) ?? undefined;
  return isWireValue(nonce) ? textAnswer(200, `${runnerProof(key, nonce)}\n`) : textAnswer(400, 'a proof is asked for with a nonce\n');
}

/** The answer, signed over the exact text sent. */
function signedAnswer(key: string, nonce: string, answer: OrderAnswer): ServeReply {
  const body = `${JSON.stringify(answer)}\n`;
  const headers = { ...SECURITY_HEADERS, ...NO_STORE, 'content-type': 'application/json; charset=utf-8', [ORDER_ANSWER_MAC_HEADER]: orderAnswerMac(key, nonce, body) };
  return { kind: 'answer', status: 200, headers, body };
}
