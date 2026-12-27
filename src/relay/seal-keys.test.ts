import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { relayKeyNames } from './key-names.ts';
import type { SealKey } from './ports.ts';
import { sealKeyId, SealKeyStore, type SealKeysDeps } from './seal-keys.ts';
import { toBase64url } from './wire/base64url.ts';
import { rawX25519PublicKey } from './wire/keys.ts';

const KIT = '/me/kit';
const KEYS_JSON = `${KIT}/relay/seal-keys.json`;
const DAY = 24 * 60 * 60 * 1000;
const HOME = new Uint8Array(32).fill(1);
const ANN = new Uint8Array(32).fill(2);
const BEN = new Uint8Array(32).fill(3);

async function setUp(over: Partial<SealKeysDeps> = {}) {
  const files = new MemoryFiles();
  await files.makeFolder(KIT);
  const credentials = new FakeCredentials();
  const lock = new InlineMutex();
  const clock = new FakeClock('2026-12-01T00:00:00Z');
  const deps: SealKeysDeps = {
    files, kitHome: KIT, homeId: HOME, credentials, lock, clock, random: (bytes) => new Uint8Array(randomBytes(bytes)), ...over,
  };
  const names = await relayKeyNames(files, KIT);
  return { files, credentials, lock, clock, deps, nameOf: (key: SealKey) => names.seal(key.id), store: new SealKeyStore(deps) };
}

/** The current key after an upkeep that met no problem. */
async function kept(store: SealKeyStore, peers: readonly Uint8Array[] = []): Promise<SealKey> {
  const { current, problems } = await store.upkeep(peers);
  assert.deepEqual(problems, []);
  return current ?? assert.fail('this home has no seal key');
}

const kindOf = async (store: SealKeyStore, key: SealKey): Promise<string> => (await store.find(key.id)).kind;

describe('SealKeyStore', () => {
  it('makes a key under the lock, named by the start of its hash, and finds its private half after a restart', async () => {
    const { store, deps, lock } = await setUp();
    const key = await kept(store);
    assert.equal(lock.runs, 1);
    assert.deepEqual(key.id, new Uint8Array(createHash('sha256').update(key.publicKey).digest()).slice(0, 16));
    const found = await new SealKeyStore(deps).find(key.id);
    assert.deepEqual(found.kind === 'held' && rawX25519PublicKey(found.privateKey), key.publicKey);
  });

  it('writes the private key to no file', async () => {
    const secret = new Uint8Array(32).fill(7);
    const { store, files } = await setUp({ random: () => secret });
    await kept(store);
    assert.deepEqual(files.paths(), [KEYS_JSON]);
    const text = files.get(KEYS_JSON) ?? '';
    for (const spelling of [toBase64url(secret), Buffer.from(secret).toString('hex'), Buffer.from(secret).toString('base64')]) {
      assert.equal(text.includes(spelling), false);
    }
  });

  it('keeps the key for a week, writing nothing, then makes the next and still holds the first', async () => {
    const { store, files, clock } = await setUp();
    const first = await kept(store, [ANN]);
    const text = files.get(KEYS_JSON);
    clock.advance(7 * DAY - 1);
    assert.deepEqual(await kept(store, [ANN]), first);
    assert.equal(files.get(KEYS_JSON), text);
    clock.advance(1);
    const second = await kept(store, [ANN]);
    assert.notDeepEqual(second.id, first.id);
    assert.equal(await kindOf(store, first), 'held');
  });

  it('makes a new key when the clock was set back past the making of the current one', async () => {
    const { store, clock } = await setUp();
    const first = await kept(store);
    clock.advance(-DAY);
    assert.notDeepEqual((await kept(store)).id, first.id);
  });

  it('holds a replaced key until every peer sealed to a newer one, and a week more', async () => {
    const { store, clock, credentials, nameOf } = await setUp();
    const peers = [ANN, BEN];
    const first = await kept(store, peers);
    clock.advance(7 * DAY);
    const second = await kept(store, peers);
    await store.sealedTo(ANN, second.id);
    await store.sealedTo(BEN, first.id);
    clock.advance(DAY);
    await kept(store, peers);
    clock.advance(5 * DAY);
    await store.sealedTo(BEN, second.id);
    await kept(store, peers);
    clock.advance(7 * DAY - 1);
    await kept(store, peers);
    assert.equal(await kindOf(store, first), 'held');
    clock.advance(1);
    await kept(store, peers);
    assert.equal(await kindOf(store, first), 'unknown');
    assert.deepEqual(credentials.removes, [nameOf(first)]);
  });

  it('no longer waits for a peer that was revoked', async () => {
    const { store, clock } = await setUp();
    const first = await kept(store, [ANN, BEN]);
    clock.advance(7 * DAY);
    const second = await kept(store, [ANN, BEN]);
    await store.sealedTo(ANN, second.id);
    await kept(store, [ANN]);
    clock.advance(7 * DAY);
    await kept(store, [ANN]);
    assert.equal(await kindOf(store, first), 'unknown');
  });

  it("does not take a peer back when mail sealed to an older key arrives late, nor count a key it doesn't know", async () => {
    const { store, files, clock } = await setUp();
    const first = await kept(store, [ANN]);
    clock.advance(7 * DAY);
    const second = await kept(store, [ANN]);
    await store.sealedTo(ANN, second.id);
    const text = files.get(KEYS_JSON);
    await store.sealedTo(ANN, first.id);
    await store.sealedTo(BEN, new Uint8Array(16));
    assert.equal(files.get(KEYS_JSON), text);
  });

  it('replaces a current key that is gone from the store, or whose public half was edited in the file', async () => {
    const gone = await setUp();
    const lost = await kept(gone.store);
    await gone.credentials.remove(gone.nameOf(lost));
    assert.equal(await kindOf(gone.store, lost), 'unknown');
    assert.notDeepEqual((await kept(gone.store)).id, lost.id);

    const edited = await setUp();
    const mine = await kept(edited.store);
    const theirs = new Uint8Array(32).fill(9);
    await edited.files.write(KEYS_JSON, (edited.files.get(KEYS_JSON) ?? '').replace(toBase64url(mine.publicKey), toBase64url(theirs)));
    assert.notDeepEqual((await kept(edited.store)).publicKey, theirs);
  });

  it('changes nothing while the store cannot be read, and says why', async () => {
    const { store, files, credentials, clock, nameOf } = await setUp();
    const key = await kept(store);
    const text = files.get(KEYS_JSON);
    credentials.failsOn(nameOf(key), 'the keyring is locked');
    clock.advance(7 * DAY);
    assert.deepEqual(await store.upkeep([]), { current: undefined, problems: ['the keyring is locked'] });
    assert.deepEqual(await store.find(key.id), { kind: 'failed', reason: 'the keyring is locked' });
    assert.equal(files.get(KEYS_JSON), text);
  });

  it('goes on with the old key when the store does not take the new one', async () => {
    const secrets = [new Uint8Array(32).fill(7), new Uint8Array(32).fill(8)];
    const { store, credentials, clock, deps } = await setUp({ random: () => secrets.shift() ?? assert.fail('a third key was made') });
    const first = await kept(store);
    const twin = await setUp({ random: () => new Uint8Array(32).fill(8) });
    credentials.writeFailsOn(twin.nameOf(await kept(twin.store)), 'the store is full');
    clock.advance(7 * DAY);
    const { current, problems } = await new SealKeyStore(deps).upkeep([]);
    assert.deepEqual(current, first);
    assert.deepEqual(problems, ['no new seal key could be saved: the store is full']);
  });

  it('takes a new key out of the store again when the file cannot be written, and goes on with the old one', async () => {
    const { store, files, credentials, clock, deps } = await setUp();
    const first = await kept(store);
    clock.advance(7 * DAY);
    const full = {
      read: (path: string) => files.read(path),
      realPath: (path: string) => files.realPath(path),
      write: async () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); },
    };
    const { current, problems } = await new SealKeyStore({ ...deps, files: full }).upkeep([]);
    assert.deepEqual(current, first);
    assert.match(problems.join('\n'), /seal-keys\.json could not be written: ENOSPC: no space left/);
    assert.equal(credentials.writes.length, 2);
    assert.deepEqual(credentials.removes, credentials.writes.slice(1));
  });

  it('lists a finished key until the store gives it up, and drops one that is already gone', async () => {
    const { store, files, credentials, clock, nameOf } = await setUp();
    const first = await kept(store);
    clock.advance(7 * DAY);
    await kept(store);
    await kept(store);
    clock.advance(7 * DAY);
    credentials.removeFailsOn(nameOf(first), 'the keyring is locked');
    const { problems } = await store.upkeep([]);
    assert.deepEqual(problems, [`an old seal key stays saved as ${nameOf(first)}: the keyring is locked`]);
    assert.match(files.get(KEYS_JSON) ?? '', new RegExp(toBase64url(first.id)));
    const { deps } = await setUp({ files, clock });
    // A store that no longer holds the key, whose removal of it fails as the real ones do.
    const emptied = new FakeCredentials().removeFailsOn(nameOf(first), 'not found');
    await kept(new SealKeyStore({ ...deps, credentials: emptied }));
    assert.doesNotMatch(files.get(KEYS_JSON) ?? '', new RegExp(toBase64url(first.id)));
  });

  it("starts afresh over a former home's file and clears that home's key from the store", async () => {
    const { store, deps, credentials, nameOf } = await setUp();
    const former = await kept(store);
    const next = new SealKeyStore({ ...deps, homeId: BEN });
    const key = await kept(next);
    assert.notDeepEqual(key.id, former.id);
    assert.equal(await kindOf(next, former), 'unknown');
    assert.deepEqual(credentials.removes, [nameOf(former)]);
  });

  it('leaves alone a file it cannot read or a newer teamrig wrote', async () => {
    const homeId = toBase64url(HOME);
    const key = { number: 1, id: toBase64url(new Uint8Array(16)), publicKey: homeId, madeAt: '2026-12-01T00:00:00.000Z' };
    const text = (fields: object): string => JSON.stringify({ format: 1, homeId, keys: [key], sealedTo: {}, ...fields });
    const cases = [
      { text: '{"format":2}', problem: /newer teamrig \(format 2\)/ },
      { text: '{', problem: /holds no JSON object/ },
      { text: text({ homeId: 'short' }), problem: /as teamrig writes them/ },
      { text: text({ keys: {} }), problem: /as teamrig writes them/ },
      { text: text({ keys: ['key'] }), problem: /as teamrig writes them/ },
      { text: text({ keys: [key, key] }), problem: /as teamrig writes them/ },
      { text: text({ keys: [{ ...key, madeAt: 'then' }] }), problem: /as teamrig writes them/ },
      { text: text({ keys: [{ ...key, releasedAt: 'then' }] }), problem: /as teamrig writes them/ },
      { text: text({ sealedTo: { ann: 'one' } }), problem: /as teamrig writes them/ },
      { text: text({ sealedTo: undefined }), problem: /as teamrig writes them/ },
    ];
    for (const { text: held, problem } of cases) {
      const { store, files, credentials } = await setUp();
      await files.write(KEYS_JSON, held);
      const { current, problems } = await store.upkeep([]);
      assert.equal(current, undefined);
      assert.match(problems.join('\n'), problem);
      assert.equal((await store.find(sealKeyId(HOME))).kind, 'failed');
      await assert.rejects(store.sealedTo(ANN, sealKeyId(HOME)), problem);
      assert.equal(files.get(KEYS_JSON), held);
      assert.deepEqual(credentials.writes, []);
    }
  });
});
