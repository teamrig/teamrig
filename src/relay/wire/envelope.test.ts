import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodeFields, WireError } from './canonical.ts';
import {
  decodeEnvelope,
  encodeEnvelope,
  ENVELOPE_LABEL,
  envelopeSignedBytes,
  SEALED_MAX_BYTES,
  signEnvelope,
  verifyEnvelope,
  type UnsignedEnvelope,
} from './envelope.ts';
import { homeId, privateKeyFromSeed, rawPublicKey, signBytes } from './keys.ts';
import { LOGIN_LABEL } from './login.ts';

const senderKey = privateKeyFromSeed(new Uint8Array(32).fill(7));
const senderPublic = rawPublicKey(senderKey);
const unsigned: UnsignedEnvelope = {
  v: 1,
  from: homeId(senderPublic),
  to: homeId(rawPublicKey(privateKeyFromSeed(new Uint8Array(32).fill(8)))),
  epoch: new Uint8Array(8).fill(9),
  seq: 42n,
  at: 1_765_000_000_000n,
  sealKey: new Uint8Array(16).fill(10),
  ephemeral: new Uint8Array(32).fill(11),
  sealed: new Uint8Array(100).fill(12),
};

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof WireError) {
      return error.refusal;
    }
    throw error;
  }
  return 'none';
}

describe('envelope', () => {
  it('encodes ten fields and decodes them back', () => {
    const envelope = signEnvelope(senderKey, unsigned);
    assert.deepEqual(decodeEnvelope(encodeEnvelope(envelope)), envelope);
  });

  it('signs the envelope label and fields 1 to 9', () => {
    const encoded = encodeEnvelope(signEnvelope(senderKey, unsigned));
    const signed = envelopeSignedBytes(unsigned);
    const label = encodeFields([new TextEncoder().encode(ENVELOPE_LABEL)]);
    assert.deepEqual(signed.subarray(0, label.length), label);
    // Fields 1 to 9 are the envelope's bytes without the last field (4-byte length, 64-byte signature).
    assert.deepEqual(signed.subarray(label.length), encoded.subarray(0, encoded.length - 68));
  });

  it('verifies with the sender key and refuses any changed field', () => {
    const envelope = signEnvelope(senderKey, unsigned);
    assert.equal(verifyEnvelope(envelope, senderPublic), true);
    assert.equal(verifyEnvelope({ ...envelope, seq: 43n }, senderPublic), false);
    assert.equal(verifyEnvelope({ ...envelope, to: envelope.from }, senderPublic), false);
    const other = rawPublicKey(privateKeyFromSeed(new Uint8Array(32).fill(13)));
    assert.equal(verifyEnvelope(envelope, other), false);
    assert.equal(verifyEnvelope(envelope, new Uint8Array(31)), false);
  });

  it('keeps a login signature from verifying as an envelope', () => {
    // The same fields 1 to 9, signed under the login label instead of the envelope's.
    const envelopeLabel = encodeFields([new TextEncoder().encode(ENVELOPE_LABEL)]);
    const fields = envelopeSignedBytes(unsigned).subarray(envelopeLabel.length);
    const underLogin = Uint8Array.of(...encodeFields([new TextEncoder().encode(LOGIN_LABEL)]), ...fields);
    const envelope = { ...unsigned, signature: signBytes(senderKey, underLogin) };
    assert.equal(verifyEnvelope(envelope, senderPublic), false);
  });

  it('refuses to encode a field of the wrong length', () => {
    assert.equal(refusal(() => envelopeSignedBytes({ ...unsigned, from: new Uint8Array(31) })), 'length');
    assert.throws(() => envelopeSignedBytes({ ...unsigned, sealed: new Uint8Array(0) }), RangeError);
    assert.throws(() => envelopeSignedBytes({ ...unsigned, sealed: new Uint8Array(SEALED_MAX_BYTES + 1) }), RangeError);
  });

  it('refuses to decode a cut envelope, trailing bytes or a wrong fixed length', () => {
    const encoded = encodeEnvelope(signEnvelope(senderKey, unsigned));
    assert.equal(refusal(() => decodeEnvelope(encoded.subarray(0, encoded.length - 1))), 'truncated');
    assert.equal(refusal(() => decodeEnvelope(Uint8Array.of(...encoded, 0))), 'trailing');
    const shortFrom = Uint8Array.from(encoded);
    shortFrom[9] = 31; // the last byte of from's length, after v's 4 + 2 bytes and from's first three length bytes
    assert.equal(refusal(() => decodeEnvelope(shortFrom)), 'length');
  });

  it('takes the largest sealed body and no larger', () => {
    const largest = signEnvelope(senderKey, { ...unsigned, sealed: new Uint8Array(SEALED_MAX_BYTES) });
    assert.equal(decodeEnvelope(encodeEnvelope(largest)).sealed.length, SEALED_MAX_BYTES);
  });
});
