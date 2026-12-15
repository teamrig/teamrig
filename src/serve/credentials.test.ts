import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { isProof, MAX_COOKIES, mintRandom, OPEN_CODE_MS, proofOf, ServeCredentials, type Mint } from './credentials.ts';

/** A mint that hands out `v1`, `v2`, ... so each spec knows the values it gets. */
function counting(): Mint {
  let next = 0;
  return () => `v${++next}`;
}

function credentials(clock = new FakeClock(1_000)): ServeCredentials {
  return new ServeCredentials('the-token', clock, counting());
}

describe('ServeCredentials', () => {
  it('knows the start\'s token and nothing else, a value of another length included', () => {
    const held = credentials();
    assert.equal(held.isToken('the-token'), true);
    for (const given of ['the-toke', 'the-token-and-more', '', null, undefined]) {
      assert.equal(held.isToken(given), false);
    }
  });

  it('swaps an open code once for a new cookie value, never the token', () => {
    const held = credentials();
    const code = held.issueOpenCode();
    const cookie = held.redeemOpenCode(code);
    assert.equal(cookie, 'v2');
    assert.notEqual(cookie, 'the-token');
    assert.equal(held.isCookie(cookie), true);
    assert.equal(held.redeemOpenCode(code), undefined, 'a replayed code is refused');
  });

  it('refuses an open code once a minute has passed, and one it never issued', () => {
    const clock = new FakeClock(1_000);
    const held = credentials(clock);
    const code = held.issueOpenCode();
    clock.advance(OPEN_CODE_MS);
    assert.equal(held.redeemOpenCode(code), undefined);
    assert.equal(held.redeemOpenCode('never-issued'), undefined);
    assert.equal(held.redeemOpenCode(null), undefined);
  });

  it('takes a code just inside its minute', () => {
    const clock = new FakeClock(1_000);
    const held = credentials(clock);
    const code = held.issueOpenCode();
    clock.advance(OPEN_CODE_MS - 1);
    assert.notEqual(held.redeemOpenCode(code), undefined);
  });

  it('takes neither the token nor an open code as a cookie', () => {
    const held = credentials();
    const code = held.issueOpenCode();
    assert.equal(held.isCookie('the-token'), false);
    assert.equal(held.isCookie(code), false);
    assert.equal(held.isCookie(undefined), false);
  });

  it('forgets the oldest cookie past its cap', () => {
    const held = credentials();
    const cookies: string[] = [];
    for (let i = 0; i <= MAX_COOKIES; i += 1) {
      const cookie = held.redeemOpenCode(held.issueOpenCode());
      assert.ok(cookie !== undefined);
      cookies.push(cookie);
    }
    assert.equal(held.isCookie(cookies[0]), false);
    assert.equal(held.isCookie(cookies[1]), true);
    assert.equal(held.isCookie(cookies[MAX_COOKIES]), true);
  });

  it('proves itself with an HMAC of the nonce that only the token\'s holder can give', () => {
    const held = credentials();
    const answer = held.proofOf('nonce-1');
    assert.equal(isProof('the-token', 'nonce-1', answer), true);
    assert.equal(isProof('the-token', 'nonce-2', answer), false);
    assert.equal(isProof('another-token', 'nonce-1', answer), false);
    assert.equal(isProof('the-token', 'nonce-1', 'short'), false);
    assert.equal(answer, proofOf('the-token', 'nonce-1'));
    assert.notEqual(answer.includes('the-token'), true);
  });
});

describe('mintRandom', () => {
  it('mints 32 random bytes, base64url, a new one each time', () => {
    const first = mintRandom();
    assert.match(first, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(mintRandom(), first);
  });
});
