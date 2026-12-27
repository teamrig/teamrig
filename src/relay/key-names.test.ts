import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isWritableCredential } from '../core/credentials.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { RELAY_PROBE_NAME, relayKeyNames } from './key-names.ts';
import { SEAL_KEY_BYTES } from './wire/envelope.ts';

const files = new MemoryFiles({ '/a/kit/config.json': '{}', '/b/kit/config.json': '{}' });
const id = new Uint8Array(SEAL_KEY_BYTES).fill(0xab);

describe('the relay key names', () => {
  it('are names the credential store takes', async () => {
    const names = await relayKeyNames(files, '/a/kit');
    for (const name of [names.home, names.seal(id), RELAY_PROBE_NAME]) {
      assert.equal(isWritableCredential(name), true, name);
    }
  });

  it('differ between two kit homes, and between two seal keys', async () => {
    const [a, b] = [await relayKeyNames(files, '/a/kit'), await relayKeyNames(files, '/b/kit')];
    assert.notEqual(a.home, b.home);
    assert.notEqual(a.seal(id), b.seal(id));
    assert.notEqual(a.seal(id), a.seal(new Uint8Array(SEAL_KEY_BYTES)));
  });

  it('are the same through a link to the kit home', async () => {
    const linked = new MemoryFiles({ '/a/kit/config.json': '{}' });
    linked.link('/home/me/kit', '/a/kit');
    assert.equal((await relayKeyNames(linked, '/home/me/kit')).home, (await relayKeyNames(linked, '/a/kit')).home);
  });

  it('refuse a kit home that is not there and an id of the wrong length', async () => {
    await assert.rejects(relayKeyNames(files, '/c/kit'), /\/c\/kit is not there/);
    const names = await relayKeyNames(files, '/a/kit');
    assert.throws(() => names.seal(new Uint8Array(15)), /seal key id: 15 bytes, allowed 16/);
  });
});
