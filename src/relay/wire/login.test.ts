import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodeFields, WireError } from './canonical.ts';
import { privateKeyFromSeed, rawPublicKey } from './keys.ts';
import { LOGIN_LABEL, loginSignedBytes, signLogin, verifyLogin, type LoginStatement } from './login.ts';

const privateKey = privateKeyFromSeed(new Uint8Array(32).fill(3));
const statement: LoginStatement = {
  challenge: new Uint8Array(32).fill(4),
  origin: 'https://relay.example',
  publicKey: rawPublicKey(privateKey),
};

describe('login', () => {
  it('signs the label, the challenge, the origin and the public key, in that order', () => {
    const encoder = new TextEncoder();
    const expected = encodeFields([
      encoder.encode(LOGIN_LABEL),
      statement.challenge,
      encoder.encode(statement.origin),
      statement.publicKey,
    ]);
    assert.deepEqual(loginSignedBytes(statement), expected);
  });

  it('verifies a login signed for this challenge and origin', () => {
    assert.equal(verifyLogin(statement, signLogin(privateKey, statement)), true);
  });

  it('refuses a signature made for another relay', () => {
    const signature = signLogin(privateKey, { ...statement, origin: 'https://other.example' });
    assert.equal(verifyLogin(statement, signature), false);
  });

  it('refuses a signature made for another challenge', () => {
    const signature = signLogin(privateKey, { ...statement, challenge: new Uint8Array(32).fill(5) });
    assert.equal(verifyLogin(statement, signature), false);
  });

  it('refuses another key claiming the signature', () => {
    const other = rawPublicKey(privateKeyFromSeed(new Uint8Array(32).fill(6)));
    assert.equal(verifyLogin({ ...statement, publicKey: other }, signLogin(privateKey, statement)), false);
  });

  it('answers false for a challenge or key of the wrong length, and will not sign one', () => {
    const signature = signLogin(privateKey, statement);
    assert.equal(verifyLogin({ ...statement, challenge: new Uint8Array(31) }, signature), false);
    assert.equal(verifyLogin({ ...statement, publicKey: new Uint8Array(33) }, signature), false);
    assert.throws(() => loginSignedBytes({ ...statement, challenge: new Uint8Array(33) }), WireError);
  });
});
