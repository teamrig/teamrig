import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The signatures two teamrig processes of one user put on what they send each other over 127.0.0.1, so no key crosses
 * the wire. Each MAC is HMAC-SHA256(key, label || nonce || sha256(bytes)), base64url. The label tells one use of a key
 * from another (a request from its answer), so a party that saw one MAC can never hand it back as the other; the
 * digest has a fixed length at the end, so no two nonce and byte pairs give the same input.
 */

/** A nonce or MAC as the wire carries it: base64url, long enough to be fresh, short enough to read in one look. */
const WIRE_VALUE = /^[A-Za-z0-9_-]{16,128}$/;

/** What one MAC is taken over. */
export type Signed = string | Uint8Array;

/** Whether `value` has the shape of a nonce or MAC on the wire; it says nothing of whether the MAC is right. */
export function isWireValue(value: string | undefined): value is string {
  return value !== undefined && WIRE_VALUE.test(value);
}

/** The MAC of `bytes` sent under `nonce`, for the one use `label` names. */
export function labelledMac(key: string, label: string, nonce: string, bytes: Signed): string {
  const digest = createHash('sha256').update(bytes).digest();
  return createHmac('sha256', key).update(label).update(nonce).update(digest).digest('base64url');
}

/** Compares the two through their hashes, so the time taken tells nothing, whatever the given value's length. */
export function sameMac(given: string, wanted: string): boolean {
  return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(wanted).digest());
}
