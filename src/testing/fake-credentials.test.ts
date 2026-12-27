import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeCredentials } from './fake-credentials.ts';

const OAUTH = 'teamrig-jira-oauth-acme';
const SIGN_IN = ['tok0', 'abc'].join('.');

describe('FakeCredentials write', () => {
  it('holds what it wrote for the next read, recording the name alone', async () => {
    const store = new FakeCredentials();
    assert.deepEqual(await store.write(OAUTH, SIGN_IN), { kind: 'written' });
    assert.deepEqual(await store.read(OAUTH), { kind: 'found', secret: SIGN_IN });
    assert.deepEqual(store.writes, [OAUTH]);
  });

  it('writes a relay key\'s name, as the real keeper does', async () => {
    const store = new FakeCredentials();
    assert.deepEqual(await store.write('teamrig-relay-key-0123456789abcdef-home', SIGN_IN), { kind: 'written' });
    assert.equal((await store.write('teamrig-relay-key-0123456789abcdef', SIGN_IN)).kind, 'failed');
  });

  it('refuses a name or value the real keeper refuses, and a refused writer, writing nothing', async () => {
    const store = new FakeCredentials();
    for (const [name, value] of [['teamrig-gh-acme', SIGN_IN], [OAUTH, `${SIGN_IN} x`]] as const) {
      assert.equal((await store.write(name, value)).kind, 'failed');
    }
    store.writerRefused('refused');
    assert.deepEqual(await store.write(OAUTH, SIGN_IN), { kind: 'failed', reason: 'refused' });
    assert.deepEqual(store.writes, []);
    assert.deepEqual(await store.read(OAUTH), { kind: 'missing' });
  });

  it('fails a write set to fail and keeps what the name held', async () => {
    const before = ['tok0', 'old'].join('.');
    const store = new FakeCredentials().saves(OAUTH, before).writeFailsOn(OAUTH, 'locked');
    assert.deepEqual(await store.write(OAUTH, SIGN_IN), { kind: 'failed', reason: 'locked' });
    assert.deepEqual(await store.read(OAUTH), { kind: 'found', secret: before });
    assert.deepEqual(store.writes, [OAUTH]);
  });
});
