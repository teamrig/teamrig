import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { OPEN_CODE_MS, ServeCredentials } from './credentials.ts';
import { browserCookieOf, cookieNameOf, gateOf, OPEN_PATH, PROOF_PATH, type GateKey, type GateRequest } from './gate.ts';
import { HOOK_MAC_HEADER, HOOK_NONCE_HEADER, HOOK_PATH } from './hook-signing.ts';

const TOKEN = 'a-start-token';
const PORT = 4321;

/** An Authorization header carrying `token`, built at run time so no file holds a header whole. */
function bearer(token: string): string {
  return ['Bearer', token].join(' ');
}

/** A request of `path` from this machine, with `headers` over its Host. */
function request(path: string, headers: Record<string, string> = {}, method = 'GET', query = ''): GateRequest {
  return {
    method,
    path,
    query: new URLSearchParams(query),
    headers: new Map(Object.entries({ host: `127.0.0.1:${PORT}`, ...headers })),
  };
}

/** A gate key over fresh credentials, a browser cookie already minted, and the clock they read. */
function opened(): { key: GateKey; cookie: Record<string, string>; clock: FakeClock } {
  const clock = new FakeClock(1_000);
  let next = 0;
  const credentials = new ServeCredentials(TOKEN, clock, () => `minted-${++next}`);
  const value = credentials.redeemOneTimeCode(credentials.issueOneTimeCode());
  assert.ok(value !== undefined);
  return { key: { port: PORT, credentials }, cookie: { cookie: `other=1; ${cookieNameOf(PORT)}=${value}` }, clock };
}

const WRONG = { kind: 'refused', status: 401, reason: 'the credential is missing or wrong' };

const NONCE = 'a-fresh-nonce-0123456789';
const MAC = 'a_mac_of_the_body_0123456789';

/** The headers of a hook call signed as the wire carries it; the gate checks their shape, never the MAC. */
const SIGNED: Record<string, string> = { [HOOK_NONCE_HEADER]: NONCE, [HOOK_MAC_HEADER]: MAC };

describe('gateOf', () => {
  it('lets through a request carrying the browser\'s minted cookie', () => {
    const { key, cookie } = opened();
    assert.deepEqual(gateOf(request('/api/read', cookie), key), { kind: 'through', by: 'cookie' });
  });

  it('lets through a bearer token, and localhost as the host', () => {
    const { key } = opened();
    const verdict = gateOf(request('/api/read', { host: `LOCALHOST:${PORT}`, authorization: bearer(TOKEN) }), key);
    assert.deepEqual(verdict, { kind: 'through', by: 'bearer' });
  });

  it('swaps an open code at /open for a new cookie, once', () => {
    const { key } = opened();
    const code = key.credentials.issueOneTimeCode();
    const verdict = gateOf(request(OPEN_PATH, { 'sec-fetch-site': 'none' }, 'GET', `c=${code}`), key);
    assert.equal(verdict.kind, 'through');
    assert.ok(verdict.kind === 'through' && verdict.by === 'open');
    assert.deepEqual(gateOf(request('/api/read', { cookie: `${cookieNameOf(PORT)}=${verdict.cookie}` }), key), { kind: 'through', by: 'cookie' });
    assert.equal(gateOf(request(OPEN_PATH, {}, 'GET', `c=${code}`), key).kind, 'refused', 'a replayed code is refused');
  });

  it('refuses /open with the token, a wrong code, no code, or a code older than a minute', () => {
    const { key, clock } = opened();
    const late = key.credentials.issueOneTimeCode();
    clock.advance(OPEN_CODE_MS);
    for (const query of [`c=${TOKEN}`, 'c=guess', '', `c=${late}`, `t=${TOKEN}`]) {
      assert.deepEqual(gateOf(request(OPEN_PATH, {}, 'GET', query), key), { kind: 'refused', status: 401, reason: 'the open code is unknown, spent or older than a minute' });
    }
  });

  it('refuses a request with no credential, a wrong one, the token as a cookie, or another port\'s cookie', () => {
    const { key } = opened();
    const minted = { cookie: `${cookieNameOf(9999)}=minted-2` };
    for (const headers of [{}, { cookie: `${cookieNameOf(PORT)}=guess` }, { cookie: `${cookieNameOf(PORT)}=${TOKEN}` }, minted, { authorization: bearer('guess') }, { authorization: bearer(`${TOKEN}-longer`) }]) {
      assert.deepEqual(gateOf(request('/api/read', headers), key), WRONG);
    }
  });

  it('refuses a wrong bearer even when the cookie is right', () => {
    const { key, cookie } = opened();
    assert.deepEqual(gateOf(request('/api/read', { ...cookie, authorization: bearer('guess') }), key), WRONG);
  });

  it('lets /proof through with no credential, and only as a read', () => {
    const { key } = opened();
    assert.deepEqual(gateOf(request(PROOF_PATH, {}, 'GET', 'n=abc'), key), { kind: 'through', by: 'proof' });
    assert.equal(gateOf(request(PROOF_PATH, { origin: `http://127.0.0.1:${PORT}` }, 'POST', 'n=abc'), key).kind, 'refused');
  });

  it('refuses a Host of another name or port, or none, before it looks at the credential', () => {
    const { key, cookie } = opened();
    for (const host of ['evil.example:4321', '127.0.0.1:80', '127.0.0.1']) {
      assert.deepEqual(gateOf(request('/api/read', { ...cookie, host }), key), { kind: 'refused', status: 403, reason: 'the Host header names another address' });
      assert.equal(gateOf(request(PROOF_PATH, { host }), key).kind, 'refused');
    }
    const hostless: GateRequest = { method: 'GET', path: '/', query: new URLSearchParams(), headers: new Map(Object.entries(cookie)) };
    assert.equal(gateOf(hostless, key).kind, 'refused');
  });

  it('refuses another site\'s Origin or Sec-Fetch-Site, and lets the page\'s own through', () => {
    const { key, cookie } = opened();
    for (const headers of [{ origin: 'https://evil.example' }, { origin: 'http://127.0.0.1:9999' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
      assert.deepEqual(gateOf(request('/api/read', { ...cookie, ...headers }), key), { kind: 'refused', status: 403, reason: 'the request came from another site' });
      assert.equal(gateOf(request(PROOF_PATH, headers), key).kind, 'refused');
    }
    assert.equal(gateOf(request('/api/read', { ...cookie, origin: `http://localhost:${PORT}`, 'sec-fetch-site': 'same-origin' }), key).kind, 'through');
  });

  it('refuses a cookie write with no Origin, and lets one from the page through', () => {
    const { key, cookie } = opened();
    assert.deepEqual(gateOf(request('/api/act', cookie, 'POST'), key), { kind: 'refused', status: 403, reason: 'a write needs the page\'s own Origin' });
    assert.equal(gateOf(request('/api/act', { ...cookie, origin: `http://127.0.0.1:${PORT}` }, 'POST'), key).kind, 'through');
  });

  it('lets a bearer POST through with no Origin, since a browser never sends a bearer unasked', () => {
    const { key } = opened();
    assert.deepEqual(gateOf(request('/api/open-code', { authorization: bearer(TOKEN) }, 'POST'), key), { kind: 'through', by: 'bearer' });
  });

  it('lets a hook call through on its nonce and MAC alone, to be checked by the hook route', () => {
    const { key } = opened();
    assert.deepEqual(gateOf(request(HOOK_PATH, SIGNED, 'POST'), key), { kind: 'through', by: 'hook' });
    assert.deepEqual(gateOf(request(HOOK_PATH, { ...SIGNED, 'sec-fetch-site': 'none' }, 'POST'), key), { kind: 'through', by: 'hook' });
  });

  it('refuses a hook call from a page, with a cookie, or with the token, whatever it is signed with', () => {
    const { key, cookie } = opened();
    const fromPage = { kind: 'refused', status: 403, reason: 'a hook call comes from a program, never a page' };
    for (const headers of [{ origin: `http://127.0.0.1:${PORT}` }, { 'sec-fetch-site': 'same-origin' }, cookie]) {
      assert.deepEqual(gateOf(request(HOOK_PATH, { ...SIGNED, ...headers }, 'POST'), key), fromPage);
    }
    const withToken = gateOf(request(HOOK_PATH, { ...SIGNED, authorization: bearer(TOKEN) }, 'POST'), key);
    assert.deepEqual(withToken, { kind: 'refused', status: 403, reason: 'a hook call is signed with the hook key, never the token' });
  });

  it('refuses a hook call that is not a POST, or lacks a nonce or MAC of the wire\'s shape', () => {
    const { key } = opened();
    assert.deepEqual(gateOf(request(HOOK_PATH, SIGNED, 'GET'), key), { kind: 'refused', status: 403, reason: 'a hook call is a POST' });
    const unsigned = { kind: 'refused', status: 401, reason: 'a hook call needs its nonce and MAC' };
    for (const headers of [{}, { [HOOK_NONCE_HEADER]: NONCE }, { [HOOK_MAC_HEADER]: MAC }, { ...SIGNED, [HOOK_MAC_HEADER]: 'short' }, { ...SIGNED, [HOOK_NONCE_HEADER]: `${NONCE}=` }]) {
      assert.deepEqual(gateOf(request(HOOK_PATH, headers, 'POST'), key), unsigned);
    }
  });

  it('refuses a hook call to another Host before it looks at the call', () => {
    const { key } = opened();
    const verdict = gateOf(request(HOOK_PATH, { ...SIGNED, host: 'evil.example:4321' }, 'POST'), key);
    assert.deepEqual(verdict, { kind: 'refused', status: 403, reason: 'the Host header names another address' });
  });

  it('spends no open code on a POST to /open', () => {
    const { key } = opened();
    const code = key.credentials.issueOneTimeCode();
    assert.equal(gateOf(request(OPEN_PATH, { origin: `http://127.0.0.1:${PORT}` }, 'POST', `c=${code}`), key).kind, 'refused');
    assert.equal(gateOf(request(OPEN_PATH, {}, 'GET', `c=${code}`), key).kind, 'through');
  });
});

describe('browserCookieOf', () => {
  it('sets the port\'s cookie out of scripts\' reach and off other sites\' requests', () => {
    assert.equal(browserCookieOf(PORT, 'value'), 'teamrig-serve-4321=value; HttpOnly; SameSite=Strict; Path=/');
  });
});
