import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import type { Files } from '../core/files.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { HomeKeyStore, type HomeKey, type HomeKeyDeps } from './home-key.ts';
import { RELAY_PROBE_NAME, relayKeyNames } from './key-names.ts';
import { toBase64url } from './wire/base64url.ts';
import { homeId, signBytes, verifyBytes } from './wire/keys.ts';

const KIT = '/me/kit';
const HOME_JSON = `${KIT}/relay/home.json`;

function setUp(over: Partial<HomeKeyDeps> = {}) {
  const files = new MemoryFiles();
  const credentials = new FakeCredentials();
  const lock = new InlineMutex();
  const deps: HomeKeyDeps = { files, kitHome: KIT, credentials, lock, random: (bytes) => new Uint8Array(randomBytes(bytes)), ...over };
  return { files, credentials, lock, deps, store: new HomeKeyStore(deps) };
}

async function created(store: HomeKeyStore): Promise<HomeKey> {
  const creation = await store.create();
  assert.equal(creation.kind, 'created');
  return creation.kind === 'created' ? creation.key : assert.fail('no key was made');
}

const homeName = async (files: Pick<Files, 'realPath'>, kitHome = KIT): Promise<string> => (await relayKeyNames(files, kitHome)).home;

describe('HomeKeyStore', () => {
  it('is absent before a key is made, and asks the store nothing', async () => {
    const { store, credentials } = setUp();
    assert.deepEqual(await store.load(), { kind: 'absent' });
    assert.deepEqual([credentials.reads, credentials.writes], [[], []]);
  });

  it('makes a key under the lock and loads the same one after a restart', async () => {
    const { store, deps, lock } = setUp();
    const key = await created(store);
    assert.equal(lock.runs, 1);
    assert.deepEqual(key.homeId, homeId(key.publicKey));
    const state = await new HomeKeyStore(deps).load();
    assert.equal(state.kind, 'ready');
    const loaded = state.kind === 'ready' ? state.key : assert.fail('the key did not load');
    assert.deepEqual(loaded.publicKey, key.publicKey);
    const data = Uint8Array.of(1, 2, 3);
    assert.equal(verifyBytes(key.publicKey, data, signBytes(loaded.privateKey, data)), true);
  });

  it('writes the private key to no file', async () => {
    const seed = new Uint8Array(32).fill(7);
    const { store, files } = setUp({ random: () => seed });
    await created(store);
    assert.deepEqual(files.paths(), [HOME_JSON]);
    const text = files.get(HOME_JSON) ?? '';
    for (const spelling of [toBase64url(seed), Buffer.from(seed).toString('hex'), Buffer.from(seed).toString('base64')]) {
      assert.equal(text.includes(spelling), false);
    }
  });

  it('refuses to make a second key and keeps the first', async () => {
    const { store } = setUp();
    const first = await created(store);
    const again = await store.create();
    assert.equal(again.kind === 'refused' && again.state.kind, 'ready');
    const state = await store.load();
    assert.deepEqual(state.kind === 'ready' && state.key.publicKey, first.publicKey);
  });

  it('is keyless when its folder was copied to another place, and becomes a new home there', async () => {
    const { store, files, deps } = setUp();
    const original = await created(store);
    await files.write('/me/copy/relay/home.json', files.get(HOME_JSON) ?? '');
    const copy = new HomeKeyStore({ ...deps, kitHome: '/me/copy' });
    assert.deepEqual(await copy.load(), { kind: 'keyless' });
    assert.notDeepEqual((await created(copy)).homeId, original.homeId);
    const state = await store.load();
    assert.deepEqual(state.kind === 'ready' && state.key.homeId, original.homeId);
  });

  it("is keyless when another home's folder was put over it, whose key the store does not hold", async () => {
    const other = setUp();
    await created(other.store);
    const { store, files } = setUp();
    await created(store);
    await files.write(HOME_JSON, other.files.get(HOME_JSON) ?? '');
    assert.deepEqual(await store.load(), { kind: 'keyless' });
  });

  it('tells a removed key from a store that does not work, by a probe it takes away again', async () => {
    const { store, files, credentials } = setUp();
    await created(store);
    await credentials.remove(await homeName(files));
    assert.deepEqual(await store.load(), { kind: 'keyless' });
    assert.equal(credentials.writes.at(-1), RELAY_PROBE_NAME);
    assert.equal(credentials.removes.at(-1), RELAY_PROBE_NAME);
    credentials.writeFailsOn(RELAY_PROBE_NAME, 'secret-tool is not installed');
    assert.deepEqual(await store.load(), { kind: 'store-failed', reason: 'secret-tool is not installed' });
    assert.deepEqual(await store.create(), { kind: 'failed', reason: 'secret-tool is not installed' });
  });

  it('reports a store that refuses the read, and makes no key over it', async () => {
    const { store, files, credentials } = setUp();
    await created(store);
    credentials.failsOn(await homeName(files), 'the keyring is locked');
    assert.deepEqual(await store.load(), { kind: 'store-failed', reason: 'the keyring is locked' });
    assert.deepEqual(await store.create(), { kind: 'failed', reason: 'the keyring is locked' });
  });

  it('says so, without its text, when what the store holds is no key', async () => {
    const { store, files, credentials } = setUp();
    await created(store);
    credentials.saves(await homeName(files), 'not-a-key');
    const state = await store.load();
    assert.equal(state.kind, 'store-failed');
    assert.match(state.kind === 'store-failed' ? state.reason : '', /is no key teamrig wrote/);
    assert.equal(JSON.stringify(state).includes('not-a-key'), false);
  });

  it('writes no home.json when the store does not take the key', async () => {
    const { store, files, credentials } = setUp();
    await files.makeFolder(KIT);
    credentials.writeFailsOn(await homeName(files), 'the store is full');
    assert.deepEqual(await store.create(), { kind: 'failed', reason: 'the store is full' });
    assert.deepEqual(files.paths(), []);
  });

  it('takes the key out of the store again when home.json cannot be written', async () => {
    const { files, credentials, deps } = setUp();
    const full = {
      read: (path: string) => files.read(path),
      makeFolder: (path: string) => files.makeFolder(path),
      realPath: (path: string) => files.realPath(path),
      write: async () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); },
    };
    const store = new HomeKeyStore({ ...deps, files: full });
    const creation = await store.create();
    assert.match(creation.kind === 'failed' ? creation.reason : '', /home\.json could not be written: ENOSPC: no space left/);
    const name = await homeName(files);
    assert.deepEqual(credentials.removes, [name]);
    credentials.removeFailsOn(name, 'the keyring is locked');
    const stuck = await store.create();
    assert.match(stuck.kind === 'failed' ? stuck.reason : '', /its key stays saved as .*: the keyring is locked/);
  });

  it('leaves alone a home.json it cannot read or a newer teamrig wrote', async () => {
    const cases = [
      { text: '{"format":2}', state: { kind: 'newer', format: 2 } },
      { text: '{"format":1}', state: { kind: 'unreadable', reason: 'it holds no public key' } },
      { text: '{', state: { kind: 'unreadable', reason: 'it holds no JSON object' } },
    ];
    for (const { text, state } of cases) {
      const { store, files, credentials } = setUp();
      await files.write(HOME_JSON, text);
      assert.deepEqual(await store.load(), state);
      assert.deepEqual(await store.create(), { kind: 'refused', state });
      assert.equal(files.get(HOME_JSON), text);
      assert.deepEqual(credentials.writes, []);
    }
  });
});
