import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { HOOK_ANSWER_MAC_HEADER } from './hook-signing.ts';
import { askServe, isServedHook, servePathsOf, type HookAsk, type HookClientPorts, type HookClientReply, type HookClientRequest } from './hook-client.ts';

/** The facts of the hook's own process the call carries and the paths come from. */
export interface HookProcessContext {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly callerPid: number;
  readonly parentPid: number;
  readonly userHome: string;
}

/**
 * Asks the running service to run the hook line `argv` with `stdin`: a line the entries never send is a `not-served`
 * fallback before any file is read; any other goes through {@link askServe} on the real filesystem and network.
 */
export function nodeAskServe(argv: readonly string[], stdin: string, context: HookProcessContext, ports: HookClientPorts = nodeHookClientPorts()): Promise<HookAsk> {
  if (!isServedHook(argv)) {
    return Promise.resolve({ kind: 'fallback', reason: 'not-served' });
  }
  const call = { argv, stdin, cwd: context.cwd, env: context.env, callerPid: context.callerPid, parentPid: context.parentPid };
  return askServe(call, servePathsOf(context.env, context.userHome), ports);
}

/** The loopback address the service listens on alone (node-listener.ts `LOOPBACK`, not imported: it loads the server). */
const LOOPBACK = '127.0.0.1';

/** The most of an answer the client reads: a hook prints a few lines; a service past this is not answering a hook. */
export const HOOK_ANSWER_LIMIT = 4 * 1024 * 1024;

/**
 * Sends one request on `node:http` and resolves with the reply, or undefined on any failure: no connection, no whole
 * reply within the time, or a body past {@link HOOK_ANSWER_LIMIT}. No keep-alive agent, so no idle socket holds the
 * hook's process open after its answer. `answerMacHeader` is the header, in lower case, the answer's MAC is read from.
 */
export function nodeHookSend(sent: HookClientRequest, limit = HOOK_ANSWER_LIMIT, answerMacHeader = HOOK_ANSWER_MAC_HEADER): Promise<HookClientReply | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reply: HookClientReply | undefined): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(reply);
      }
    };
    const headers: Record<string, string> = { ...sent.headers, connection: 'close' };
    if (sent.body !== undefined) {
      headers['content-length'] = String(Buffer.byteLength(sent.body));
    }
    const asked = request({ host: LOOPBACK, port: sent.port, path: sent.path, method: sent.method, headers, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) {
          asked.destroy();
          finish(undefined);
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const mac = response.headers[answerMacHeader];
        finish({ status: response.statusCode ?? 0, answerMac: typeof mac === 'string' ? mac : undefined, body: Buffer.concat(chunks) });
      });
      response.on('error', () => finish(undefined));
    });
    const timer = setTimeout(() => {
      asked.destroy();
      finish(undefined);
    }, sent.timeoutMs);
    asked.on('error', () => finish(undefined));
    asked.end(sent.body);
  });
}

/** The client's ports on the real filesystem, network and clock. */
export function nodeHookClientPorts(): HookClientPorts {
  return {
    readText: async (path) => {
      try {
        return await readFile(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    send: (sent) => nodeHookSend(sent),
    mint: () => randomBytes(32).toString('base64url'),
    now: () => performance.now(),
  };
}
