import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The signatures on a hook call to `teamrig serve` (T7567, tr-security's M1). The hook route has its own key, never
 * the service's token, and no key crosses the wire: the client sends a fresh nonce and the MAC of the request's body,
 * and the service answers with the MAC of its answer under the same nonce, which the client checks before it prints a
 * byte. A service that does not hold the key can neither run a hook for a client nor answer one in the service's place.
 *
 * Each MAC is HMAC-SHA256(key, label || nonce || sha256(bytes)), base64url. The label tells a request's MAC from an
 * answer's, so a party that saw one can never hand it back as the other; the digest has a fixed length at the end, so
 * no two nonce and byte pairs give the same input.
 */

/** The path a hook client posts its call to. */
export const HOOK_PATH = '/api/hook';

/** The header a hook request carries its fresh nonce in, and the answer is signed under. */
export const HOOK_NONCE_HEADER = 'x-teamrig-hook-nonce';

/** The header a hook request carries its body's MAC in. */
export const HOOK_MAC_HEADER = 'x-teamrig-hook-mac';

/** The header the service's answer to a hook call carries the answer's MAC in. */
export const HOOK_ANSWER_MAC_HEADER = 'x-teamrig-hook-answer-mac';

/** A nonce or MAC as the wire carries it: base64url, long enough to be fresh, short enough to read in one look. */
const WIRE_VALUE = /^[A-Za-z0-9_-]{16,128}$/;

/** Whether `value` has the shape of a nonce or MAC on the wire; it says nothing of whether the MAC is right. */
export function isHookWireValue(value: string | undefined): value is string {
  return value !== undefined && WIRE_VALUE.test(value);
}

/** What one MAC is taken over. */
type Signed = string | Uint8Array;

const REQUEST_LABEL = 'teamrig hook request\n';
const ANSWER_LABEL = 'teamrig hook answer\n';

/** The MAC a client sends with a hook request's `body` under its `nonce`. */
export function hookRequestMac(key: string, nonce: string, body: Signed): string {
  return macOf(key, REQUEST_LABEL, nonce, body);
}

/** Whether `given` is the MAC of the request `body` under `nonce` and `key`, compared in constant time. */
export function isHookRequestMac(key: string, nonce: string, body: Signed, given: string): boolean {
  return sameMac(given, hookRequestMac(key, nonce, body));
}

/** The MAC the service sends with its `answer` to the request that carried `nonce`. */
export function hookAnswerMac(key: string, nonce: string, answer: Signed): string {
  return macOf(key, ANSWER_LABEL, nonce, answer);
}

/** Whether `given` is the MAC of `answer` to the request that carried `nonce`, compared in constant time. */
export function isHookAnswerMac(key: string, nonce: string, answer: Signed, given: string): boolean {
  return sameMac(given, hookAnswerMac(key, nonce, answer));
}

function macOf(key: string, label: string, nonce: string, bytes: Signed): string {
  const digest = createHash('sha256').update(bytes).digest();
  return createHmac('sha256', key).update(label).update(nonce).update(digest).digest('base64url');
}

/** Compares the two through their hashes, so the time taken tells nothing, whatever the given value's length. */
function sameMac(given: string, wanted: string): boolean {
  return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(wanted).digest());
}
