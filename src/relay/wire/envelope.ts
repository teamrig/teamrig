// The envelope of src/relay/contract/protocol.md: ten canonical fields, the first eight its clear header. The relay decodes it to
// read v, from, to, epoch and seq, and never verifies the signature; the receiving home verifies it before it opens
// anything.

import type { KeyObject } from 'node:crypto';
import { encodeFields, FieldReader, readU16, readU64, requireLength, u16, u64 } from './canonical.ts';
import { ED25519_KEY_BYTES, ED25519_SIGNATURE_BYTES, HOME_ID_BYTES, signBytes, verifyBytes } from './keys.ts';

export const ENVELOPE_LABEL = 'teamrig relay v1 envelope';
export const EPOCH_BYTES = 8;
export const SEAL_KEY_BYTES = 16;
export const EPHEMERAL_BYTES = 32;
export const SEALED_MAX_BYTES = 65_536;

export type UnsignedEnvelope = {
  readonly v: number;
  readonly from: Uint8Array;
  readonly to: Uint8Array;
  readonly epoch: Uint8Array;
  readonly seq: bigint;
  readonly at: bigint;
  readonly sealKey: Uint8Array;
  readonly ephemeral: Uint8Array;
  readonly sealed: Uint8Array;
};

export type Envelope = UnsignedEnvelope & { readonly signature: Uint8Array };

function signedFields(envelope: UnsignedEnvelope): Uint8Array[] {
  requireLength('from', envelope.from, HOME_ID_BYTES);
  requireLength('to', envelope.to, HOME_ID_BYTES);
  requireLength('epoch', envelope.epoch, EPOCH_BYTES);
  requireLength('sealKey', envelope.sealKey, SEAL_KEY_BYTES);
  requireLength('ephemeral', envelope.ephemeral, EPHEMERAL_BYTES);
  if (envelope.sealed.length < 1 || envelope.sealed.length > SEALED_MAX_BYTES) {
    throw new RangeError(`sealed: ${envelope.sealed.length} bytes, allowed 1 to ${SEALED_MAX_BYTES}`);
  }
  return [
    u16(envelope.v),
    envelope.from,
    envelope.to,
    envelope.epoch,
    u64(envelope.seq),
    u64(envelope.at),
    envelope.sealKey,
    envelope.ephemeral,
    envelope.sealed,
  ];
}

export function envelopeSignedBytes(envelope: UnsignedEnvelope): Uint8Array {
  return encodeFields([new TextEncoder().encode(ENVELOPE_LABEL), ...signedFields(envelope)]);
}

export function signEnvelope(privateKey: KeyObject, envelope: UnsignedEnvelope): Envelope {
  return { ...envelope, signature: signBytes(privateKey, envelopeSignedBytes(envelope)) };
}

export function encodeEnvelope(envelope: Envelope): Uint8Array {
  requireLength('signature', envelope.signature, ED25519_SIGNATURE_BYTES);
  return encodeFields([...signedFields(envelope), envelope.signature]);
}

/** Reads an envelope's fields, held to the contract's lengths; throws WireError on anything else. */
export function decodeEnvelope(bytes: Uint8Array): Envelope {
  const reader = new FieldReader(bytes);
  const v = readU16(reader.field('v', 2, 2));
  const from = reader.field('from', HOME_ID_BYTES, HOME_ID_BYTES);
  const to = reader.field('to', HOME_ID_BYTES, HOME_ID_BYTES);
  const epoch = reader.field('epoch', EPOCH_BYTES, EPOCH_BYTES);
  const seq = readU64(reader.field('seq', 8, 8));
  const at = readU64(reader.field('at', 8, 8));
  const sealKey = reader.field('sealKey', SEAL_KEY_BYTES, SEAL_KEY_BYTES);
  const ephemeral = reader.field('ephemeral', EPHEMERAL_BYTES, EPHEMERAL_BYTES);
  const sealed = reader.field('sealed', 1, SEALED_MAX_BYTES);
  const signature = reader.field('signature', ED25519_SIGNATURE_BYTES, ED25519_SIGNATURE_BYTES);
  reader.end();
  return { v, from, to, epoch, seq, at, sealKey, ephemeral, sealed, signature };
}

/** The receiving home's check: the signature is the sender's (whose key it already holds) over fields 1 to 9. */
export function verifyEnvelope(envelope: Envelope, senderPublicKey: Uint8Array): boolean {
  if (senderPublicKey.length !== ED25519_KEY_BYTES) {
    return false;
  }
  return verifyBytes(senderPublicKey, envelopeSignedBytes(envelope), envelope.signature);
}
