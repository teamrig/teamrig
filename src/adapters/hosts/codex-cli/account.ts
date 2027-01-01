import type { HostAccount, SignedIn, SignInStatus } from '../../../plugin-api/index.ts';

/** What `codex login status` prints when no login is held. */
const NOT_LOGGED_IN = /\bnot logged in\b/i;

/**
 * Codex CLI's sign-in, read from `codex login status`, which prints on stderr (measured 2026-12-22): exit 0 names the
 * login method ("Logged in using ChatGPT"), so it is `yes`; a failed run is `no` only when it says it is not logged in,
 * since a failure may be something else. Both streams are read, so a release that moves the line to stdout reads the same.
 */
export const hostAccount: HostAccount = {
  statusStep: ['login', 'status'],
  signedIn(status: SignInStatus): SignedIn {
    if (NOT_LOGGED_IN.test(status.stderr) || NOT_LOGGED_IN.test(status.stdout)) return 'no';
    return status.exitCode === 0 ? 'yes' : 'unknown';
  },
  signIn: 'run codex login',
};
