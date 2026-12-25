import assert from 'node:assert/strict';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

/** The whole body of a request a local test server received, byte for byte. */
export function readBytes(request: IncomingMessage): Promise<Buffer> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on('end', () => done(Buffer.concat(chunks)));
  });
}

/** The whole body of a request a local test server received, as text. */
export async function readBody(request: IncomingMessage): Promise<string> {
  return (await readBytes(request)).toString('utf8');
}

/**
 * Starts `server` on a free port of this machine alone; its base URL. Every answer closes its connection, so fetch
 * never sends a request on a kept-alive socket: on a loaded host a spec can stall past the server's 5 s keep-alive
 * timeout, and a socket the server closes as fetch reuses it resets the request (T5576).
 */
export async function listening(server: Server): Promise<string> {
  server.prependListener('request', (_request: IncomingMessage, response: ServerResponse) => {
    response.setHeader('connection', 'close');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object', 'a TCP server has a port');
  return `http://127.0.0.1:${address.port}`;
}

/** Ends `server`, dropping the connections a request it never answered still holds. */
export async function stopped(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}
