import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isRecord } from '../core/guards.ts';
import { OPEN_CODE_PATH } from './app.ts';
import { PROOF_NONCE_KEY, PROOF_PATH } from './gate.ts';
import type { Listening, LocalListener, ServeHandler, ServeReply, ServeRequest } from './listener.ts';

/** The only address the service binds: this machine's loopback, reached by no other machine. */
export const LOOPBACK = '127.0.0.1';

/** How long a second start waits for a recorded service's proof before it starts a new one. */
const PROOF_WAIT_MS = 2_000;

/** The service's socket on `node:http`, bound to {@link LOOPBACK} alone. */
export const nodeLocalListener: LocalListener = {
  listen(port, handler) {
    const server = createServer((request, response) => {
      void answer(request, response, handler);
    });
    return new Promise<Listening>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, LOOPBACK, () => {
        server.off('error', reject);
        const address: AddressInfo | string | null = server.address();
        const bound = address !== null && typeof address === 'object' ? address.port : port;
        resolve({
          port: bound,
          close: () => {
            server.closeAllConnections();
            return new Promise<void>((done) => server.close(() => done()));
          },
        });
      });
    });
  },
};

/** A recorded service's answer to `/proof`, or undefined when nothing answers in time or it refuses. */
export async function nodeAskProof(port: number, nonce: string): Promise<string | undefined> {
  const url = new URL(`http://${LOOPBACK}:${port}${PROOF_PATH}`);
  url.searchParams.set(PROOF_NONCE_KEY, nonce);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(PROOF_WAIT_MS), redirect: 'error' });
    return response.ok ? (await response.text()).trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A fresh open code from the service on the port, asked with the token as a bearer, or undefined when nothing answers
 * in time or it refuses. Ask only a service that proved it holds the token (`reusableService`, T7185 C4): the token
 * goes to whoever listens on the port.
 */
export async function nodeAskOneTimeCode(port: number, token: string): Promise<string | undefined> {
  try {
    const response = await fetch(`http://${LOOPBACK}:${port}${OPEN_CODE_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(PROOF_WAIT_MS),
      redirect: 'error',
    });
    if (!response.ok) {
      return undefined;
    }
    const value: unknown = await response.json();
    const code = isRecord(value) ? value['code'] : undefined;
    return typeof code === 'string' && code !== '' ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The request as the service reads it: header names in lower case, a header sent twice joined by `, `. */
export function serveRequestOf(method: string | undefined, url: string | undefined, headers: IncomingHttpHeaders): ServeRequest {
  const parsed = new URL(url ?? '/', 'http://local.invalid');
  const read = new Map<string, string>();
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) {
      read.set(name.toLowerCase(), Array.isArray(value) ? value.join(', ') : value);
    }
  }
  return { method: method ?? 'GET', path: parsed.pathname, query: parsed.searchParams, headers: read };
}

async function answer(request: IncomingMessage, response: ServerResponse, handler: ServeHandler): Promise<void> {
  let reply: ServeReply;
  try {
    reply = await handler(serveRequestOf(request.method, request.url, request.headers));
  } catch {
    // The reason may hold register text, so the caller gets none of it.
    reply = { kind: 'answer', status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'the service failed\n' };
  }
  if (reply.kind === 'answer') {
    response.writeHead(reply.status, reply.headers);
    response.end(reply.body);
    return;
  }
  response.writeHead(200, reply.headers);
  response.flushHeaders();
  const stop = reply.start({
    write(text) {
      if (!response.writableEnded && !response.destroyed) {
        response.write(text);
      }
    },
    end() {
      if (!response.writableEnded && !response.destroyed) {
        response.end();
      }
    },
  });
  response.once('close', stop);
}
