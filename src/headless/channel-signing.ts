import { labelledMac, sameMac, type Signed } from '../core/wire-mac.ts';

/**
 * The signatures on the orders the headless runner takes over 127.0.0.1 (T7985). Its key is its own, new at each
 * start, and never crosses the wire. A caller first asks for a proof of the key, so no message reaches a stranger who
 * took a dead runner's port; it then signs its order under a fresh nonce, and the runner signs its answer under the
 * same one. The three labels tell the three uses apart, so none can stand in for another (core/wire-mac.ts).
 */

/** The path a caller asks for the runner's proof at. */
export const RUNNER_PROOF_PATH = '/api/headless/proof';

/** The query key the proof's nonce is in. */
export const RUNNER_PROOF_NONCE_KEY = 'n';

/** The path a caller posts its order to. */
export const ORDER_PATH = '/api/headless/order';

/** The header an order carries its fresh nonce in, and its answer is signed under. */
export const ORDER_NONCE_HEADER = 'x-teamrig-headless-nonce';

/** The header an order carries its body's MAC in. */
export const ORDER_MAC_HEADER = 'x-teamrig-headless-mac';

/** The header the runner's answer carries the answer's MAC in. */
export const ORDER_ANSWER_MAC_HEADER = 'x-teamrig-headless-answer-mac';

const PROOF_LABEL = 'teamrig headless proof\n';
const ORDER_LABEL = 'teamrig headless order\n';
const ANSWER_LABEL = 'teamrig headless answer\n';

/** What the runner answers a proof ask that carried `nonce`. */
export function runnerProof(key: string, nonce: string): string {
  return labelledMac(key, PROOF_LABEL, nonce, '');
}

/** Whether `given` proves its sender holds `key`, for the ask that carried `nonce`. */
export function isRunnerProof(key: string, nonce: string, given: string): boolean {
  return sameMac(given, runnerProof(key, nonce));
}

/** The MAC a caller sends with an order's `body` under its `nonce`. */
export function orderMac(key: string, nonce: string, body: Signed): string {
  return labelledMac(key, ORDER_LABEL, nonce, body);
}

/** Whether `given` is the MAC of the order `body` under `nonce` and `key`, compared in constant time. */
export function isOrderMac(key: string, nonce: string, body: Signed, given: string): boolean {
  return sameMac(given, orderMac(key, nonce, body));
}

/** The MAC the runner sends with its `answer` to the order that carried `nonce`. */
export function orderAnswerMac(key: string, nonce: string, answer: Signed): string {
  return labelledMac(key, ANSWER_LABEL, nonce, answer);
}

/** Whether `given` is the MAC of `answer` to the order that carried `nonce`, compared in constant time. */
export function isOrderAnswerMac(key: string, nonce: string, answer: Signed, given: string): boolean {
  return sameMac(given, orderAnswerMac(key, nonce, answer));
}
