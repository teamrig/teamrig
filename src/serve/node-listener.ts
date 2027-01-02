import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isRecord } from '../core/guards.ts';
import { OPEN_CODE_PATH } from './app.ts';
import { PROOF_NONCE_KEY, PROOF_PATH } from './gate.ts';
import type { BodyRead, Listening, LocalListener, ServeHandler, ServeReply, ServeRequest } from './listener.ts';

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
export function serveRequestOf(
  method: string | undefined,
  url: string | undefined,
  headers: IncomingHttpHeaders,
  readBody: ServeRequest['readBody'],
  left: AbortSignal,
): ServeRequest {
  const parsed = new URL(url ?? '/', 'http://local.invalid');
  const read = new Map<string, string>();
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) {
      read.set(name.toLowerCase(), Array.isArray(value) ? value.join(', ') : value);
    }
  }
  return { method: method ?? 'GET', path: parsed.pathname, query: parsed.searchParams, headers: read, readBody, left };
}

/** The signal of {@link ServeRequest.left}: `response` closes after every answer, and before its end was sent only when the caller left. */
function leftSignal(response: ServerResponse): AbortSignal {
  const left = new AbortController();
  response.once('close', () => {
    if (!response.writableFinished) {
      left.abort();
    }
  });
  return left.signal;
}

/**
 * The body of `request`, read only when a route asks and once: a `Content-Length` past the cap is too large before a
 * byte is read, and bytes past it end the read as too large too, the rest let drain unread, so the answer still goes
 * out. Not whole within the wait, or the caller left first: failed.
 */
export function nodeBodyReader(request: IncomingMessage): ServeRequest['readBody'] {
  let reading: Promise<BodyRead> | undefined;
  return (limit, waitMs) => {
    reading ??= readBody(request, limit, waitMs);
    return reading;
  };
}

function readBody(request: IncomingMessage, limit: number, waitMs: number): Promise<BodyRead> {
  const declared = Number(request.headers['content-length'] ?? Number.NaN);
  if (declared > limit) {
    request.resume();
    return Promise.resolve({ kind: 'too-large' });
  }
  return new Promise<BodyRead>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => settle({ kind: 'failed' }), waitMs);
    const onData = (chunk: Buffer): void => {
      size += chunk.byteLength;
      if (size > limit) {
        settle({ kind: 'too-large' });
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => settle({ kind: 'read', bytes: new Uint8Array(Buffer.concat(chunks)) });
    const onFail = (): void => settle({ kind: 'failed' });
    function settle(read: BodyRead): void {
      clearTimeout(timer);
      request.off('data', onData).off('end', onEnd).off('error', onFail).off('aborted', onFail);
      if (read.kind !== 'read') {
        request.resume();
      }
      resolve(read);
    }
    request.on('data', onData).once('end', onEnd).once('error', onFail).once('aborted', onFail);
  });
}

async function answer(request: IncomingMessage, response: ServerResponse, handler: ServeHandler): Promise<void> {
  // Watched before the handler sees the request, so a caller that leaves during its first step is not missed.
  const left = leftSignal(response);
  let reply: ServeReply;
  try {
    reply = await handler(serveRequestOf(request.method, request.url, request.headers, nodeBodyReader(request), left));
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
