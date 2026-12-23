import { timingSafeEqual } from 'node:crypto';

/** The only address the listener binds: a callback never leaves the machine. */
export const LOOPBACK_HOST = '127.0.0.1';

/** The only path the listener answers. */
export const CALLBACK_PATH = '/callback';

/** How one browser redirect ends a sign-in: a code to redeem, or refused (sign in again). */
export type CallbackOutcome =
  | { readonly kind: 'code'; readonly code: string }
  /** The state was missing or wrong (D1: it consumes the sign-in), the site said no, or no code came. */
  | { readonly kind: 'refused'; readonly why: 'state' | 'denied' | 'no-code' };

/** What the listener ended with: the redirect's outcome, or no redirect within the wait. */
export type CallbackResult = CallbackOutcome | { readonly kind: 'timeout' };

/** What the listener does with one request: not ours (404, the wait goes on), or the sign-in's one redirect. */
export type CallbackVerdict = { readonly kind: 'ignore' } | { readonly kind: 'answer'; readonly outcome: CallbackOutcome };

/** The parts of a request the judge reads. */
export interface CallbackRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly host: string | undefined;
}

/** Whether two states are the same, in time that does not hint how much of a wrong one matched. */
function sameState(sent: string, back: string): boolean {
  const a = Buffer.from(sent, 'utf8');
  const b = Buffer.from(back, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The outcome of a redirect's query against the state the sign-in sent: also the paste-back's check (D2), so a
 * pasted URL is held to the listener's rule. A missing or wrong state refuses before anything else is read.
 */
export function judgeRedirect(query: URLSearchParams, state: string): CallbackOutcome {
  const back = query.get('state');
  if (back === null || !sameState(state, back)) {
    return { kind: 'refused', why: 'state' };
  }
  if (query.has('error')) {
    return { kind: 'refused', why: 'denied' };
  }
  const code = query.get('code');
  return code === null || code === '' ? { kind: 'refused', why: 'no-code' } : { kind: 'code', code };
}

/**
 * What the listener on `port` does with a request (D1, A5): only a GET of /callback whose Host names this loopback
 * port is the redirect; anything else is ignored with a 404 and the wait goes on.
 */
export function judgeCallback(request: CallbackRequest, port: number, state: string): CallbackVerdict {
  const hosts = [`${LOOPBACK_HOST}:${port}`, `localhost:${port}`];
  if (request.method !== 'GET' || request.host === undefined || !hosts.includes(request.host) || request.url === undefined) {
    return { kind: 'ignore' };
  }
  let url: URL;
  try {
    url = new URL(request.url, `http://${LOOPBACK_HOST}:${port}`);
  } catch {
    return { kind: 'ignore' };
  }
  if (url.pathname !== CALLBACK_PATH || url.host !== `${LOOPBACK_HOST}:${port}`) {
    return { kind: 'ignore' };
  }
  return { kind: 'answer', outcome: judgeRedirect(url.searchParams, state) };
}

/** The port was taken or could not be bound: the sign-in stops, naming it, and never tries another (D1). */
export class CallbackBindError extends Error {
  readonly port: number;

  constructor(port: number, reason: string) {
    super(`could not listen on ${LOOPBACK_HOST}:${port} for the sign-in's callback (${reason}); free that port, or set another oauthPort and register it with the site`);
    this.name = 'CallbackBindError';
    this.port = port;
  }
}

/** A listener waiting for its one redirect. */
export interface PendingCallback {
  /** The port it listens on: the one asked for, or the one the system chose for port 0. */
  readonly port: number;
  /** Settles at the first redirect or once the wait ends; the listener is closed by then. */
  readonly result: Promise<CallbackResult>;
  /** Stops waiting, for a sign-in that ended another way (a paste-back); the result is then a timeout. */
  close(): Promise<void>;
}

/** Listens on the loopback for a sign-in's browser redirect. */
export interface CallbackListener {
  /**
   * Binds 127.0.0.1:`port` and waits for the redirect carrying `state`, at most `waitMs`. Throws CallbackBindError
   * when the port cannot be bound.
   */
  listen(port: number, state: string, waitMs?: number): Promise<PendingCallback>;
}
