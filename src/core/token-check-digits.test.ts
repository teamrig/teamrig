import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { failsTokenCheckDigits, tokenCheckDigitsOf } from './token-check-digits.ts';

// Tokens are built at run time so the repository's own scans see no secret shape here.
const join = (...parts: string[]): string => parts.join('');
const BODY = 'Zq8Lm2Nx5Rt7Vw1Yb4Cd6Fg9Hj3Kp0';

describe('tokenCheckDigitsOf', () => {
  it("writes the body's CRC32 in base 62, digits then capitals then small letters, padded to six", () => {
    const digits = tokenCheckDigitsOf(BODY);
    assert.match(digits, /^[0-9A-Za-z]{6}$/);
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    const value = [...digits].reduce((sum, digit) => sum * 62 + alphabet.indexOf(digit), 0);
    assert.equal(value, crc32(BODY));
  });

  it('pads a small checksum with leading zeros', () => {
    // CRC32 of the empty text is 0, the smallest checksum there is.
    assert.equal(tokenCheckDigitsOf(''), '000000');
  });
});

describe('failsTokenCheckDigits', () => {
  const issued = (prefix: string): string => join(prefix, BODY, tokenCheckDigitsOf(BODY));

  it('passes a token of each classic prefix whose last six are its check digits', () => {
    for (const prefix of ['gh' + 'p_', 'gh' + 'o_', 'gh' + 'u_', 'gh' + 's_', 'gh' + 'r_']) {
      assert.equal(failsTokenCheckDigits(issued(prefix)), false, prefix);
    }
  });

  it('fails a token whose check digits are wrong: a repeated pair, one copied character, one digit changed', () => {
    const changed = issued('gh' + 'p_');
    const last = changed.endsWith('A') ? 'B' : 'A';
    for (const token of [join('gh', 'p_', 'a1'.repeat(18)), join('gh', 'p_', 'x'.repeat(36)), join(changed.slice(0, -1), last)]) {
      assert.equal(failsTokenCheckDigits(token), true);
    }
  });

  it('judges any other length and the fine-grained shape issued, so a real token is never passed over', () => {
    const tooLong = join('gh', 'p_', 'a1'.repeat(18), 'a');
    const fineGrained = join('github', '_pat_', 'a'.repeat(22), '_', 'b'.repeat(59));
    for (const token of [tooLong, fineGrained, join('gh', 'p_', 'a1'.repeat(17)), 'plain text']) {
      assert.equal(failsTokenCheckDigits(token), false, token.slice(0, 12));
    }
  });
});
