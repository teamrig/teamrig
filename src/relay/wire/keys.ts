// A home's identity on the wire: its raw 32-byte Ed25519 public key, and its home id, the SHA-256 of that key; and the
// X25519 keys mail is sealed to. node:crypto reads and writes these keys only as DER, so the fixed DER prefixes below
// wrap and unwrap the raw bytes.

import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

export const ED25519_KEY_BYTES = 32;
export const ED25519_SIGNATURE_BYTES = 64;
export const X25519_KEY_BYTES = 32;
export const HOME_ID_BYTES = 32;

/** One of RFC 8410's curves, whose raw private and public keys are 32 bytes each. */
interface Curve {
  readonly name: string;
  /** The name node:crypto gives a key of this curve. */
  readonly type: string;
  readonly keyBytes: number;
  /** PrivateKeyInfo { version 0, algorithm id, OCTET STRING { OCTET STRING <32 raw bytes> } }, up to the raw bytes. */
  readonly pkcs8: Buffer;
  /** SubjectPublicKeyInfo { algorithm id, BIT STRING <32 raw bytes> }, up to the raw bytes. */
  readonly spki: Buffer;
}

const ED25519: Curve = {
  name: 'Ed25519',
  type: 'ed25519',
  keyBytes: ED25519_KEY_BYTES,
  pkcs8: Buffer.from('302e020100300506032b657004220420', 'hex'),
  spki: Buffer.from('302a300506032b6570032100', 'hex'),
};

const X25519: Curve = {
  name: 'X25519',
  type: 'x25519',
  keyBytes: X25519_KEY_BYTES,
  pkcs8: Buffer.from('302e020100300506032b656e04220420', 'hex'),
  spki: Buffer.from('302a300506032b656e032100', 'hex'),
};

function privateKeyOf(curve: Curve, raw: Uint8Array): KeyObject {
  return createPrivateKey({ key: Buffer.concat([curve.pkcs8, raw]), format: 'der', type: 'pkcs8' });
}

function publicKeyOf(curve: Curve, raw: Uint8Array): KeyObject {
  return createPublicKey({ key: Buffer.concat([curve.spki, raw]), format: 'der', type: 'spki' });
}

function rawPublicKeyOf(curve: Curve, key: KeyObject): Uint8Array {
  if (key.asymmetricKeyType !== curve.type) {
    throw new TypeError(`the key is ${key.asymmetricKeyType ?? key.type}, not ${curve.name}`);
  }
  const publicKey = key.type === 'public' ? key : createPublicKey(key);
  const der = publicKey.export({ format: 'der', type: 'spki' });
  if (der.length !== curve.spki.length + curve.keyBytes || !der.subarray(0, curve.spki.length).equals(curve.spki)) {
    throw new TypeError(`the key is not an ${curve.name} key`);
  }
  return new Uint8Array(der.subarray(curve.spki.length));
}

/** The private key a 32-byte seed makes: the vectors use fixed seeds, so their signatures are the same each run. */
export function privateKeyFromSeed(seed: Uint8Array): KeyObject {
  if (seed.length !== ED25519_KEY_BYTES) {
    throw new RangeError(`an Ed25519 seed is ${ED25519_KEY_BYTES} bytes, not ${seed.length}`);
  }
  return privateKeyOf(ED25519, seed);
}

/** The raw public key of an Ed25519 private or public key object. */
export function rawPublicKey(key: KeyObject): Uint8Array {
  return rawPublicKeyOf(ED25519, key);
}

/** The X25519 private key 32 raw bytes make. Any 32 bytes are one: the curve clamps them itself (RFC 7748, section 5). */
export function x25519PrivateKey(raw: Uint8Array): KeyObject {
  if (raw.length !== X25519_KEY_BYTES) {
    throw new RangeError(`an X25519 private key is ${X25519_KEY_BYTES} bytes, not ${raw.length}`);
  }
  return privateKeyOf(X25519, raw);
}

/** The X25519 public key 32 raw bytes make, to agree a secret with. */
export function x25519PublicKey(raw: Uint8Array): KeyObject {
  if (raw.length !== X25519_KEY_BYTES) {
    throw new RangeError(`an X25519 public key is ${X25519_KEY_BYTES} bytes, not ${raw.length}`);
  }
  return publicKeyOf(X25519, raw);
}

/** The raw public key of an X25519 private or public key object. */
export function rawX25519PublicKey(key: KeyObject): Uint8Array {
  return rawPublicKeyOf(X25519, key);
}

export function homeId(publicKey: Uint8Array): Uint8Array {
  if (publicKey.length !== ED25519_KEY_BYTES) {
    throw new RangeError(`an Ed25519 public key is ${ED25519_KEY_BYTES} bytes, not ${publicKey.length}`);
  }
  return new Uint8Array(createHash('sha256').update(publicKey).digest());
}

export function signBytes(privateKey: KeyObject, data: Uint8Array): Uint8Array {
  return new Uint8Array(sign(null, data, privateKey));
}

/** False for a wrong signature and for bytes that are no Ed25519 key or signature: a verifier never throws on input. */
export function verifyBytes(publicKey: Uint8Array, data: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== ED25519_KEY_BYTES || signature.length !== ED25519_SIGNATURE_BYTES) {
    return false;
  }
  try {
    return verify(null, data, publicKeyOf(ED25519, publicKey), signature);
  } catch {
    return false;
  }
}
