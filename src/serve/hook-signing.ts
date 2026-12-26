import { isWireValue, labelledMac, sameMac, type Signed } from '../core/wire-mac.ts';

/**
 * The signatures on a hook call to `teamrig serve` (T7567, tr-security's M1). The hook route has its own key, never
 * the service's token, and no key crosses the wire: the client sends a fresh nonce and the MAC of the request's body,
 * and the service answers with the MAC of its answer under the same nonce, which the client checks before it prints a
 * byte. A service that does not hold the key can neither run a hook for a client nor answer one in the service's place.
 *
 * How each MAC is taken is in core/wire-mac.ts; the two labels here tell a request's MAC from an answer's.
 */

/** The path a hook client posts its call to. */
export const HOOK_PATH = '/api/hook';

/** The header a hook request carries its fresh nonce in, and the answer is signed under. */
export const HOOK_NONCE_HEADER = 'x-teamrig-hook-nonce';

/** The header a hook request carries its body's MAC in. */
export const HOOK_MAC_HEADER = 'x-teamrig-hook-mac';

/** The header the service's answer to a hook call carries the answer's MAC in. */
export const HOOK_ANSWER_MAC_HEADER = 'x-teamrig-hook-answer-mac';

/** Whether `value` has the shape of a nonce or MAC on the wire; it says nothing of whether the MAC is right. */
export function isHookWireValue(value: string | undefined): value is string {
  return isWireValue(value);
}

const REQUEST_LABEL = 'teamrig hook request\n';
const ANSWER_LABEL = 'teamrig hook answer\n';

/** The MAC a client sends with a hook request's `body` under its `nonce`. */
export function hookRequestMac(key: string, nonce: string, body: Signed): string {
  return labelledMac(key, REQUEST_LABEL, nonce, body);
}

/** Whether `given` is the MAC of the request `body` under `nonce` and `key`, compared in constant time. */
export function isHookRequestMac(key: string, nonce: string, body: Signed, given: string): boolean {
  return sameMac(given, hookRequestMac(key, nonce, body));
}

/** The MAC the service sends with its `answer` to the request that carried `nonce`. */
export function hookAnswerMac(key: string, nonce: string, answer: Signed): string {
  return labelledMac(key, ANSWER_LABEL, nonce, answer);
}

/** Whether `given` is the MAC of `answer` to the request that carried `nonce`, compared in constant time. */
export function isHookAnswerMac(key: string, nonce: string, answer: Signed, given: string): boolean {
  return sameMac(given, hookAnswerMac(key, nonce, answer));
}
