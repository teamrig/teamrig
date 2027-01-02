import { isRecord, isStringArray, type JsonRecord } from '../core/guards.ts';
import type { Clock } from '../core/lock.ts';
import { NO_STORE, SECURITY_HEADERS, textAnswer, type Route } from './app.ts';
import { HOOK_CLIENT_WAIT_MS } from './hook-client.ts';
import { HOOK_ANSWER_MAC_HEADER, HOOK_MAC_HEADER, HOOK_NONCE_HEADER, hookAnswerMac, isHookRequestMac, isHookWireValue } from './hook-signing.ts';
import type { ServeReply } from './listener.ts';

/** The most a hook call's body may hold: a hook's stdin is a host's JSON for one event, far below it. */
export const HOOK_BODY_LIMIT = 1024 * 1024;

/** How long the route waits for a hook call's whole body. */
export const HOOK_BODY_WAIT_MS = 10_000;

/**
 * One hook run a client asks for: what `node main.js <argv>` would have run with, in the client's process. `env`
 * holds only the variables the route lets through; one the client did not send stays unset in the run.
 */
export interface HookCall {
  readonly argv: readonly string[];
  readonly stdin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** The client's process, which the run stands for (NodeProcessContext.callerPid). */
  readonly callerPid: number;
  /** The client's parent, where the walk up to the session starts. */
  readonly parentPid: number;
  /**
   * When the client stops waiting and runs the hook itself, in milliseconds since the epoch; never later than the
   * client's whole wait from the moment the route took the call, whatever the client sent.
   */
  readonly waitsUntil: number;
}

/**
 * What a hook run came to: what it printed and its exit code, that it was left to the client's own run (it reached an act
 * that happens only once, or the client was gone before it started), that it ran past its time and was stopped, or that
 * its thread failed or the server is closing, so nothing ran to an answer.
 */
export type HookOutcome =
  | { readonly kind: 'ran'; readonly stdout: string; readonly stderr: string; readonly exitCode: number }
  | { readonly kind: 'handed-back' }
  | { readonly kind: 'timed-out' }
  | { readonly kind: 'failed' };

/**
 * Runs one hook call apart from every other, so no run reads or leaves another's state. `left` aborts once the client
 * is gone (`ServeRequest.left`): it runs the hook itself by then, so a call not yet started is not run.
 */
export type HookRunner = (call: HookCall, left: AbortSignal) => Promise<HookOutcome>;

/** What the hook route is built from. */
export interface HookRouteParts {
  /** This start's hook key (`<kit home>/serve-hook.key`), never the service's token. */
  readonly key: string;
  /** Every `teamrig hook` command; a call naming any other word is refused. */
  readonly hookNames: ReadonlySet<string>;
  /** Whether a variable of the client's may reach the run: the hosts' session variables and those hooks read. */
  isAllowedEnv(name: string): boolean;
  /** The wall clock the client's `waitsUntil` is cut by; both ends run on this machine, so they read the same one. */
  readonly clock: Clock;
  readonly run: HookRunner;
}

/** The answer's body: what the client prints and exits with. */
export interface HookAnswer {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** A host's id on a hook line, as each host adapter's hook file writes it: lower-case words joined by dashes. */
const HOST_ID = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * `POST /api/hook` (T7567, tr-security's M1-M2): runs one hook call for a client that holds the hook key. The MAC of
 * the body is checked before a byte of it is parsed, the call must be a hook line of the closed list, the client's
 * variables are cut to the allowlist, and the answer carries its own MAC under the request's nonce, which the client
 * checks before it prints anything. Every refusal is unsigned plain text, which the client takes as a failure and
 * runs the hook in its own process, so a refusal never answers for a guard.
 */
export function hookRoute(parts: HookRouteParts): Route {
  return async (request) => {
    if (request.method !== 'POST') {
      return textAnswer(405, 'POST only\n');
    }
    const nonce = request.headers.get(HOOK_NONCE_HEADER);
    const mac = request.headers.get(HOOK_MAC_HEADER);
    if (!isHookWireValue(nonce) || !isHookWireValue(mac)) {
      return textAnswer(401, 'a hook call is signed\n');
    }
    const body = await request.readBody(HOOK_BODY_LIMIT, HOOK_BODY_WAIT_MS);
    if (body.kind === 'too-large') {
      return textAnswer(413, 'the hook call is too large\n');
    }
    if (body.kind === 'failed') {
      return textAnswer(408, 'the hook call did not come whole\n');
    }
    if (!isHookRequestMac(parts.key, nonce, body.bytes, mac)) {
      return textAnswer(401, 'the hook call is not signed with this service\'s key\n');
    }
    const call = hookCallOf(body.bytes, parts);
    if (call === undefined) {
      return textAnswer(400, 'no hook call\n');
    }
    const outcome = await parts.run(call, request.left);
    if (outcome.kind === 'handed-back') {
      return textAnswer(409, 'the hook runs in its own process\n');
    }
    if (outcome.kind === 'timed-out') {
      return textAnswer(504, 'the hook ran past its time\n');
    }
    if (outcome.kind === 'failed') {
      return textAnswer(502, 'the hook did not run to an answer\n');
    }
    const answer: HookAnswer = { stdout: outcome.stdout, stderr: outcome.stderr, exitCode: outcome.exitCode };
    return signedAnswer(parts.key, nonce, `${JSON.stringify(answer)}\n`);
  };
}

/** The answer, signed over the exact text sent. */
function signedAnswer(key: string, nonce: string, body: string): ServeReply {
  const headers = { ...SECURITY_HEADERS, ...NO_STORE, 'content-type': 'application/json; charset=utf-8', [HOOK_ANSWER_MAC_HEADER]: hookAnswerMac(key, nonce, body) };
  return { kind: 'answer', status: 200, headers, body };
}

/** The call the body holds, or undefined for anything else: no JSON, a field missing or of another type, no hook line. */
function hookCallOf(bytes: Uint8Array, parts: Pick<HookRouteParts, 'hookNames' | 'isAllowedEnv' | 'clock'>): HookCall | undefined {
  const value = parsedJson(bytes);
  if (!isRecord(value)) {
    return undefined;
  }
  const { argv, stdin, cwd, env, callerPid, parentPid, waitsUntil } = value;
  if (!isStringArray(argv) || !isHookLine(argv, parts.hookNames) || typeof stdin !== 'string' || !isFolderText(cwd)) {
    return undefined;
  }
  if (!isRecord(env) || !isPid(callerPid) || !isPid(parentPid) || !isWholeNumber(waitsUntil)) {
    return undefined;
  }
  const allowed = allowedEnvOf(env, parts.isAllowedEnv);
  if (allowed === undefined) {
    return undefined;
  }
  return { argv, stdin, cwd, env: allowed, callerPid, parentPid, waitsUntil: Math.min(waitsUntil, parts.clock.now() + HOOK_CLIENT_WAIT_MS) };
}

function parsedJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

/** `hook <name>.. --host <id>`, every name one of the closed list, as each host's hook file writes it. */
function isHookLine(argv: readonly string[], hookNames: ReadonlySet<string>): boolean {
  const names = argv.slice(1, -2);
  const [first] = argv;
  const [flag, host] = argv.slice(-2);
  return first === 'hook' && names.length > 0 && names.every((name) => hookNames.has(name)) && flag === '--host' && host !== undefined && HOST_ID.test(host);
}

/** A folder's text: some text, and no NUL, which no path holds and a program start refuses. */
function isFolderText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}

function isPid(value: unknown): value is number {
  return isWholeNumber(value) && value > 0;
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** The variables the allowlist lets through; undefined when one holds no text, so a malformed call runs nothing. */
function allowedEnvOf(env: JsonRecord, isAllowed: (name: string) => boolean): Readonly<Record<string, string>> | undefined {
  const allowed: [string, string][] = [];
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.includes('\0')) {
      return undefined;
    }
    if (isAllowed(name)) {
      allowed.push([name, value]);
    }
  }
  // fromEntries defines each as an own property, so no name, `__proto__` included, reaches the object's prototype.
  return Object.fromEntries(allowed);
}
