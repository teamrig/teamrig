import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { serveApp, textAnswer } from './app.ts';
import { isProof, ServeCredentials } from './credentials.ts';
import type { ServeHandler } from './listener.ts';
import { nodeAskOneTimeCode, nodeAskProof, nodeLocalListener, serveRequestOf } from './node-listener.ts';

const TOKEN = 'a-start-token';

describe('nodeLocalListener', () => {
  it('serves on a free port of 127.0.0.1, and a second start\'s proof ask reads the HMAC back', async () => {
    let port = 0;
    const credentials = new ServeCredentials(TOKEN, new FakeClock(1_000));
    const listening = await nodeLocalListener.listen(0, (request) => serveApp({ port, credentials, routes: new Map(), fallback: async () => textAnswer(404, 'no such path\n') })(request));
    port = listening.port;
    try {
      assert.ok(port > 0);
      const answer = await nodeAskProof(port, 'nonce-1');
      assert.ok(answer !== undefined);
      assert.equal(isProof(TOKEN, 'nonce-1', answer), true);
      const refused = await fetch(`http://127.0.0.1:${port}/api/read`);
      assert.equal(refused.status, 401);
      assert.equal(refused.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await listening.close();
    }
  });

  it('refuses a port another socket holds', async () => {
    const held = await nodeLocalListener.listen(0, () => Promise.reject(new Error('unused')));
    try {
      await assert.rejects(nodeLocalListener.listen(held.port, () => Promise.reject(new Error('unused'))));
    } finally {
      await held.close();
    }
  });

  it('answers a failing handler with a bare 500 that tells nothing of the failure', async () => {
    const listening = await nodeLocalListener.listen(0, () => Promise.reject(new Error('register text')));
    try {
      const response = await fetch(`http://127.0.0.1:${listening.port}/`);
      assert.equal(response.status, 500);
      assert.equal(await response.text(), 'the service failed\n');
    } finally {
      await listening.close();
    }
  });

  it('feeds a stream until the caller leaves, then stops it', async () => {
    let stopped: () => void = () => undefined;
    const stop = new Promise<void>((done) => {
      stopped = done;
    });
    const handler: ServeHandler = () => Promise.resolve({
      kind: 'stream',
      headers: { 'content-type': 'text/event-stream' },
      start(sink) {
        sink.write('data: one\n\n');
        return stopped;
      },
    });
    const listening = await nodeLocalListener.listen(0, handler);
    try {
      const leave = new AbortController();
      const response = await fetch(`http://127.0.0.1:${listening.port}/`, { signal: leave.signal });
      const reader = response.body?.getReader();
      assert.ok(reader !== undefined);
      const first = await reader.read();
      assert.equal(new TextDecoder().decode(first.value), 'data: one\n\n');
      leave.abort();
      await stop;
    } finally {
      await listening.close();
    }
  });

  it('ends a stream the service ends, so the caller reads its end', async () => {
    const handler: ServeHandler = () => Promise.resolve({
      kind: 'stream',
      headers: { 'content-type': 'text/event-stream' },
      start(sink) {
        sink.write('data: last\n\n');
        sink.end();
        return () => undefined;
      },
    });
    const listening = await nodeLocalListener.listen(0, handler);
    try {
      const response = await fetch(`http://127.0.0.1:${listening.port}/`);
      assert.equal(await response.text(), 'data: last\n\n');
    } finally {
      await listening.close();
    }
  });
});

describe('nodeAskProof', () => {
  it('reads nothing from a port where no service listens', async () => {
    const listening = await nodeLocalListener.listen(0, () => Promise.reject(new Error('unused')));
    const { port } = listening;
    await listening.close();
    assert.equal(await nodeAskProof(port, 'nonce-1'), undefined);
  });
});

describe('nodeAskOneTimeCode', () => {
  it('gets a one-time open code with the token, and nothing with a wrong one', async () => {
    let port = 0;
    const credentials = new ServeCredentials(TOKEN, new FakeClock(1_000));
    const listening = await nodeLocalListener.listen(0, (request) => serveApp({ port, credentials, routes: new Map(), fallback: async () => textAnswer(404, 'no such path\n') })(request));
    port = listening.port;
    try {
      const code = await nodeAskOneTimeCode(port, TOKEN);
      assert.ok(code !== undefined);
      assert.ok(credentials.redeemOneTimeCode(code) !== undefined);
      assert.equal(await nodeAskOneTimeCode(port, 'a-wrong-token'), undefined);
    } finally {
      await listening.close();
    }
  });

  it('reads nothing from a port where no service listens', async () => {
    const listening = await nodeLocalListener.listen(0, () => Promise.reject(new Error('unused')));
    const { port } = listening;
    await listening.close();
    assert.equal(await nodeAskOneTimeCode(port, TOKEN), undefined);
  });
});

describe('serveRequestOf', () => {
  it('reads the path and query, lower-cases header names and joins a header sent twice', () => {
    const read = serveRequestOf('GET', '/api/read?team=t1&documents=tasks', { Host: '127.0.0.1:1', 'x-twice': ['a', 'b'] });
    assert.equal(read.path, '/api/read');
    assert.equal(read.query.get('team'), 't1');
    assert.equal(read.headers.get('host'), '127.0.0.1:1');
    assert.equal(read.headers.get('x-twice'), 'a, b');
  });
});
