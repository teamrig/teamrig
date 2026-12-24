import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { signEnvelope, type Envelope, type UnsignedEnvelope } from './envelope.ts';
import { homeId, privateKeyFromSeed, rawPublicKey } from './keys.ts';
import { CLOCK_SKEW_MS, MAIL_LIFE_MS, receiverRefusal, type ReceiverState } from './receive.ts';

const senderKey = privateKeyFromSeed(new Uint8Array(32).fill(1));
const senderPublic = rawPublicKey(senderKey);
const receiverPublic = rawPublicKey(privateKeyFromSeed(new Uint8Array(32).fill(2)));
const otherPublic = rawPublicKey(privateKeyFromSeed(new Uint8Array(32).fill(3)));
const epoch = new Uint8Array(8).fill(4);
const now = 1_765_000_600_000n;

const unsigned: UnsignedEnvelope = {
  v: 1,
  from: homeId(senderPublic),
  to: homeId(receiverPublic),
  epoch,
  seq: 5n,
  at: now - 60_000n,
  sealKey: new Uint8Array(16).fill(5),
  ephemeral: new Uint8Array(32).fill(6),
  sealed: new Uint8Array(40).fill(7),
};

function signed(change: Partial<UnsignedEnvelope>): Envelope {
  return signEnvelope(senderKey, { ...unsigned, ...change });
}

function receiver(highWater?: bigint): ReceiverState {
  return { homeId: homeId(receiverPublic), version: 1, now, highWater: () => highWater };
}

describe('receiverRefusal', () => {
  it('takes a signed envelope for this home, of its version, newer than its high-water and within its window', () => {
    assert.equal(receiverRefusal(signed({}), senderPublic, receiver(4n)), undefined);
    assert.equal(receiverRefusal(signed({}), senderPublic, receiver()), undefined);
  });

  it('refuses a key whose home id is not from, and a key of the wrong length', () => {
    assert.equal(receiverRefusal(signed({}), otherPublic, receiver()), 'sender-key');
    assert.equal(receiverRefusal(signed({}), senderPublic.subarray(0, 31), receiver()), 'sender-key');
  });

  it('refuses a signature that does not cover the fields', () => {
    assert.equal(receiverRefusal({ ...signed({}), seq: 6n }, senderPublic, receiver()), 'bad-signature');
  });

  it('refuses mail addressed to another home, though its sender signed it', () => {
    assert.equal(receiverRefusal(signed({ to: homeId(otherPublic) }), senderPublic, receiver()), 'not-for-me');
  });

  it('refuses a version other than the one it announced', () => {
    assert.equal(receiverRefusal(signed({ v: 2 }), senderPublic, receiver()), 'version');
  });

  it('refuses a seq at or below the high-water of its (from, epoch)', () => {
    assert.equal(receiverRefusal(signed({}), senderPublic, receiver(5n)), 'replayed');
    assert.equal(receiverRefusal(signed({}), senderPublic, receiver(9n)), 'replayed');
  });

  it('asks the high-water of the envelope own from and epoch', () => {
    const asked: Array<[Uint8Array, Uint8Array]> = [];
    const state: ReceiverState = {
      ...receiver(),
      highWater: (from, askedEpoch) => {
        asked.push([from, askedEpoch]);
        return undefined;
      },
    };
    receiverRefusal(signed({}), senderPublic, state);
    assert.deepEqual(asked, [[unsigned.from, epoch]]);
  });

  it('refuses at older than the mail life plus skew, and takes it at the edge', () => {
    const edge = now - MAIL_LIFE_MS - CLOCK_SKEW_MS;
    assert.equal(receiverRefusal(signed({ at: edge }), senderPublic, receiver()), undefined);
    assert.equal(receiverRefusal(signed({ at: edge - 1n }), senderPublic, receiver()), 'stale');
  });

  it('refuses at further ahead than the skew, and takes it at the edge', () => {
    assert.equal(receiverRefusal(signed({ at: now + CLOCK_SKEW_MS }), senderPublic, receiver()), undefined);
    assert.equal(receiverRefusal(signed({ at: now + CLOCK_SKEW_MS + 1n }), senderPublic, receiver()), 'future');
  });

  it('checks the signature before any unsigned rule, so a forged to or seq never reaches them', () => {
    const forged = { ...signed({}), to: homeId(otherPublic), seq: 1n };
    assert.equal(receiverRefusal(forged, senderPublic, receiver(5n)), 'bad-signature');
  });
});
