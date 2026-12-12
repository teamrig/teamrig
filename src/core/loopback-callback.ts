import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/** The only address the listener binds: a callback never leaves the machine. */
export const LOOPBACK_HOST = '127.0.0.1';

/** The only path the listener answers. */
export const CALLBACK_PATH = '/callback';

/** How long the listener waits for the browser's callback before it gives up. */
export const CALLBACK_WAIT_MS = 300_000;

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

/** The static pages the listener sends: nothing from the request is ever echoed, nothing external is loaded. */
export const CALLBACK_PAGES = {
  signedIn: 'teamrig: signed in. You can close this tab and go back to the terminal.',
  failed: 'teamrig: this sign-in did not go through. Close this tab and sign in again from the terminal.',
  notFound: 'Not found.',
} as const;

/** The headers every reply carries (A5): no Referer carries the callback URL on, nothing is cached. */
const REPLY_HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  Connection: 'close',
} as const;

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

function reply(response: ServerResponse, status: number, page: string): void {
  response.writeHead(status, REPLY_HEADERS);
  response.end(page);
}

function bind(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error): void => reject(new CallbackBindError(port, error.message));
    server.once('error', failed);
    server.listen({ port, host: LOOPBACK_HOST, exclusive: true }, () => {
      server.off('error', failed);
      const address = server.address();
      resolve(address !== null && typeof address === 'object' ? address.port : port);
    });
  });
}

/** The listener on node:http (D1, A5, A6): one redirect, then closed; no request is logged or echoed. */
export const nodeCallbackListener: CallbackListener = {
  async listen(port, state, waitMs = CALLBACK_WAIT_MS) {
    let settle: (result: CallbackResult) => void = () => undefined;
    const result = new Promise<CallbackResult>((resolve) => {
      settle = resolve;
    });
    let bound = port;
    let done = false;
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const verdict = done ? { kind: 'ignore' as const } : judgeCallback({ method: request.method, url: request.url, host: request.headers.host }, bound, state);
      if (verdict.kind === 'ignore') {
        reply(response, 404, CALLBACK_PAGES.notFound);
        return;
      }
      // The redirect is consumed at once, so a second one is ignored; the server closes once the page is sent.
      done = true;
      response.once('close', () => finish(verdict.outcome));
      reply(response, 200, verdict.outcome.kind === 'code' ? CALLBACK_PAGES.signedIn : CALLBACK_PAGES.failed);
    });
    const closed = new Promise<void>((resolve) => server.once('close', () => resolve()));
    const timer = setTimeout(() => finish({ kind: 'timeout' }), waitMs);
    function finish(outcome: CallbackResult): void {
      done = true;
      clearTimeout(timer);
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      settle(outcome);
    }
    try {
      bound = await bind(server, port);
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
    return {
      port: bound,
      result: result.then(async (outcome) => {
        await closed;
        return outcome;
      }),
      close: async () => {
        finish({ kind: 'timeout' });
        await closed;
      },
    };
  },
};
