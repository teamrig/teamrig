import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { crc32Of } from './crc32.ts';

describe('crc32Of', () => {
  it('gives the standard check value for "123456789"', () => {
    assert.equal(crc32Of('123456789'), 0xcbf43926);
  });

  it('is 0 for the empty text', () => {
    assert.equal(crc32Of(''), 0);
  });

  it("equals zlib's CRC32 for ASCII, multi-byte UTF-8 and every byte value", () => {
    const everyByte = String.fromCharCode(...Array.from({ length: 128 }, (_, code) => code));
    for (const text of ['Zq8Lm2Nx5Rt7Vw1Yb4Cd6Fg9Hj3Kp0', 'a1'.repeat(18), 'naïve – 字', everyByte]) {
      assert.equal(crc32Of(text), crc32(text), text.slice(0, 12));
    }
  });
});
