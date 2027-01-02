import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { CallbackBindError } from './loopback-callback.ts';
import { CALLBACK_PAGES, nodeCallbackListener } from './node-callback-listener.ts';

const STATE = 'state-1234';

interface Reply {
  readonly status: number;
  readonly body: string;
  readonly headers: Record<string, string | string[] | undefined>;
}

/** A GET to the listener with the Host header `host` (default the loopback port's own). */
function get(port: number, path: string, host: string = `127.0.0.1:${port}`, method: string = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port, path, method, headers: { host }, agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body, headers: response.headers }));
    });
    sent.on('error', reject);
    sent.end();
  });
}

describe('nodeCallbackListener', () => {
  it('ignores strangers with a 404, takes the one redirect, sends a static page with no Referer or cache, then closes', async () => {
    const pending = await nodeCallbackListener.listen(0, STATE, 10_000);
    const stranger = await get(pending.port, `/callback?state=${STATE}&code=c0de`, 'evil.example');
    assert.equal(stranger.status, 404);
    assert.equal((await get(pending.port, '/favicon.ico')).status, 404);
    assert.equal((await get(pending.port, `/callback?state=${STATE}&code=c0de`, undefined, 'POST')).status, 404);
    const redirect = await get(pending.port, `/callback?state=${STATE}&code=s3cret-code`);
    assert.equal(redirect.status, 200);
    assert.equal(redirect.body, CALLBACK_PAGES.signedIn);
    assert.equal(redirect.headers['referrer-policy'], 'no-referrer');
    assert.equal(redirect.headers['cache-control'], 'no-store');
    assert.doesNotMatch(redirect.body, /s3cret-code|state-1234/);
    assert.deepEqual(await pending.result, { kind: 'code', code: 's3cret-code' });
    await assert.rejects(get(pending.port, `/callback?state=${STATE}&code=again`));
  });

  it('a wrong state consumes the sign-in and tells the browser to sign in again', async () => {
    const pending = await nodeCallbackListener.listen(0, STATE, 10_000);
    const redirect = await get(pending.port, '/callback?state=forged&code=c0de');
    assert.equal(redirect.status, 200);
    assert.equal(redirect.body, CALLBACK_PAGES.failed);
    assert.deepEqual(await pending.result, { kind: 'refused', why: 'state' });
  });

  it('ends with a timeout when no redirect comes, and close stops the wait early', async () => {
    const short = await nodeCallbackListener.listen(0, STATE, 20);
    assert.deepEqual(await short.result, { kind: 'timeout' });
    const long = await nodeCallbackListener.listen(0, STATE, 60_000);
    await long.close();
    assert.deepEqual(await long.result, { kind: 'timeout' });
  });

  it('stops naming the port when it is taken, never trying another', async () => {
    const holder = createServer();
    const port = await new Promise<number>((resolve) => {
      holder.listen(0, '127.0.0.1', () => {
        const address = holder.address();
        resolve(address !== null && typeof address === 'object' ? address.port : 0);
      });
    });
    try {
      await assert.rejects(nodeCallbackListener.listen(port, STATE, 1_000), (error: unknown) => {
        assert.ok(error instanceof CallbackBindError);
        assert.equal(error.port, port);
        assert.match(error.message, new RegExp(`127\\.0\\.0\\.1:${port}`));
        return true;
      });
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  });
});
