// The receiving home's rules of src/relay/contract/protocol.md (Receiving an envelope): what a home refuses after the relay
// hands it an envelope. The relay checks none of this, and could re-deliver, hold back or replay mail, so every rule
// here is the home's own, judged on its own clock, never on the relay's teamrig-relay-time.

import { verifyEnvelope, type Envelope } from './envelope.ts';
import { ED25519_KEY_BYTES, homeId } from './keys.ts';

/** The longest a relay keeps mail: 7 days. */
export const MAIL_LIFE_MS = 7n * 24n * 60n * 60n * 1000n;
/** How far two homes' clocks may differ: 10 minutes. */
export const CLOCK_SKEW_MS = 10n * 60n * 1000n;

/** Why a receiving home refused an envelope; each is dropped unread, its sealed body never opened. */
export type ReceiverRefusal = 'sender-key' | 'bad-signature' | 'not-for-me' | 'version' | 'replayed' | 'stale' | 'future';

export type ReceiverState = {
  /** The receiving home's own id. */
  readonly homeId: Uint8Array;
  /** The envelope version this home announced to the sender. */
  readonly version: number;
  /** The home's own clock, in ms since 1970-01-01 UTC. */
  readonly now: bigint;
  /** The highest seq taken from (`from`, `epoch`), or undefined when none was. */
  readonly highWater: (from: Uint8Array, epoch: Uint8Array) => bigint | undefined;
};

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/**
 * The first rule the envelope breaks, in the contract's order, or undefined when the home takes it. The signature is
 * checked first, against the key whose home id is `from`, so no unsigned field is ever trusted. The check only reads
 * the high-water seq for (`from`, `epoch`): once it takes the envelope, the home raises that mark to the envelope's
 * seq itself, since the home keeps the mark (contract rule 4).
 */
export function receiverRefusal(envelope: Envelope, senderPublicKey: Uint8Array, state: ReceiverState): ReceiverRefusal | undefined {
  if (senderPublicKey.length !== ED25519_KEY_BYTES || !sameBytes(homeId(senderPublicKey), envelope.from)) {
    return 'sender-key';
  }
  if (!verifyEnvelope(envelope, senderPublicKey)) {
    return 'bad-signature';
  }
  if (!sameBytes(envelope.to, state.homeId)) {
    return 'not-for-me';
  }
  if (envelope.v !== state.version) {
    return 'version';
  }
  const highWater = state.highWater(envelope.from, envelope.epoch);
  if (highWater !== undefined && envelope.seq <= highWater) {
    return 'replayed';
  }
  if (envelope.at < state.now - MAIL_LIFE_MS - CLOCK_SKEW_MS) {
    return 'stale';
  }
  if (envelope.at > state.now + CLOCK_SKEW_MS) {
    return 'future';
  }
  return undefined;
}
