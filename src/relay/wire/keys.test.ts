import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';
import { homeId, privateKeyFromSeed, rawPublicKey, signBytes, verifyBytes } from './keys.ts';

const seed = new Uint8Array(32).fill(1);

describe('keys', () => {
  it('makes the same key from the same seed', () => {
    assert.deepEqual(rawPublicKey(privateKeyFromSeed(seed)), rawPublicKey(privateKeyFromSeed(seed)));
    assert.notDeepEqual(rawPublicKey(privateKeyFromSeed(seed)), rawPublicKey(privateKeyFromSeed(new Uint8Array(32))));
  });

  it('refuses a seed that is not 32 bytes', () => {
    assert.throws(() => privateKeyFromSeed(new Uint8Array(31)), RangeError);
  });

  it('gives the raw 32-byte public key Node exports as the JWK x value', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const x = publicKey.export({ format: 'jwk' }).x;
    assert.equal(Buffer.from(rawPublicKey(publicKey)).toString('base64url'), x);
    assert.equal(Buffer.from(rawPublicKey(privateKey)).toString('base64url'), x);
  });

  it('refuses a key that is not Ed25519', () => {
    const { publicKey, privateKey } = generateKeyPairSync('x25519');
    assert.throws(() => rawPublicKey(publicKey), /the key is x25519, not Ed25519/);
    assert.throws(() => rawPublicKey(privateKey), /the key is x25519, not Ed25519/);
  });

  it('takes the home id as the SHA-256 of the raw public key', () => {
    const key = rawPublicKey(privateKeyFromSeed(seed));
    assert.deepEqual(homeId(key), new Uint8Array(createHash('sha256').update(key).digest()));
    assert.throws(() => homeId(new Uint8Array(33)), RangeError);
  });

  it('verifies its own signature and no other', () => {
    const privateKey = privateKeyFromSeed(seed);
    const publicKey = rawPublicKey(privateKey);
    const data = Uint8Array.of(1, 2, 3);
    const signature = signBytes(privateKey, data);
    assert.equal(verifyBytes(publicKey, data, signature), true);
    assert.equal(verifyBytes(publicKey, Uint8Array.of(1, 2, 4), signature), false);
    const other = rawPublicKey(privateKeyFromSeed(new Uint8Array(32)));
    assert.equal(verifyBytes(other, data, signature), false);
  });

  it('answers false, never throws, for a key or signature of the wrong size', () => {
    const data = Uint8Array.of(1);
    assert.equal(verifyBytes(new Uint8Array(31), data, new Uint8Array(64)), false);
    assert.equal(verifyBytes(new Uint8Array(32), data, new Uint8Array(63)), false);
    assert.equal(verifyBytes(new Uint8Array(32).fill(0xff), data, new Uint8Array(64)), false);
  });
});
