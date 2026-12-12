import type { CallbackListener } from './loopback-callback.ts';
import type { SignInLock } from './sign-in-lock.ts';
import type { UrlOpener } from './url-opener.ts';

/**
 * What a browser sign-in (OAuth 2.0 authorization code with PKCE) needs of the machine, handed to a connector: the
 * lock that keeps one run at a time signing in, the loopback listener the browser's redirect comes back to, and the
 * opener that shows the person the site's sign-in page.
 */
export interface SignInPorts {
  readonly lock: SignInLock;
  readonly listen: CallbackListener;
  readonly open: UrlOpener;
}

/** How long the system's browser opener may take to hand the URL on before it counts as not opened. */
export const OPENER_TIMEOUT_MS = 15_000;

/** The most an opener may print before it is stopped: nothing it prints is shown or kept. */
export const OPENER_MAX_BYTES = 64 * 1024;
