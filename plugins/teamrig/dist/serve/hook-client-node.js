import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Agent, request } from 'node:http';
import { HOOK_ANSWER_MAC_HEADER } from "./hook-signing.js";
import { askServe, isServedHook, servePathsOf } from "./hook-client.js";
/**
 * Asks the running service to run the hook line `argv` with `stdin`: a line the entries never send is a `not-served`
 * fallback before any file is read; any other goes through {@link askServe} on the real filesystem and network.
 */
export function nodeAskServe(argv, stdin, context, ports = nodeHookClientPorts()) {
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
 * A connection to the service on `port` through `node:http`. Its agent keeps the first request's socket for the next
 * one; should that socket be gone, the agent opens another, and the request is dropped before a byte of it is written.
 * `close` destroys the agent, so no idle socket holds the hook's process open after its answer. A reply's body past
 * `limit` bytes is a failed request.
 */
export function nodeHookConnection(port, limit = HOOK_ANSWER_LIMIT) {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    let first;
    const takes = (socket) => {
        first ??= socket;
        return socket === first;
    };
    return {
        send: (sent) => sendOn({ agent, port, limit, takes }, sent),
        close: () => agent.destroy(),
    };
}
function sendOn({ agent, port, limit, takes }, sent) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (reply) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(reply);
            }
        };
        const headers = { ...sent.headers };
        if (sent.body !== undefined) {
            headers['content-length'] = String(Buffer.byteLength(sent.body));
        }
        const asked = request({ host: LOOPBACK, port, path: sent.path, method: sent.method, headers, agent }, (response) => {
            const chunks = [];
            let size = 0;
            response.on('data', (chunk) => {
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
        // Nothing is written before this event, so a request given another socket than the first leaves no byte on it.
        asked.once('socket', (socket) => {
            if (takes(socket)) {
                asked.end(sent.body);
                return;
            }
            asked.destroy();
            finish(undefined);
        });
    });
}
/** The client's ports on the real filesystem, network and clock. */
export function nodeHookClientPorts() {
    return {
        readText: async (path) => {
            try {
                return await readFile(path, 'utf8');
            }
            catch {
                return undefined;
            }
        },
        connect: (port) => nodeHookConnection(port),
        mint: () => randomBytes(32).toString('base64url'),
        now: () => performance.now(),
    };
}
