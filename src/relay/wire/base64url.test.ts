import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromBase64url, toBase64url } from './base64url.ts';

describe('base64url', () => {
  it('writes RFC 4648 section 5 with no padding', () => {
    assert.equal(toBase64url(Uint8Array.of(0xfb, 0xff)), '-_8');
    assert.equal(toBase64url(new Uint8Array(0)), '');
  });

  it('reads back what it wrote, from a view at an offset too', () => {
    const backing = Uint8Array.of(9, 9, 1, 2, 3, 9);
    const text = toBase64url(backing.subarray(2, 5));
    assert.deepEqual([...(fromBase64url(text) ?? [])], [1, 2, 3]);
  });

  it('refuses padding, the standard alphabet and characters Node would skip', () => {
    assert.equal(fromBase64url('-_8='), undefined);
    assert.equal(fromBase64url('+/8'), undefined);
    assert.equal(fromBase64url('-_ 8'), undefined);
    assert.equal(fromBase64url('-_8\n'), undefined);
  });

  it('refuses a second spelling of the same bytes', () => {
    // 'AB' and 'AA' both decode to one zero byte under a lenient reader; only 'AA' is how it is written.
    assert.deepEqual([...(fromBase64url('AA') ?? [9])], [0]);
    assert.equal(fromBase64url('AB'), undefined);
  });

  it('refuses a value of the wrong length when a length is asked', () => {
    assert.equal(fromBase64url(toBase64url(new Uint8Array(31)), 32), undefined);
    assert.equal(fromBase64url(toBase64url(new Uint8Array(32)), 32)?.length, 32);
  });
});
