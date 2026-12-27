import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { SignedPeers, type SignedPeersDeps } from './peers.ts';
import type { Peer } from './ports.ts';
import { toBase64url } from './wire/base64url.ts';
import { homeId, privateKeyFromSeed, rawPublicKey } from './wire/keys.ts';

const KIT = '/me/kit';
const PEERS_JSON = `${KIT}/relay/peers.json`;

function homeOf(fill: number): SignedPeersDeps['home'] {
  const privateKey = privateKeyFromSeed(new Uint8Array(32).fill(fill));
  return { privateKey, publicKey: rawPublicKey(privateKey) };
}

function peer(fill: number, label: string, over: Partial<Peer> = {}): Peer {
  const signingKey = homeOf(fill).publicKey;
  const sealKey = { id: new Uint8Array(16).fill(fill), publicKey: new Uint8Array(32).fill(fill) };
  return { homeId: homeId(signingKey), label, signingKey, sealKey, version: 1, ...over };
}

const laptop = peer(2, 'laptop');
const desktop = peer(3, 'desktop');

function setUp() {
  const files = new MemoryFiles();
  const lock = new InlineMutex();
  const deps: SignedPeersDeps = { files, kitHome: KIT, home: homeOf(1), lock };
  return { files, lock, deps, peers: new SignedPeers(deps) };
}

describe('SignedPeers', () => {
  it('has no peers before the first is saved, and writes nothing to say so', async () => {
    const { peers, files } = setUp();
    assert.deepEqual(await peers.read(), { kind: 'trusted', peers: [] });
    assert.equal(await peers.find(laptop.homeId), undefined);
    assert.equal(await peers.remove(laptop.homeId), false);
    assert.deepEqual(files.paths(), []);
  });

  it('keeps every field of its peers over a restart, each change under the lock', async () => {
    const { peers, deps, lock } = setUp();
    await peers.save(laptop);
    await peers.save(desktop);
    assert.equal(lock.runs, 2);
    const again = new SignedPeers(deps);
    assert.deepEqual(await again.list(), [laptop, desktop]);
    assert.deepEqual(await again.find(Uint8Array.from(desktop.homeId)), desktop);
  });

  it('replaces a peer saved again in its place, and removes it once', async () => {
    const { peers } = setUp();
    await peers.save(laptop);
    await peers.save(desktop);
    await peers.save(peer(2, 'old laptop'));
    assert.deepEqual((await peers.list()).map(({ label }) => label), ['old laptop', 'desktop']);
    assert.equal(await peers.remove(laptop.homeId), true);
    assert.equal(await peers.remove(laptop.homeId), false);
    assert.deepEqual(await peers.list(), [desktop]);
  });

  it('trusts no list with any field edited, and says so', async () => {
    const other = peer(4, 'other');
    const edits: readonly (readonly [string, string])[] = [
      [toBase64url(laptop.homeId), toBase64url(other.homeId)],
      [toBase64url(laptop.signingKey), toBase64url(other.signingKey)],
      [toBase64url(laptop.sealKey.id), toBase64url(other.sealKey.id)],
      [toBase64url(laptop.sealKey.publicKey), toBase64url(other.sealKey.publicKey)],
      ['"laptop"', '"other"'],
      ['"version": 1', '"version": 2'],
      ['"version": 1', '"version": 65536'],
      ['"version": 1', '"version": "1"'],
      ['"sealKey"', '"noKey"'],
      ['"peers": [', '"peers": ["laptop",'],
      ['"peers"', '"nobody"'],
      ['"signature"', '"unsigned"'],
    ];
    for (const [from, to] of edits) {
      const { peers, files } = setUp();
      await peers.save(laptop);
      const text = files.get(PEERS_JSON) ?? '';
      assert.ok(text.includes(from), from);
      await files.write(PEERS_JSON, text.replace(from, to));
      assert.deepEqual(await peers.read(), { kind: 'untrusted' }, `${from} to ${to}`);
      assert.deepEqual(await peers.list(), []);
    }
  });

  it("drops another home's list, and starts its own over it", async () => {
    const { peers, deps } = setUp();
    await peers.save(laptop);
    const next = new SignedPeers({ ...deps, home: homeOf(9) });
    assert.deepEqual(await next.read(), { kind: 'untrusted' });
    await next.save(desktop);
    assert.deepEqual(await next.read(), { kind: 'trusted', peers: [desktop] });
  });

  it("refuses a peer whose id is not its key's hash, or whose seal key has a wrong length", async () => {
    const { peers, files } = setUp();
    await assert.rejects(peers.save({ ...laptop, homeId: desktop.homeId }), /not the hash of its signing key/);
    await assert.rejects(peers.save(peer(2, 'laptop', { sealKey: { ...laptop.sealKey, id: new Uint8Array(8) } })), /seal key id: 8 bytes/);
    await assert.rejects(peers.save(peer(2, 'laptop', { sealKey: { ...laptop.sealKey, publicKey: new Uint8Array(8) } })), /seal key: 8 bytes/);
    assert.deepEqual(files.paths(), []);
  });

  it('throws over a file it cannot read or a newer teamrig wrote, and leaves it alone', async () => {
    for (const [text, problem] of [['{"format":2}', /peers\.json was written by a newer teamrig/], ['{', /peers\.json cannot be read: it holds no JSON/]] as const) {
      const { peers, files } = setUp();
      await files.write(PEERS_JSON, text);
      await assert.rejects(peers.list(), problem);
      await assert.rejects(peers.save(laptop), problem);
      await assert.rejects(peers.remove(laptop.homeId), problem);
      assert.equal(files.get(PEERS_JSON), text);
    }
  });
});
