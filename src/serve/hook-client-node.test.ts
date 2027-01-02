import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENV, SERVE_RECORD } from '../core/home.ts';
import { systemClock } from '../core/lock.ts';
import { HOOK_COMMANDS } from '../hooks/exec-guard.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { serveApp, textAnswer } from './app.ts';
import { ServeCredentials } from './credentials.ts';
import { askServe, type HookClientCall, type HookClientPorts, type HookClientReply, type HookClientRequest } from './hook-client.ts';
import { nodeAskServe, nodeHookClientPorts, nodeHookConnection, type HookProcessContext } from './hook-client-node.ts';
import { hookEnvListOf } from './hook-env.ts';
import { hookKeyFileText } from './hook-key-file.ts';
import { hookRoute, type HookCall } from './hook-route.ts';
import { nodeLocalListener } from './node-listener.ts';
import { serveRecordText } from './record.ts';

/** Built from parts at run time, so no file holds a secret-shaped value whole. */
const secretOf = (...parts: readonly string[]): string => parts.join('-');
const TOKEN = secretOf('service', 'token', '0123456789abcdef');
const KEY = secretOf('hook', 'key', '0123456789abcdefghij');
const PATHS = { record: '/kit/serve.json', key: '/kit/serve-hook.key' };

/** A {@link plainServer}: its port, and every connection it took, in order. */
interface PlainServer {
  readonly port: number;
  readonly sockets: readonly Socket[];
  readonly close: () => Promise<void>;
}

/** A plain server on a free loopback port that answers each request with `handle` and never ends an idle connection. */
async function plainServer(handle: Parameters<typeof createServer>[1]): Promise<PlainServer> {
  const server: Server = createServer({ keepAliveTimeout: 0 }, handle);
  const sockets: Socket[] = [];
  server.on('connection', (socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the server has no port');
  }
  const { port } = address;
  return {
    port,
    sockets,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** One request on a connection of its own. */
async function sendOnce(port: number, sent: HookClientRequest, limit?: number): Promise<HookClientReply | undefined> {
  const connection = nodeHookConnection(port, limit);
  try {
    return await connection.send(sent);
  } finally {
    connection.close();
  }
}

describe('askServe through node:http', () => {
  it('gets the hook run of the real service, gate and hook route included', async () => {
    let port = 0;
    const ran: HookCall[] = [];
    const credentials = new ServeCredentials(TOKEN, new FakeClock(1_000));
    const hook = hookRoute({
      key: KEY,
      hookNames: HOOK_COMMANDS,
      isAllowedEnv: (name) => name === 'TEAMRIG_TEAM',
      clock: systemClock,
      run: (call) => {
        ran.push(call);
        return Promise.resolve({ kind: 'ran', stdout: `ran ${call.argv[1] ?? ''}\n`, stderr: '', exitCode: 0 });
      },
    });
    const listening = await nodeLocalListener.listen(0, (request) => serveApp({ port, credentials, routes: new Map(), hook, fallback: async () => textAnswer(404, 'no\n') })(request));
    port = listening.port;
    const files: Record<string, string> = { [PATHS.record]: serveRecordText({ port, pid: 4242, token: TOKEN, version: '1.0.0' }), [PATHS.key]: hookKeyFileText({ key: KEY, env: hookEnvListOf([], 'linux') }) };
    const ports = { ...nodeHookClientPorts(), readText: (path: string) => Promise.resolve(files[path]) };
    const call: HookClientCall = { argv: ['hook', 'tab-status', '--host', 'claude-code'], stdin: '{}', cwd: '/work', env: { TEAMRIG_TEAM: 'a', OTHER: 'b' }, callerPid: 11, parentPid: 10 };
    let connections = 0;
    const count = (): void => {
      connections += 1;
    };
    subscribe('net.server.socket', count);
    try {
      assert.deepEqual(await askServe(call, PATHS, ports), { kind: 'answered', stdout: 'ran tab-status\n', stderr: '', exitCode: 0 });
      assert.equal(connections, 1, 'the real listener keeps the connection of the proof open for the call (T7732, S1)');
      assert.deepEqual(ran.map((one) => one.env), [{ TEAMRIG_TEAM: 'a' }]);
      files[PATHS.key] = hookKeyFileText({ key: secretOf('a', 'stale', 'key', '0123456789abcdef'), env: hookEnvListOf([], 'linux') });
      assert.deepEqual(await askServe(call, PATHS, ports), { kind: 'fallback', reason: 'refused' });
      assert.equal(ran.length, 1);
    } finally {
      unsubscribe('net.server.socket', count);
      await listening.close();
    }
  });
});

describe('nodeAskServe', () => {
  const context = (env: NodeJS.ProcessEnv): HookProcessContext => ({ env, cwd: '/work', callerPid: 11, parentPid: 10, userHome: '/users-folder/u' });
  const unread = (): HookClientPorts => ({
    readText: () => Promise.reject(new Error('read a file')),
    connect: () => {
      throw new Error('opened a connection');
    },
    mint: () => 'nonce',
    now: () => 0,
    wallNow: () => 0,
  });

  it('falls back as not-served for a line the entries never send, reading and sending nothing', async () => {
    for (const argv of [['hook', 'session-start', '--host', 'claude-code'], ['hook', 'guards', '--host-event', 'x'], ['list']]) {
      assert.deepEqual(await nodeAskServe(argv, '{}', context({}), unread()), { kind: 'fallback', reason: 'not-served' });
    }
  });

  it('reads the record from the kit home the variables name', async () => {
    const read: string[] = [];
    const ports: HookClientPorts = {
      ...unread(),
      readText: (path) => {
        read.push(path);
        return Promise.resolve(undefined);
      },
    };
    const asked = await nodeAskServe(['hook', 'guards', '--host', 'codex'], '{}', context({ [ENV.home]: join('/kit-home') }), ports);
    assert.deepEqual(asked, { kind: 'fallback', reason: 'no-record' });
    assert.deepEqual(read, [join('/kit-home', SERVE_RECORD)]);
  });

  it('finds no record in an empty kit home on the real filesystem', async () => {
    const home = await mkdtemp(join(tmpdir(), 'hook-client-'));
    try {
      assert.deepEqual(await nodeAskServe(['hook', 'tab-status', '--host', 'claude-code'], '{}', context({ [ENV.home]: home })), { kind: 'fallback', reason: 'no-record' });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('nodeHookConnection', () => {
  it('reads the status, the answer MAC header and the exact body', async () => {
    const server = await plainServer((request, response) => {
      response.writeHead(200, { 'x-teamrig-hook-answer-mac': 'mac-value' });
      request.pipe(response);
    });
    try {
      const reply = await sendOnce(server.port, { method: 'POST', path: '/api/hook', headers: {}, body: 'héllo', timeoutMs: 2_000 });
      assert.ok(reply !== undefined);
      assert.equal(reply.status, 200);
      assert.equal(reply.answerMac, 'mac-value');
      assert.equal(new TextDecoder().decode(reply.body), 'héllo');
    } finally {
      await server.close();
    }
  });

  it('gives undefined when nothing listens', async () => {
    const server = await plainServer(() => undefined);
    const { port } = server;
    await server.close();
    assert.equal(await sendOnce(port, { method: 'GET', path: '/proof', headers: {}, timeoutMs: 2_000 }), undefined);
  });

  it('gives undefined when no whole answer comes in time', async () => {
    const server = await plainServer((_request, response) => {
      response.writeHead(200);
      response.write('half');
    });
    try {
      assert.equal(await sendOnce(server.port, { method: 'GET', path: '/proof', headers: {}, timeoutMs: 100 }), undefined);
    } finally {
      await server.close();
    }
  });

  it('gives undefined for a body past the limit', async () => {
    const server = await plainServer((_request, response) => {
      response.writeHead(200);
      response.end('x'.repeat(64));
    });
    try {
      assert.equal(await sendOnce(server.port, { method: 'GET', path: '/proof', headers: {}, timeoutMs: 2_000 }, 16), undefined);
    } finally {
      await server.close();
    }
  });

  it('writes no byte of the call to another connection once the one of the proof is gone (T7732, S1)', async () => {
    const asked: string[] = [];
    const server = await plainServer((request, response) => {
      asked.push(request.method ?? '');
      response.writeHead(200, { connection: 'close' });
      response.end('ok');
    });
    const connection = nodeHookConnection(server.port);
    try {
      const proof = await connection.send({ method: 'GET', path: '/proof', headers: {}, timeoutMs: 2_000 });
      assert.equal(proof?.status, 200);
      assert.equal(await connection.send({ method: 'POST', path: '/api/hook', headers: {}, body: 'the hook input', timeoutMs: 2_000 }), undefined);
    } finally {
      connection.close();
      await server.close();
    }
    assert.deepEqual(asked, ['GET']);
    assert.ok(server.sockets.slice(1).every((socket) => socket.bytesRead === 0));
  });

  it('leaves no connection open after close, so an idle one holds no process (T7732, S1)', async () => {
    const server = await plainServer((_request, response) => response.end('ok'));
    const connection = nodeHookConnection(server.port);
    try {
      assert.equal((await connection.send({ method: 'GET', path: '/proof', headers: {}, timeoutMs: 2_000 }))?.status, 200);
      const [socket] = server.sockets;
      assert.ok(socket !== undefined);
      assert.equal(socket.destroyed, false);
      const closed = once(socket, 'close');
      connection.close();
      await closed;
      assert.equal(server.sockets.length, 1);
    } finally {
      connection.close();
      await server.close();
    }
  });
});
