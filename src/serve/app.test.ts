import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBodyReader, stayingCaller } from '../testing/serve-request.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { OPEN_CODE_PATH, SECURITY_HEADERS, serveApp, textAnswer, type Route } from './app.ts';
import { isProof, ServeCredentials } from './credentials.ts';
import { cookieNameOf } from './gate.ts';
import { HOOK_MAC_HEADER, HOOK_NONCE_HEADER, HOOK_PATH } from './hook-signing.ts';
import type { ServeReply, ServeRequest } from './listener.ts';

const TOKEN = 'a-start-token';
const PORT = 4321;

function bearer(token: string): string {
  return ['Bearer', token].join(' ');
}

function request(path: string, headers: Record<string, string> = {}, method = 'GET', query = ''): ServeRequest {
  return { method, path, query: new URLSearchParams(query), headers: new Map(Object.entries({ host: `127.0.0.1:${PORT}`, ...headers })), readBody: fakeBodyReader(), left: stayingCaller() };
}

const NO_PAGE: Route = async () => textAnswer(404, 'no such path\n');

function app(routes: ReadonlyMap<string, Route> = new Map(), fallback: Route = NO_PAGE): { handler: ReturnType<typeof serveApp>; credentials: ServeCredentials } {
  let next = 0;
  const credentials = new ServeCredentials(TOKEN, new FakeClock(1_000), () => `minted-${++next}`);
  return { handler: serveApp({ port: PORT, credentials, routes, fallback }), credentials };
}

/** The reply as a whole answer; a stream fails the spec. */
function answerOf(reply: ServeReply): Extract<ServeReply, { kind: 'answer' }> {
  assert.equal(reply.kind, 'answer');
  return reply;
}

function bodyOf(reply: ServeReply): string {
  const body = answerOf(reply).body;
  return typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
}

describe('serveApp', () => {
  it('answers a nonce with its HMAC under the token, to anyone, and refuses an empty nonce', async () => {
    const { handler } = app();
    const proof = await handler(request('/proof', {}, 'GET', 'n=fresh-nonce'));
    assert.equal(answerOf(proof).status, 200);
    assert.equal(isProof(TOKEN, 'fresh-nonce', bodyOf(proof)), true);
    assert.equal(bodyOf(proof).includes(TOKEN), false);
    assert.equal(answerOf(await handler(request('/proof'))).status, 400);
  });

  it('swaps an open code for a cookie named for the port and sends the browser to the page, once', async () => {
    const { handler, credentials } = app();
    const code = credentials.issueOneTimeCode();
    const opened = answerOf(await handler(request('/open', {}, 'GET', `c=${code}`)));
    assert.equal(opened.status, 303);
    assert.equal(opened.headers['location'], '/');
    assert.equal(opened.headers['set-cookie'], `${cookieNameOf(PORT)}=minted-2; HttpOnly; SameSite=Strict; Path=/`);
    assert.equal(opened.headers['cache-control'], 'no-store');
    assert.equal(answerOf(await handler(request('/open', {}, 'GET', `c=${code}`))).status, 401);
  });

  it('gives a fresh open code to a bearer\'s POST alone', async () => {
    const { handler, credentials } = app();
    const given = answerOf(await handler(request(OPEN_CODE_PATH, { authorization: bearer(TOKEN) }, 'POST')));
    assert.equal(given.status, 200);
    assert.deepEqual(JSON.parse(bodyOf(given)), { code: 'minted-1' });
    assert.notEqual(credentials.redeemOneTimeCode('minted-1'), undefined, 'the code given opens a browser');
    assert.equal(answerOf(await handler(request(OPEN_CODE_PATH, { authorization: bearer(TOKEN) }))).status, 403, 'a GET gets none');
    const cookie = credentials.redeemOneTimeCode(credentials.issueOneTimeCode());
    const fromBrowser = { cookie: `${cookieNameOf(PORT)}=${cookie ?? ''}`, origin: `http://127.0.0.1:${PORT}` };
    assert.equal(answerOf(await handler(request(OPEN_CODE_PATH, fromBrowser, 'POST'))).status, 403, 'a browser gets none');
    assert.equal(answerOf(await handler(request(OPEN_CODE_PATH, { authorization: bearer('wrong') }, 'POST'))).status, 401);
  });

  it('refuses through the gate before any route runs, and says nothing more than why', async () => {
    let ran = 0;
    const { handler } = app(new Map([['/api/read', () => {
      ran += 1;
      return Promise.resolve(textAnswer(200, 'register text'));
    }]]));
    const refused = answerOf(await handler(request('/api/read', { host: 'evil.example:4321' })));
    assert.equal(refused.status, 403);
    assert.equal(bodyOf(refused), 'the Host header names another address\n');
    assert.equal(answerOf(await handler(request('/api/read'))).status, 401);
    assert.equal(ran, 0);
    assert.equal(bodyOf(await handler(request('/api/read', { authorization: bearer(TOKEN) }))), 'register text');
    assert.equal(ran, 1);
  });

  it('hands a path no route holds to the fallback, only past the gate', async () => {
    const asked: string[] = [];
    const { handler } = app(new Map([['/api/read', async () => textAnswer(200, 'read')]]), async (request) => {
      asked.push(request.path);
      return textAnswer(200, 'a page');
    });
    assert.equal(answerOf(await handler(request('/app.js'))).status, 401);
    assert.deepEqual(asked, []);
    assert.equal(bodyOf(await handler(request('/app.js', { authorization: bearer(TOKEN) }))), 'a page');
    assert.equal(bodyOf(await handler(request('/api/read', { authorization: bearer(TOKEN) }))), 'read');
    assert.deepEqual(asked, ['/app.js']);
  });

  it('hands a hook call to the hook route alone, and the hook route nothing the gate let through another way', async () => {
    const hooked: string[] = [];
    const hook: Route = async (request) => {
      hooked.push(request.method);
      return textAnswer(200, 'hook ran');
    };
    let next = 0;
    const credentials = new ServeCredentials(TOKEN, new FakeClock(1_000), () => `minted-${++next}`);
    const handler = serveApp({ port: PORT, credentials, routes: new Map([[HOOK_PATH, hook]]), fallback: NO_PAGE, hook });
    const signed = { [HOOK_NONCE_HEADER]: 'a-fresh-nonce-0123456789', [HOOK_MAC_HEADER]: 'a_mac_of_the_body_0123456789' };
    assert.equal(bodyOf(await handler(request(HOOK_PATH, signed, 'POST'))), 'hook ran');
    assert.equal(answerOf(await handler(request(HOOK_PATH, { authorization: bearer(TOKEN) }, 'POST'))).status, 403);
    assert.equal(answerOf(await handler(request(HOOK_PATH, {}, 'POST'))).status, 401);
    assert.deepEqual(hooked, ['POST']);
  });

  it('answers a hook call 404 when the service runs no hooks', async () => {
    const { handler } = app();
    const signed = { [HOOK_NONCE_HEADER]: 'a-fresh-nonce-0123456789', [HOOK_MAC_HEADER]: 'a_mac_of_the_body_0123456789' };
    assert.equal(answerOf(await handler(request(HOOK_PATH, signed, 'POST'))).status, 404);
  });

  it('sends every answer with the security headers and no-store, and a 404 for a path no route holds', async () => {
    const { handler } = app();
    const missing = answerOf(await handler(request('/nowhere', { authorization: bearer(TOKEN) })));
    assert.equal(missing.status, 404);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(missing.headers[name], value, name);
    }
    assert.equal(missing.headers['cache-control'], 'no-store');
    assert.equal(answerOf(await handler(request('/proof', { authorization: bearer(TOKEN) }, 'POST'))).status, 405);
  });
});
