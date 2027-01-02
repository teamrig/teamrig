import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { FakeClock } from '../testing/fake-clock.ts';
import { fakeBodyReader, stayingCaller } from '../testing/serve-request.ts';
import { serveApp, textAnswer } from './app.ts';
import { isProof, ServeCredentials } from './credentials.ts';
import type { BodyRead, ServeHandler } from './listener.ts';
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

/** Settles once `left` aborted, at once when it has. */
function aborted(left: AbortSignal): Promise<void> {
  return left.aborted ? Promise.resolve() : new Promise((done) => left.addEventListener('abort', () => done(), { once: true }));
}

describe('ServeRequest.left on a real connection', () => {
  it('aborts when the caller closes its connection while the handler still works', async () => {
    let sawLeft: () => void = () => undefined;
    const handled = new Promise<void>((done) => {
      sawLeft = done;
    });
    const listening = await nodeLocalListener.listen(0, async (request) => {
      client.destroy();
      await aborted(request.left);
      sawLeft();
      return textAnswer(200, 'nobody reads this\n');
    });
    const client = httpRequest({ host: '127.0.0.1', port: listening.port, path: '/' });
    client.on('error', () => undefined);
    try {
      client.end();
      await handled;
    } finally {
      await listening.close();
    }
  });

  it('aborts for a caller that left while its body was still read, before the handler looked', async () => {
    let sawLeft: () => void = () => undefined;
    const handled = new Promise<void>((done) => {
      sawLeft = done;
    });
    const listening = await nodeLocalListener.listen(0, async (request) => {
      client.destroy();
      assert.deepEqual(await request.readBody(CAP, 60_000), { kind: 'failed' });
      await aborted(request.left);
      sawLeft();
      return textAnswer(200, 'nobody reads this\n');
    });
    const client = httpRequest({ host: '127.0.0.1', port: listening.port, method: 'POST', path: '/' });
    client.on('error', () => undefined);
    try {
      client.write('part');
      await handled;
    } finally {
      await listening.close();
    }
  });

  it('stays unaborted after an answer sent whole, its connection closed since', async () => {
    const lefts: AbortSignal[] = [];
    const listening = await nodeLocalListener.listen(0, async (request) => {
      lefts.push(request.left);
      return textAnswer(200, 'whole\n');
    });
    try {
      const response = await fetch(`http://127.0.0.1:${listening.port}/`);
      assert.equal(await response.text(), 'whole\n');
    } finally {
      await listening.close();
    }
    assert.deepEqual(lefts.map((left) => left.aborted), [false]);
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
    const read = serveRequestOf('GET', '/api/read?team=t1&documents=tasks', { Host: '127.0.0.1:1', 'x-twice': ['a', 'b'] }, fakeBodyReader(), stayingCaller());
    assert.equal(read.path, '/api/read');
    assert.equal(read.query.get('team'), 't1');
    assert.equal(read.headers.get('host'), '127.0.0.1:1');
    assert.equal(read.headers.get('x-twice'), 'a, b');
  });
});

/** How a spec's client sends its body: whole with its length, in chunks with none, or a first part and then nothing. */
type Sending =
  | { readonly kind: 'whole'; readonly text: string }
  | { readonly kind: 'chunked'; readonly parts: readonly string[] }
  | { readonly kind: 'stalled'; readonly first: string };

const CAP = 16;
const WAIT_MS = 300;

/** What a route reading the body with {@link CAP} and {@link WAIT_MS} gets, twice, for a body sent as `sending` says. */
async function bodyReadOf(sending: Sending): Promise<readonly [BodyRead, BodyRead]> {
  let reads: Promise<readonly [BodyRead, BodyRead]> | undefined;
  const listening = await nodeLocalListener.listen(0, async (request) => {
    const first = request.readBody(CAP, WAIT_MS);
    reads = Promise.all([first, request.readBody(CAP, WAIT_MS)]);
    await first;
    return textAnswer(200, 'read\n');
  });
  try {
    await new Promise<void>((done) => {
      const headers = sending.kind === 'whole' ? { 'content-length': Buffer.byteLength(sending.text) } : {};
      const client = httpRequest({ host: '127.0.0.1', port: listening.port, method: 'POST', path: '/', headers }, (response) => {
        response.resume();
        response.once('end', done);
      });
      client.once('error', () => done());
      if (sending.kind === 'whole') {
        client.end(sending.text);
      } else if (sending.kind === 'chunked') {
        for (const part of sending.parts) {
          client.write(part);
        }
        client.end();
      } else {
        client.write(sending.first);
      }
    });
    assert.ok(reads !== undefined, 'the handler ran');
    return await reads;
  } finally {
    await listening.close();
  }
}

function textOf(read: BodyRead): string {
  assert.equal(read.kind, 'read');
  return read.kind === 'read' ? new TextDecoder().decode(read.bytes) : '';
}

describe('nodeBodyReader', () => {
  it('reads a body within the cap, and a second read answers as the first', async () => {
    const [first, second] = await bodyReadOf({ kind: 'whole', text: '{"a":1}' });
    assert.equal(textOf(first), '{"a":1}');
    assert.equal(second, first);
  });

  it('reads a chunked body with no length that stays within the cap', async () => {
    const [first] = await bodyReadOf({ kind: 'chunked', parts: ['12345', '678'] });
    assert.equal(textOf(first), '12345678');
  });

  it('is too large by a Content-Length past the cap, and the answer still goes out', async () => {
    const [first] = await bodyReadOf({ kind: 'whole', text: 'x'.repeat(CAP + 1) });
    assert.deepEqual(first, { kind: 'too-large' });
  });

  it('is too large once the bytes of a body with no length pass the cap', async () => {
    const [first] = await bodyReadOf({ kind: 'chunked', parts: ['x'.repeat(CAP), 'y'] });
    assert.deepEqual(first, { kind: 'too-large' });
  });

  it('fails when the body is not whole within the wait, and still answers', async () => {
    const [first] = await bodyReadOf({ kind: 'stalled', first: 'part' });
    assert.deepEqual(first, { kind: 'failed' });
  });
});
