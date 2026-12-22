import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hookAnswerMac, hookRequestMac, isHookAnswerMac, isHookRequestMac } from './hook-signing.ts';

const KEY = 'k'.repeat(43);
const OTHER_KEY = 'o'.repeat(43);
const NONCE = 'n'.repeat(43);
const BODY = '{"argv":["hook","after","--host","claude-code"],"stdin":"{}"}';
const ANSWER = '{"stdout":"","stderr":"","exitCode":0}';

describe('hook request MAC', () => {
  it('accepts the MAC of the same body under the same nonce and key, as text or bytes', () => {
    const mac = hookRequestMac(KEY, NONCE, BODY);
    assert.equal(isHookRequestMac(KEY, NONCE, BODY, mac), true);
    assert.equal(isHookRequestMac(KEY, NONCE, Buffer.from(BODY, 'utf8'), mac), true);
  });

  it('refuses a MAC under another key, another nonce, a changed body or none at all', () => {
    const mac = hookRequestMac(KEY, NONCE, BODY);
    assert.equal(isHookRequestMac(OTHER_KEY, NONCE, BODY, mac), false);
    assert.equal(isHookRequestMac(KEY, 'm'.repeat(43), BODY, mac), false);
    assert.equal(isHookRequestMac(KEY, NONCE, `${BODY} `, mac), false);
    assert.equal(isHookRequestMac(KEY, NONCE, BODY, ''), false);
  });

  it('is a fresh value per nonce, so a request seen once signs no other', () => {
    assert.notEqual(hookRequestMac(KEY, NONCE, BODY), hookRequestMac(KEY, 'm'.repeat(43), BODY));
  });
});

describe('hook answer MAC', () => {
  it('accepts the MAC of the same answer to the same nonce and refuses a changed answer', () => {
    const mac = hookAnswerMac(KEY, NONCE, ANSWER);
    assert.equal(isHookAnswerMac(KEY, NONCE, ANSWER, mac), true);
    assert.equal(isHookAnswerMac(KEY, NONCE, ANSWER.replace('0', '2'), mac), false);
    assert.equal(isHookAnswerMac(OTHER_KEY, NONCE, ANSWER, mac), false);
  });

  it("never takes a request's MAC for an answer's, nor the other way, over the same bytes", () => {
    const request = hookRequestMac(KEY, NONCE, BODY);
    assert.equal(isHookAnswerMac(KEY, NONCE, BODY, request), false);
    assert.equal(isHookRequestMac(KEY, NONCE, BODY, hookAnswerMac(KEY, NONCE, BODY)), false);
  });

  it('tells a nonce from the bytes after it: moving a character across the seam changes the MAC', () => {
    assert.notEqual(hookAnswerMac(KEY, `${NONCE}a`, 'bc'), hookAnswerMac(KEY, NONCE, 'abc'));
  });
});
