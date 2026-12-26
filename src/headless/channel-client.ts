import type { HookClientPorts } from '../serve/hook-client.ts';
import { parseRunnerRecord } from './channel-record.ts';
import { isOrderAnswerMac, isRunnerProof, ORDER_MAC_HEADER, ORDER_NONCE_HEADER, ORDER_PATH, orderMac, RUNNER_PROOF_NONCE_KEY, RUNNER_PROOF_PATH } from './channel-signing.ts';
import { ORDER_BODY_LIMIT, orderAnswerOf, wireJson, type HeadlessOrder, type OrderAnswer } from './orders.ts';

/** How long the caller waits for the runner's proof, which takes it no work. */
export const RUNNER_PROOF_WAIT_MS = 3_500;

/** How long the caller waits for an order's answer: a start opens the AI CLI's program first. */
export const ORDER_WAIT_MS = 60_000;

/** What the caller reads and sends through; its `send` reads ORDER_ANSWER_MAC_HEADER as the answer's MAC. */
export type RunnerClientPorts = Pick<HookClientPorts, 'readText' | 'send' | 'mint'>;

/**
 * What giving the runner an order came to. `not-sent` surely reached no runner, so it may be given again; `unknown`
 * may have run, so the caller looks at the session before it gives the order once more.
 */
export type RunnerAsk =
  | { readonly kind: 'answered'; readonly answer: OrderAnswer }
  | { readonly kind: 'not-sent'; readonly reason: 'no-runner' | 'unreachable' | 'no-proof' | 'too-large' }
  | { readonly kind: 'unknown'; readonly reason: 'no-answer' | 'refused' | 'unsigned' | 'malformed' };

/**
 * Gives the team's headless runner `order` (T7985). The runner whose record is at `recordPath` (TeamPaths.headlessKey)
 * must first prove it holds the record's key, so no message reaches a stranger who took a dead runner's port; its
 * answer is taken only when it is signed under the order's nonce.
 */
export async function askRunner(order: HeadlessOrder, recordPath: string, ports: RunnerClientPorts): Promise<RunnerAsk> {
  const text = await ports.readText(recordPath);
  const record = text === undefined ? undefined : parseRunnerRecord(text);
  if (record === undefined) {
    return { kind: 'not-sent', reason: 'no-runner' };
  }
  const body = JSON.stringify(order);
  if (Buffer.byteLength(body) > ORDER_BODY_LIMIT) {
    return { kind: 'not-sent', reason: 'too-large' };
  }
  const { port, key } = record;

  const proofNonce = ports.mint();
  const proof = await ports.send({ method: 'GET', port, path: `${RUNNER_PROOF_PATH}?${RUNNER_PROOF_NONCE_KEY}=${proofNonce}`, headers: {}, timeoutMs: RUNNER_PROOF_WAIT_MS });
  if (proof === undefined) {
    return { kind: 'not-sent', reason: 'unreachable' };
  }
  if (proof.status !== 200 || !isRunnerProof(key, proofNonce, new TextDecoder().decode(proof.body).trim())) {
    return { kind: 'not-sent', reason: 'no-proof' };
  }

  const nonce = ports.mint();
  const headers = { 'content-type': 'application/json', [ORDER_NONCE_HEADER]: nonce, [ORDER_MAC_HEADER]: orderMac(key, nonce, body) };
  const reply = await ports.send({ method: 'POST', port, path: ORDER_PATH, headers, body, timeoutMs: ORDER_WAIT_MS });
  if (reply === undefined) {
    return { kind: 'unknown', reason: 'no-answer' };
  }
  // A refusal is not signed, so it proves nothing of what ran.
  if (reply.status !== 200) {
    return { kind: 'unknown', reason: 'refused' };
  }
  if (reply.answerMac === undefined || !isOrderAnswerMac(key, nonce, reply.body, reply.answerMac)) {
    return { kind: 'unknown', reason: 'unsigned' };
  }
  const answer = orderAnswerOf(wireJson(reply.body));
  return answer === undefined ? { kind: 'unknown', reason: 'malformed' } : { kind: 'answered', answer };
}
