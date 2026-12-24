import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Peer, SealHeader, SealKey } from '../relay/ports.ts';
import { FakeCounters, FakePeers, FakeSeal } from './fake-relay-home.ts';

const laptop = new Uint8Array(32).fill(1);
const desktop = new Uint8Array(32).fill(2);

function sealKey(fill: number): SealKey {
  return { id: new Uint8Array(16).fill(fill), publicKey: new Uint8Array(32).fill(fill) };
}

function peer(homeId: Uint8Array, label: string): Peer {
  return { homeId, label, signingKey: new Uint8Array(32), sealKey: sealKey(3), version: 1 };
}

describe('FakePeers', () => {
  it('finds a saved peer by its id, from other bytes of the same value', async () => {
    const peers = new FakePeers();
    await peers.save(peer(laptop, 'laptop'));
    assert.equal((await peers.find(Uint8Array.from(laptop)))?.label, 'laptop');
    assert.equal(await peers.find(desktop), undefined);
  });

  it('replaces a peer saved again and removes it once', async () => {
    const peers = new FakePeers();
    await peers.save(peer(laptop, 'laptop'));
    await peers.save(peer(laptop, 'old laptop'));
    assert.deepEqual((await peers.list()).map((saved) => saved.label), ['old laptop']);
    assert.equal(await peers.remove(laptop), true);
    assert.equal(await peers.remove(laptop), false);
  });
});

describe('FakeCounters', () => {
  it('counts each recipient on its own, never giving a seq twice', async () => {
    const counters = new FakeCounters();
    const seqs = [await counters.next(laptop), await counters.next(laptop), await counters.next(desktop)].map((position) => position.seq);
    assert.deepEqual(seqs, [1n, 2n, 1n]);
  });

  it('starts another epoch when it is made anew', async () => {
    assert.notDeepEqual((await new FakeCounters().next(laptop)).epoch, (await new FakeCounters().next(laptop)).epoch);
  });

  it('keeps a mark per sender and epoch that only rises', async () => {
    const counters = new FakeCounters();
    const epoch = new Uint8Array(8).fill(4);
    assert.equal(await counters.highWater(laptop, epoch), undefined);
    await counters.raise(laptop, { epoch, seq: 5n });
    await counters.raise(laptop, { epoch, seq: 3n });
    assert.equal(await counters.highWater(laptop, epoch), 5n);
    assert.equal(await counters.highWater(laptop, new Uint8Array(8)), undefined);
    assert.equal(await counters.highWater(desktop, epoch), undefined);
  });
});

describe('FakeSeal', () => {
  const header: SealHeader = { v: 1, from: laptop, to: desktop, epoch: new Uint8Array(8), seq: 1n, at: 2n };
  const body = Uint8Array.of(1, 2, 3);

  async function sealedTo(key: SealKey) {
    return { ...header, ...(await new FakeSeal([]).seal(body, key, header)), signature: new Uint8Array(64) };
  }

  it('opens what was sealed to a key it holds', async () => {
    assert.deepEqual(await new FakeSeal([sealKey(5)]).open(await sealedTo(sealKey(5))), { kind: 'opened', body });
  });

  it('refuses a key it does not hold as stale', async () => {
    assert.deepEqual(await new FakeSeal([sealKey(6)]).open(await sealedTo(sealKey(5))), { kind: 'refused', code: 'stale-key' });
  });

  it('refuses a changed header, a changed ephemeral key and a cut body', async () => {
    const envelope = await sealedTo(sealKey(5));
    const seal = new FakeSeal([sealKey(5)]);
    const broken = { kind: 'refused', code: 'decrypt' };
    assert.deepEqual(await seal.open({ ...envelope, seq: 2n }), broken);
    assert.deepEqual(await seal.open({ ...envelope, ephemeral: new Uint8Array(32) }), broken);
    assert.deepEqual(await seal.open({ ...envelope, sealed: envelope.sealed.subarray(0, 20) }), broken);
  });
});
