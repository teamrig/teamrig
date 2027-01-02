import { isRecord, isStringArray } from "../core/guards.js";
import { NO_STORE, SECURITY_HEADERS, textAnswer } from "./app.js";
import { HOOK_ANSWER_MAC_HEADER, HOOK_MAC_HEADER, HOOK_NONCE_HEADER, hookAnswerMac, isHookRequestMac, isHookWireValue } from "./hook-signing.js";
/** The most a hook call's body may hold: a hook's stdin is a host's JSON for one event, far below it. */
export const HOOK_BODY_LIMIT = 1024 * 1024;
/** How long the route waits for a hook call's whole body. */
export const HOOK_BODY_WAIT_MS = 10_000;
/** A host's id on a hook line, as each host adapter's hook file writes it: lower-case words joined by dashes. */
const HOST_ID = /^[a-z][a-z0-9-]{0,63}$/;
/**
 * `POST /api/hook` (T7567, tr-security's M1-M2): runs one hook call for a client that holds the hook key. The MAC of
 * the body is checked before a byte of it is parsed, the call must be a hook line of the closed list, the client's
 * variables are cut to the allowlist, and the answer carries its own MAC under the request's nonce, which the client
 * checks before it prints anything. Every refusal is unsigned plain text, which the client takes as a failure and
 * runs the hook in its own process, so a refusal never answers for a guard.
 */
export function hookRoute(parts) {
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
        const outcome = await parts.run(call);
        if (outcome.kind === 'handed-back') {
            return textAnswer(409, 'the hook runs in its own process\n');
        }
        if (outcome.kind === 'timed-out') {
            return textAnswer(504, 'the hook ran past its time\n');
        }
        if (outcome.kind === 'failed') {
            return textAnswer(502, 'the hook did not run to an answer\n');
        }
        const answer = { stdout: outcome.stdout, stderr: outcome.stderr, exitCode: outcome.exitCode };
        return signedAnswer(parts.key, nonce, `${JSON.stringify(answer)}\n`);
    };
}
/** The answer, signed over the exact text sent. */
function signedAnswer(key, nonce, body) {
    const headers = { ...SECURITY_HEADERS, ...NO_STORE, 'content-type': 'application/json; charset=utf-8', [HOOK_ANSWER_MAC_HEADER]: hookAnswerMac(key, nonce, body) };
    return { kind: 'answer', status: 200, headers, body };
}
/** The call the body holds, or undefined for anything else: no JSON, a field missing or of another type, no hook line. */
function hookCallOf(bytes, parts) {
    const value = parsedJson(bytes);
    if (!isRecord(value)) {
        return undefined;
    }
    const { argv, stdin, cwd, env, callerPid, parentPid } = value;
    if (!isStringArray(argv) || !isHookLine(argv, parts.hookNames) || typeof stdin !== 'string' || !isFolderText(cwd)) {
        return undefined;
    }
    if (!isRecord(env) || !isPid(callerPid) || !isPid(parentPid)) {
        return undefined;
    }
    const allowed = allowedEnvOf(env, parts.isAllowedEnv);
    return allowed === undefined ? undefined : { argv, stdin, cwd, env: allowed, callerPid, parentPid };
}
function parsedJson(bytes) {
    try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
    catch {
        return undefined;
    }
}
/** `hook <name>.. --host <id>`, every name one of the closed list, as each host's hook file writes it. */
function isHookLine(argv, hookNames) {
    const names = argv.slice(1, -2);
    const [first] = argv;
    const [flag, host] = argv.slice(-2);
    return first === 'hook' && names.length > 0 && names.every((name) => hookNames.has(name)) && flag === '--host' && host !== undefined && HOST_ID.test(host);
}
/** A folder's text: some text, and no NUL, which no path holds and a program start refuses. */
function isFolderText(value) {
    return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}
function isPid(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
/** The variables the allowlist lets through; undefined when one holds no text, so a malformed call runs nothing. */
function allowedEnvOf(env, isAllowed) {
    const allowed = [];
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
