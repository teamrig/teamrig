import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { CallbackBindError, judgeCallback, LOOPBACK_HOST, type CallbackListener, type CallbackResult } from './loopback-callback.ts';

/** How long the listener waits for the browser's callback before it gives up. */
export const CALLBACK_WAIT_MS = 300_000;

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
