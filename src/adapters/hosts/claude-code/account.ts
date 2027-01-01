import { isRecord, type HostAccount, type SignedIn, type SignInStatus } from '../../../plugin-api/index.ts';

/** The field of `claude auth status --json` that says whether a login is held; the rest (address, organisation) is never read. */
const LOGGED_IN = 'loggedIn';

/** The JSON object `stdout` holds, whole or on one of its lines; undefined when none parses. */
function jsonObjectOf(stdout: string): Record<string, unknown> | undefined {
  for (const text of [stdout, ...stdout.split(/\r?\n/)]) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Not JSON: the next candidate is read.
    }
  }
  return undefined;
}

/**
 * Claude Code's sign-in, read from `claude auth status --json`: its `loggedIn` boolean, whatever the exit code, since a
 * signed-out run may still print it; anything else is `unknown`.
 */
export const hostAccount: HostAccount = {
  statusStep: ['auth', 'status', '--json'],
  signedIn(status: SignInStatus): SignedIn {
    const loggedIn = jsonObjectOf(status.stdout)?.[LOGGED_IN];
    if (typeof loggedIn !== 'boolean') return 'unknown';
    return loggedIn ? 'yes' : 'no';
  },
  signIn: 'run claude, then type /login',
};
