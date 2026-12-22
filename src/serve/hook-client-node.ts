import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { HOOK_ANSWER_MAC_HEADER } from './hook-signing.ts';
import type { HookClientPorts, HookClientReply, HookClientRequest } from './hook-client.ts';

/** The loopback address the service listens on alone (node-listener.ts `LOOPBACK`, not imported: it loads the server). */
const LOOPBACK = '127.0.0.1';

/** The most of an answer the client reads: a hook prints a few lines; a service past this is not answering a hook. */
export const HOOK_ANSWER_LIMIT = 4 * 1024 * 1024;

/**
 * Sends one request on `node:http` and resolves with the reply, or undefined on any failure: no connection, no whole
 * reply within the time, or a body past {@link HOOK_ANSWER_LIMIT}. No keep-alive agent, so no idle socket holds the
 * hook's process open after its answer.
 */
export function nodeHookSend(sent: HookClientRequest, limit = HOOK_ANSWER_LIMIT): Promise<HookClientReply | undefined> {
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
        const mac = response.headers[HOOK_ANSWER_MAC_HEADER];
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
