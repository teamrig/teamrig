// A home's identity on the wire: its raw 32-byte Ed25519 public key, and its home id, the SHA-256 of that key.
// node:crypto reads and writes Ed25519 keys only as DER, so the fixed DER prefixes below wrap and unwrap the raw bytes.

import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

export const ED25519_KEY_BYTES = 32;
export const ED25519_SIGNATURE_BYTES = 64;
export const HOME_ID_BYTES = 32;

// RFC 8410: PrivateKeyInfo { version 0, algorithm id-Ed25519, OCTET STRING { OCTET STRING <32-byte seed> } }.
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
// RFC 8410: SubjectPublicKeyInfo { algorithm id-Ed25519, BIT STRING <32-byte key> }.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** The private key a 32-byte seed makes: the vectors use fixed seeds, so their signatures are the same each run. */
export function privateKeyFromSeed(seed: Uint8Array): KeyObject {
  if (seed.length !== ED25519_KEY_BYTES) {
    throw new RangeError(`an Ed25519 seed is ${ED25519_KEY_BYTES} bytes, not ${seed.length}`);
  }
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

/** The raw public key of an Ed25519 private or public key object. */
export function rawPublicKey(key: KeyObject): Uint8Array {
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new TypeError(`the key is ${key.asymmetricKeyType ?? key.type}, not Ed25519`);
  }
  const publicKey = key.type === 'public' ? key : createPublicKey(key);
  const der = publicKey.export({ format: 'der', type: 'spki' });
  if (der.length !== SPKI_PREFIX.length + ED25519_KEY_BYTES || !der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX)) {
    throw new TypeError('the key is not an Ed25519 key');
  }
  return new Uint8Array(der.subarray(SPKI_PREFIX.length));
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
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, publicKey]), format: 'der', type: 'spki' });
    return verify(null, data, key, signature);
  } catch {
    return false;
  }
}
