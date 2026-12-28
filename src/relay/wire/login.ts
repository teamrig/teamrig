// The bytes a home signs to log in (src/relay/contract/protocol.md, Log in): the login label, the relay's challenge, the relay's
// origin as the client dialed it and the home's public key. The origin binds a signature to one relay, and the label
// keeps a login signature from verifying as an envelope's.

import type { KeyObject } from 'node:crypto';
import { encodeFields, requireLength } from './canonical.ts';
import { ED25519_KEY_BYTES, signBytes, verifyBytes } from './keys.ts';

export const LOGIN_LABEL = 'teamrig relay v1 login';
export const CHALLENGE_BYTES = 32;

export type LoginStatement = {
  readonly challenge: Uint8Array;
  readonly origin: string;
  readonly publicKey: Uint8Array;
};

export function loginSignedBytes(statement: LoginStatement): Uint8Array {
  requireLength('challenge', statement.challenge, CHALLENGE_BYTES);
  requireLength('publicKey', statement.publicKey, ED25519_KEY_BYTES);
  const encoder = new TextEncoder();
  return encodeFields([
    encoder.encode(LOGIN_LABEL),
    statement.challenge,
    encoder.encode(statement.origin),
    statement.publicKey,
  ]);
}

export function signLogin(privateKey: KeyObject, statement: LoginStatement): Uint8Array {
  return signBytes(privateKey, loginSignedBytes(statement));
}

/** True only when `signature` is the home's over this challenge and origin; a malformed statement is false too. */
export function verifyLogin(statement: LoginStatement, signature: Uint8Array): boolean {
  if (statement.challenge.length !== CHALLENGE_BYTES || statement.publicKey.length !== ED25519_KEY_BYTES) {
    return false;
  }
  return verifyBytes(statement.publicKey, loginSignedBytes(statement), signature);
}
