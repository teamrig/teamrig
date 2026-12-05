import { crc32Of } from './crc32.ts';

/** The digits a classic token's check digits are written in: digits, then capitals, then small letters. */
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** How many check digits close a token. */
const CHECK_DIGITS = 6;
/** The random part a token's check digits are computed over. */
const BODY = 30;
/** A classic-format token: one of its five `gh?_` prefixes, then exactly the body and the check digits. */
const CHECKED_TOKEN = new RegExp(`^gh[pousr]_([A-Za-z0-9]{${BODY}})([A-Za-z0-9]{${CHECK_DIGITS}})$`);

/**
 * The check digits the issuer closes a classic token with, for its 30-character `body`: the CRC32 (IEEE, zlib's) of the
 * body alone, the prefix left out, in base 62, padded with `0` to six. Source: the issuer's engineering blog post on its
 * new authentication token formats (2021-04-05), with the body, alphabet and padding as secret scanners check them.
 */
export function tokenCheckDigitsOf(body: string): string {
  let rest = crc32Of(body);
  let digits = '';
  while (rest > 0) {
    digits = `${BASE62[rest % 62] ?? ''}${digits}`;
    rest = Math.floor(rest / 62);
  }
  return digits.padStart(CHECK_DIGITS, '0');
}

/**
 * True only when `value` has the exact shape of a classic-format token (`ghp_`, `gho_`, `ghu_`, `ghs_` or `ghr_`, then
 * 36 letters and digits) and its last six are not the check digits of the 30 before them: it was never issued, so it
 * is a fixture, a canary or a typo. Any other length, and the fine-grained `_pat_` shape, is judged issued, so a real
 * token is never passed over.
 */
export function failsTokenCheckDigits(value: string): boolean {
  const match = CHECKED_TOKEN.exec(value);
  const body = match?.[1];
  const check = match?.[2];
  return body !== undefined && check !== undefined && tokenCheckDigitsOf(body) !== check;
}
