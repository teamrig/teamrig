import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { CALLBACK_PAGES, CallbackBindError, judgeCallback, judgeRedirect, nodeCallbackListener } from './loopback-callback.ts';

const PORT = 8765;
const STATE = 'state-1234';
const HOST = `127.0.0.1:${PORT}`;

describe('judgeRedirect', () => {
  it('takes the code when the state matches', () => {
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE, code: 'c0de' }), STATE), { kind: 'code', code: 'c0de' });
  });

  it('refuses a missing or wrong state before reading anything else', () => {
    for (const query of [{ code: 'c0de' }, { state: 'state-1235', code: 'c0de' }, { state: 'state-123', code: 'c0de' }, { state: '', error: 'access_denied' }]) {
      assert.deepEqual(judgeRedirect(new URLSearchParams(query), STATE), { kind: 'refused', why: 'state' }, JSON.stringify(query));
    }
  });

  it('refuses a denied sign-in and one with no code', () => {
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE, error: 'access_denied', code: 'c0de' }), STATE), { kind: 'refused', why: 'denied' });
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE }), STATE), { kind: 'refused', why: 'no-code' });
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE, code: '' }), STATE), { kind: 'refused', why: 'no-code' });
  });
});

describe('judgeCallback', () => {
  const callback = `/callback?state=${STATE}&code=c0de`;

  it('answers a GET of /callback on either loopback Host name', () => {
    for (const host of [HOST, `localhost:${PORT}`]) {
      assert.deepEqual(judgeCallback({ method: 'GET', url: callback, host }, PORT, STATE), { kind: 'answer', outcome: { kind: 'code', code: 'c0de' } });
    }
  });

  it('ignores another method, path, Host or port, so the wait goes on', () => {
    const ignored = [
      { method: 'POST', url: callback, host: HOST },
      { method: 'HEAD', url: callback, host: HOST },
      { method: 'GET', url: `/other?state=${STATE}&code=c0de`, host: HOST },
      { method: 'GET', url: `/callback/x?state=${STATE}`, host: HOST },
      { method: 'GET', url: callback, host: 'evil.example:8765' },
      { method: 'GET', url: callback, host: '127.0.0.1:9999' },
      { method: 'GET', url: callback, host: '127.0.0.1' },
      { method: 'GET', url: callback, host: undefined },
      { method: 'GET', url: `//evil.example/callback?state=${STATE}`, host: HOST },
      { method: 'GET', url: undefined, host: HOST },
    ];
    for (const one of ignored) {
      assert.deepEqual(judgeCallback(one, PORT, STATE), { kind: 'ignore' }, JSON.stringify(one));
    }
  });

  it('answers a wrong state on /callback as refused, which consumes the sign-in', () => {
    assert.deepEqual(judgeCallback({ method: 'GET', url: '/callback?state=nope&code=c0de', host: HOST }, PORT, STATE), { kind: 'answer', outcome: { kind: 'refused', why: 'state' } });
  });
});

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
