import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { relayVectors, type VectorRow } from '../../testing/relay-vectors.ts';
import { toBase64url } from './base64url.ts';
import { WireError } from './canonical.ts';
import { decodeEnvelope, encodeEnvelope, envelopeSignedBytes, signEnvelope, verifyEnvelope, type UnsignedEnvelope } from './envelope.ts';
import { homeId, privateKeyFromSeed, rawPublicKey } from './keys.ts';
import { loginSignedBytes, signLogin, verifyLogin, type LoginStatement } from './login.ts';
import { receiverRefusal, type ReceiverState } from './receive.ts';

const vectors = relayVectors();

/** The seed of the vectors' home `name`. */
function seedOf(name: string): Uint8Array {
  const home = vectors.rows('homes').find((row) => row.text('name') === name);
  assert.ok(home, `the vectors name no home ${name}`);
  return home.bytes('seed');
}

function loginOf(row: VectorRow): LoginStatement {
  return { challenge: row.bytes('challenge'), origin: row.text('origin'), publicKey: row.bytes('publicKey') };
}

function decodeRefusal(bytes: Uint8Array): string {
  try {
    decodeEnvelope(bytes);
  } catch (error) {
    if (error instanceof WireError) {
      return error.refusal;
    }
    throw error;
  }
  return 'none';
}

describe('the wire code against the contract vectors, version 1', () => {
  it('makes each home its public key and home id', () => {
    assert.equal(vectors.number('protocol'), 1);
    for (const home of vectors.rows('homes')) {
      const publicKey = rawPublicKey(privateKeyFromSeed(home.bytes('seed')));
      assert.equal(toBase64url(publicKey), home.text('publicKey'));
      assert.equal(toBase64url(homeId(publicKey)), home.text('homeId'));
    }
  });

  it('signs the login byte for byte', () => {
    const login = vectors.row('login');
    const statement = loginOf(login);
    assert.equal(toBase64url(loginSignedBytes(statement)), login.text('signedBytes'));
    assert.equal(toBase64url(signLogin(privateKeyFromSeed(seedOf('a')), statement)), login.text('signature'));
    assert.equal(verifyLogin(statement, login.bytes('signature')), true);
  });

  for (const row of vectors.rows('loginRefusals')) {
    it(`refuses a login ${row.text('name')}`, () => {
      assert.equal(verifyLogin(loginOf(row), row.bytes('signature')), false);
    });
  }

  it('signs, writes and reads the envelope byte for byte', () => {
    const row = vectors.row('envelope');
    const unsigned: UnsignedEnvelope = {
      v: row.number('v'),
      from: row.bytes('from'),
      to: row.bytes('to'),
      epoch: row.bytes('epoch'),
      seq: row.integer('seq'),
      at: row.integer('at'),
      sealKey: row.bytes('sealKey'),
      ephemeral: row.bytes('ephemeral'),
      sealed: row.bytes('sealed'),
    };
    const envelope = signEnvelope(privateKeyFromSeed(seedOf('a')), unsigned);
    assert.equal(toBase64url(envelopeSignedBytes(unsigned)), row.text('signedBytes'));
    assert.equal(toBase64url(envelope.signature), row.text('signature'));
    assert.equal(toBase64url(encodeEnvelope(envelope)), row.text('bytes'));
    assert.deepEqual(decodeEnvelope(row.bytes('bytes')), envelope);
  });

  for (const row of vectors.rows('envelopeRefusals')) {
    it(`refuses to read an envelope with ${row.text('name')}`, () => {
      assert.equal(decodeRefusal(row.bytes('bytes')), row.text('refusal'));
    });
  }

  for (const row of vectors.rows('signatureRefusals')) {
    it(`refuses the signature of an envelope: ${row.text('name')}`, () => {
      assert.equal(verifyEnvelope(decodeEnvelope(row.bytes('bytes')), row.bytes('senderPublicKey')), false);
    });
  }

  for (const row of vectors.rows('receiverCases')) {
    const refusal = row.textOrNull('refusal');
    it(`${refusal === null ? 'takes' : `refuses as ${refusal}`}: ${row.text('name')}`, () => {
      const receiver = vectors.row('receiver');
      const mark = receiver.row('highWater');
      const state: ReceiverState = {
        homeId: receiver.bytes('homeId'),
        version: receiver.number('version'),
        now: receiver.integer('now'),
        highWater: (from, epoch) =>
          toBase64url(from) === mark.text('from') && toBase64url(epoch) === mark.text('epoch') ? mark.integer('seq') : undefined,
      };
      assert.equal(receiverRefusal(decodeEnvelope(row.bytes('bytes')), row.bytes('senderPublicKey'), state) ?? null, refusal);
    });
  }
});
