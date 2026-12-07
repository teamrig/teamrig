import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { listening, stopped } from './local-server.ts';

describe('listening', () => {
  it('answers each request on a connection of its own, closed with the answer, never a kept-alive one (T5576)', async () => {
    const sockets = new Set<Socket>();
    const server = createServer((request, response) => {
      sockets.add(request.socket);
      response.end('ok');
    });
    const base = await listening(server);
    try {
      const first = await fetch(`${base}/one`);
      await first.text();
      const second = await fetch(`${base}/two`, { method: 'POST', body: 'x' });
      await second.text();
      assert.deepEqual([first.headers.get('connection'), second.headers.get('connection'), sockets.size], ['close', 'close', 2]);
    } finally {
      await stopped(server);
    }
  });
});
