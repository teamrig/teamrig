import { tokenCheckDigitsOf } from '../core/token-check-digits.ts';

/** A random-looking 30-character token body, no real token's. */
const BODY = 'Zq8Lm2Nx5Rt7Vw1Yb4Cd6Fg9Hj3Kp0';

/**
 * A classic personal GitHub token GitHub could have issued: its check digits hold, so the redactor files a rotation for
 * it (T4805). Built at run time so the repository's own scans see no secret shape; `body` must be 30 letters and digits.
 */
export function issuedGithubToken(body: string = BODY): string {
  return ['gh', 'p_', body, tokenCheckDigitsOf(body)].join('');
}
