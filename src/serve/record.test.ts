import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFiles } from '../core/files.ts';
import { realSleep } from '../core/lock.ts';
import { proofOf } from './credentials.ts';
import { nodeServeRecordStore, parseServeRecord, reusableService, serveRecordText, type ReuseChecks, type ServeRecord, type ServeRecordStore } from './record.ts';

const RECORD: ServeRecord = { port: 47_123, pid: 4242, token: 'the-token', version: '0.569.0' };

/** A record held in memory. */
function storeOf(text: string | undefined): ServeRecordStore {
  let held = text;
  return {
    read: () => Promise.resolve(held),
    writePrivate: (next) => {
      held = next;
      return Promise.resolve();
    },
    remove: () => {
      const had = held !== undefined;
      held = undefined;
      return Promise.resolve(had);
    },
  };
}

/** Checks where `alive` and the port's answer are given, and every nonce asked is kept. */
function checksOf(alive: boolean, answer: (nonce: string) => string | undefined): ReuseChecks & { readonly asked: string[] } {
  const asked: string[] = [];
  let next = 0;
  return {
    asked,
    alive: () => alive,
    askProof: (_port, nonce) => {
      asked.push(nonce);
      return Promise.resolve(answer(nonce));
    },
    mint: () => `nonce-${++next}`,
  };
}

describe('parseServeRecord', () => {
  it('reads back what serveRecordText wrote', () => {
    assert.deepEqual(parseServeRecord(serveRecordText(RECORD)), RECORD);
  });

  it('takes no torn, hand-edited or out-of-range record', () => {
    for (const text of ['', '{"port":', '[]', 'null', '{"port":0,"pid":1,"token":"t","version":"v"}',
      '{"port":70000,"pid":1,"token":"t","version":"v"}', '{"port":80,"pid":0,"token":"t","version":"v"}',
      '{"port":80,"pid":1,"token":"","version":"v"}', '{"port":80,"pid":1,"token":"t"}', '{"port":"80","pid":1,"token":"t","version":"v"}']) {
      assert.equal(parseServeRecord(text), undefined, text);
    }
  });
});

describe('reusableService', () => {
  it('reuses a live service that answers a fresh nonce with its HMAC under the token', async () => {
    const checks = checksOf(true, (nonce) => proofOf(RECORD.token, nonce));
    assert.deepEqual(await reusableService(storeOf(serveRecordText(RECORD)), checks), RECORD);
    assert.deepEqual(checks.asked, ['nonce-1']);
  });

  it('does not reuse a stale record whose port answers without the proof', async () => {
    for (const answer of [undefined, '', 'a guess', proofOf('another-token', 'nonce-1'), proofOf(RECORD.token, 'an old nonce')]) {
      const checks = checksOf(true, () => answer);
      assert.equal(await reusableService(storeOf(serveRecordText(RECORD)), checks), undefined, String(answer));
    }
  });

  it('asks no port when the pid is dead or the record is missing or torn', async () => {
    for (const [text, alive] of [[serveRecordText(RECORD), false], [undefined, true], ['{"port"', true]] as const) {
      const checks = checksOf(alive, (nonce) => proofOf(RECORD.token, nonce));
      assert.equal(await reusableService(storeOf(text), checks), undefined);
      assert.deepEqual(checks.asked, []);
    }
  });
});

describe('nodeServeRecordStore', () => {
  let root = '';

  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'kit-serve-record-'));
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes the record in one step, user-only where the system has modes, and leaves no temporary file', async () => {
    const path = join(root, 'home', 'serve.json');
    const store = nodeServeRecordStore(path, nodeFiles(realSleep), realSleep);
    await store.writePrivate(serveRecordText(RECORD));
    await store.writePrivate(serveRecordText({ ...RECORD, port: 47_124 }));
    assert.equal(parseServeRecord((await store.read()) ?? '')?.port, 47_124);
    assert.deepEqual(await readdir(join(root, 'home')), ['serve.json']);
    if (process.platform !== 'win32') {
      assert.equal((await stat(path)).mode & 0o077, 0, 'group and others get nothing');
    }
    assert.equal(await store.remove(), true);
    assert.equal(await store.read(), undefined);
    assert.equal(await store.remove(), false);
  });
});
