import assert from 'node:assert/strict';
import { diffieHellman, generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';
import { privateKeyFromSeed, rawX25519PublicKey, x25519PrivateKey, x25519PublicKey } from './keys.ts';

const hex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));

// RFC 7748, section 6.1.
const ALICE = {
  privateKey: hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'),
  publicKey: hex('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a'),
};
const BOB = {
  privateKey: hex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb'),
  publicKey: hex('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f'),
};
const SHARED = hex('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');

describe('X25519 keys', () => {
  it('makes the public keys of RFC 7748 section 6.1 from its private keys', () => {
    assert.deepEqual(rawX25519PublicKey(x25519PrivateKey(ALICE.privateKey)), ALICE.publicKey);
    assert.deepEqual(rawX25519PublicKey(x25519PrivateKey(BOB.privateKey)), BOB.publicKey);
  });

  it("agrees on the RFC's shared secret from either side", () => {
    const agree = (privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array =>
      new Uint8Array(diffieHellman({ privateKey: x25519PrivateKey(privateKey), publicKey: x25519PublicKey(publicKey) }));
    assert.deepEqual(agree(ALICE.privateKey, BOB.publicKey), SHARED);
    assert.deepEqual(agree(BOB.privateKey, ALICE.publicKey), SHARED);
  });

  it('reads back the raw bytes of a public key', () => {
    assert.deepEqual(rawX25519PublicKey(x25519PublicKey(BOB.publicKey)), BOB.publicKey);
  });

  it('refuses raw keys that are not 32 bytes', () => {
    assert.throws(() => x25519PrivateKey(new Uint8Array(31)), /an X25519 private key is 32 bytes, not 31/);
    assert.throws(() => x25519PublicKey(new Uint8Array(33)), /an X25519 public key is 32 bytes, not 33/);
  });

  it('refuses a key of another curve', () => {
    assert.throws(() => rawX25519PublicKey(privateKeyFromSeed(new Uint8Array(32))), /the key is ed25519, not X25519/);
    assert.throws(() => rawX25519PublicKey(generateKeyPairSync('x448').publicKey), /the key is x448, not X25519/);
  });
});
