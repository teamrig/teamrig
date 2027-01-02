import { join } from 'node:path';
import { resolveKitHome, SERVE_HOOK_KEY, SERVE_RECORD, type Env } from '../core/home.ts';
import { isRecord } from '../core/guards.ts';
import { isProof } from './credentials.ts';
import { PROOF_NONCE_KEY, PROOF_PATH } from './gate.ts';
import { hookEnvAllows } from './hook-env.ts';
import { parseHookKeyFile, type HookKeyFile } from './hook-key-file.ts';
import { HOOK_ANSWER_MAC_HEADER, HOOK_MAC_HEADER, HOOK_NONCE_HEADER, HOOK_PATH, hookRequestMac, isHookAnswerMac } from './hook-signing.ts';
import { parseServeRecord } from './record.ts';

/**
 * The client side of `POST /api/hook` (T7567, slice 3): a hook's entry asks the running `teamrig serve` to run the hook
 * with its modules already loaded, and runs it in its own process when the service cannot answer. A failure of any
 * kind, a service that is not there, that cannot prove it holds the serve record's token, that publishes no variable
 * allowlist beside its hook key or not the contract this client knows, that refuses or that answers without the hook
 * key's MAC, is a fallback and never an answer, so a guard never lets a call through on a failure.
 */

/**
 * The hooks the entries send to the service: the ones every tool call or prompt runs. A client that gave up waiting runs
 * the hook itself while the service may still be running it, so a served run never does a thing that may happen only
 * once: it asks `mayActOnce` right before it, and is handed back to its client. State that a later event also writes it
 * writes only while its client waits: it asks `mayWriteState` before each attempt. What a served run may still write is
 * listed per hook in src/cli/served-hook-writes.test.ts, which a hook added here must join. A hook that changes a
 * session's state once (session-start, stop, restore-track, pre-compact, effort-writeback, the subagent hooks) or waits
 * long (refresh-wake's 90 s rewake) stays in its own process.
 */
export const SERVED_HOOKS: ReadonlySet<string> = new Set([
  'guards',
  'push-guard',
  'package-guard',
  'secret-guard',
  'db-write-guard',
  'exec-guard',
  'pass-record-guard',
  'install-guard',
  'service-role-guard',
  'picker-guard',
  'readonly-allow',
  'route-allow',
  'sandbox-writer',
  'cold-send',
  'helper-gate',
  'after',
  'secret-redact',
  'loop-nudge',
  'missing-cli',
  'failed-send',
  'route-reminder',
  'tool-end',
  'tab-status',
]);

/** A host's id on a hook line, as the service's route takes it (hook-route.ts `HOST_ID`). */
const HOST_ID = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * Whether `argv` is a hook line the entries send to the service: `hook <name>.. --host <id>`, every name one of
 * {@link SERVED_HOOKS}, the shape the route takes. A line with `--host-event` or any other word runs in-process.
 */
export function isServedHook(argv: readonly string[]): boolean {
  const [first] = argv;
  const names = argv.slice(1, -2);
  const [flag, host] = argv.slice(-2);
  return first === 'hook' && names.length > 0 && names.every((name) => SERVED_HOOKS.has(name)) && flag === '--host' && host !== undefined && HOST_ID.test(host);
}

/**
 * How long the client waits for the service, proof and answer together: well under the hosts' 15 s hook deadline, so a
 * stuck service leaves the run in its own process the time it needs (tr-security's nit, T7582).
 */
export const HOOK_CLIENT_WAIT_MS = 3_500;

/** One hook run the client asks for; the route's body (hook-route.ts `HookCall`) but for its variables, cut before it is sent. */
export interface HookClientCall {
  readonly argv: readonly string[];
  readonly stdin: string;
  readonly cwd: string;
  /** The client's variables; only those the service's published allowlist names are sent (T7731, C1). */
  readonly env: NodeJS.ProcessEnv;
  readonly callerPid: number;
  readonly parentPid: number;
}

/** One request on a {@link HookConnection}. */
export interface HookClientRequest {
  readonly method: 'GET' | 'POST';
  /** The path with its query. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
}

/** The service's reply: its status, the answer MAC header if any, and the exact bytes of its body. */
export interface HookClientReply {
  readonly status: number;
  readonly answerMac: string | undefined;
  readonly body: Uint8Array;
}

/**
 * One connection to the loopback address, held for one ask: every request on it reaches the process that answered the
 * first, so a proof holds for what is sent after it (T7732, S1).
 */
export interface HookConnection {
  /**
   * The reply, or undefined when nothing answered in time, the connection failed or the body ran past its cap. Once
   * the connection is lost, a request sends nothing and gives undefined; it never opens another.
   */
  send(request: HookClientRequest): Promise<HookClientReply | undefined>;
  /** Ends the connection, so it holds no process open. */
  close(): void;
}

/** What the client reads and sends through. */
export interface HookClientPorts {
  /** A file's text, or undefined when it cannot be read. */
  readText(path: string): Promise<string | undefined>;
  /** A connection to the service on `port`, opened by its first request. */
  connect(port: number): HookConnection;
  /** A fresh nonce: 32 random bytes, base64url. */
  mint(): string;
  /** Milliseconds on a clock that only moves forward. */
  now(): number;
  /** Milliseconds since the epoch, which the service's threads read too. */
  wallNow(): number;
}

/** Why the client runs a hook in its own process; `not-served` is a line the entries never send (see {@link isServedHook}). */
export type HookFallbackReason = 'not-served' | 'no-record' | 'no-key' | 'no-proof' | 'unreachable' | 'refused' | 'unsigned' | 'malformed';

/** What asking the service came to. */
export type HookAsk =
  | { readonly kind: 'answered'; readonly stdout: string; readonly stderr: string; readonly exitCode: number }
  | { readonly kind: 'fallback'; readonly reason: HookFallbackReason };

/** Where the service's record and hook key are, from the caller's variables and home folder. */
export function servePathsOf(env: Env, userHome: string): { readonly record: string; readonly key: string } {
  const kitHome = resolveKitHome(env, userHome);
  return { record: join(kitHome, SERVE_RECORD), key: join(kitHome, SERVE_HOOK_KEY) };
}

function fallback(reason: HookFallbackReason): HookAsk {
  return { kind: 'fallback', reason };
}

/**
 * Asks the running service to run `call`. The service must first prove it holds the serve record's token, as a second
 * `teamrig serve` start asks (T7185, C4), and the call goes on the connection that carried the proof, so no hook input
 * reaches a stranger who took a dead service's port, before the proof or after it (T7732, S1); the call is then signed
 * with the hook key under a fresh nonce, and the answer is taken only with its MAC under that nonce.
 */
export async function askServe(call: HookClientCall, paths: { readonly record: string; readonly key: string }, ports: HookClientPorts): Promise<HookAsk> {
  const recordText = await ports.readText(paths.record);
  const record = recordText === undefined ? undefined : parseServeRecord(recordText);
  if (record === undefined) {
    return fallback('no-record');
  }
  const keyText = await ports.readText(paths.key);
  const keyFile = keyText === undefined ? undefined : parseHookKeyFile(keyText);
  if (keyFile === undefined) {
    return fallback('no-key');
  }
  const connection = ports.connect(record.port);
  try {
    return await askOn(connection, call, record.token, keyFile, ports);
  } finally {
    connection.close();
  }
}

/** The proof and then the call, both on `connection`, within {@link HOOK_CLIENT_WAIT_MS} together. */
async function askOn(connection: HookConnection, call: HookClientCall, token: string, keyFile: HookKeyFile, ports: HookClientPorts): Promise<HookAsk> {
  const { key } = keyFile;
  const deadline = ports.now() + HOOK_CLIENT_WAIT_MS;
  const left = (): number => Math.max(0, deadline - ports.now());

  const proofNonce = ports.mint();
  const proof = await connection.send({ method: 'GET', path: `${PROOF_PATH}?${PROOF_NONCE_KEY}=${proofNonce}`, headers: {}, timeoutMs: left() });
  if (proof === undefined) {
    return fallback('unreachable');
  }
  if (proof.status !== 200 || !isProof(token, proofNonce, new TextDecoder().decode(proof.body).trim())) {
    return fallback('no-proof');
  }

  const nonce = ports.mint();
  // One rest for both ends: the service is told the moment this request gives up, never a later one (T8481, C5).
  const rest = left();
  const waitsUntil = Math.floor(ports.wallNow() + rest);
  const body = JSON.stringify({ ...call, env: sentEnvOf(call.env, hookEnvAllows(keyFile.env)), waitsUntil });
  const headers = { 'content-type': 'application/json', [HOOK_NONCE_HEADER]: nonce, [HOOK_MAC_HEADER]: hookRequestMac(key, nonce, body) };
  const reply = await connection.send({ method: 'POST', path: HOOK_PATH, headers, body, timeoutMs: rest });
  if (reply === undefined) {
    return fallback('unreachable');
  }
  if (reply.status !== 200) {
    return fallback('refused');
  }
  if (reply.answerMac === undefined || !isHookAnswerMac(key, nonce, reply.body, reply.answerMac)) {
    return fallback('unsigned');
  }
  const answer = answerOf(reply.body);
  return answer === undefined ? fallback('malformed') : { kind: 'answered', ...answer };
}

/** The answer the body holds: `{ stdout, stderr, exitCode }`, or undefined for anything else. */
function answerOf(bytes: Uint8Array): { readonly stdout: string; readonly stderr: string; readonly exitCode: number } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { stdout, stderr, exitCode } = value;
  if (typeof stdout !== 'string' || typeof stderr !== 'string' || typeof exitCode !== 'number' || !Number.isSafeInteger(exitCode)) {
    return undefined;
  }
  return { stdout, stderr, exitCode };
}

/**
 * The caller's variables as the call carries them: those that hold text and that `allows` lets through, so a token or
 * key the service would drop never crosses the socket (T7731, C1).
 */
export function sentEnvOf(env: NodeJS.ProcessEnv, allows: (name: string) => boolean): Readonly<Record<string, string>> {
  const sent: [string, string][] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && allows(name)) {
      sent.push([name, value]);
    }
  }
  return Object.fromEntries(sent);
}
