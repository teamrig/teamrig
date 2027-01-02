import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { fakeBodyReader, stayingCaller, type FakeBody } from '../testing/serve-request.ts';
import { SECURITY_HEADERS } from './app.ts';
import { HOOK_CLIENT_WAIT_MS } from './hook-client.ts';
import { HOOK_BODY_LIMIT, hookRoute, type HookCall, type HookOutcome } from './hook-route.ts';
import { HOOK_ANSWER_MAC_HEADER, HOOK_MAC_HEADER, HOOK_NONCE_HEADER, HOOK_PATH, hookRequestMac, isHookAnswerMac } from './hook-signing.ts';
import type { ServeReply, ServeRequest } from './listener.ts';

const KEY = 'the-hook-key-of-this-start-0123456789';
const NONCE = 'a-fresh-nonce-0123456789';
const HOOK_NAMES: ReadonlySet<string> = new Set(['guards', 'push-guard', 'tab-status']);
const ALLOWED_ENV: ReadonlySet<string> = new Set(['PATH', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'TEAMRIG_TEAM']);

/** The wall clock's time in every spec here. */
const NOW = 1_800_000_000_000;

/** A call as a client sends it. */
const CALL = {
  argv: ['hook', 'guards', 'push-guard', '--host', 'claude-code'],
  stdin: '{"tool_name":"Bash"}',
  cwd: '/work/app',
  env: { PATH: '/usr/bin', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'session-1', TEAMRIG_TEAM: 'app' },
  callerPid: 4100,
  parentPid: 4000,
  waitsUntil: NOW + 3_000,
};

function request(body: FakeBody, headers: Readonly<Record<string, string>>, method = 'POST'): ServeRequest {
  return { method, path: HOOK_PATH, query: new URLSearchParams(), headers: new Map(Object.entries(headers)), readBody: fakeBodyReader(body), left: stayingCaller() };
}

/** A request whose body is `body`, signed under `key`. */
function signed(body: string, key = KEY): ServeRequest {
  return request(body, { [HOOK_NONCE_HEADER]: NONCE, [HOOK_MAC_HEADER]: hookRequestMac(key, NONCE, body) });
}

function answered(reply: ServeReply): Extract<ServeReply, { kind: 'answer' }> {
  assert.equal(reply.kind, 'answer');
  return reply;
}

function textOf(body: string | Uint8Array): string {
  return typeof body === 'string' ? body : new TextDecoder().decode(body);
}

/** A route whose runner answers `outcome` and keeps each call it ran. */
function running(outcome: HookOutcome = { kind: 'ran', stdout: '{"decision":"allow"}\n', stderr: '', exitCode: 0 }): { readonly ran: HookCall[]; readonly route: ReturnType<typeof hookRoute> } {
  const ran: HookCall[] = [];
  const route = hookRoute({
    key: KEY,
    hookNames: HOOK_NAMES,
    isAllowedEnv: (name) => ALLOWED_ENV.has(name),
    clock: new FakeClock(NOW),
    run: async (call) => {
      ran.push(call);
      return outcome;
    },
  });
  return { ran, route };
}

describe('hookRoute', () => {
  it('runs a signed call and answers what it printed, signed under the request\'s nonce, under the security headers', async () => {
    const { ran, route } = running({ kind: 'ran', stdout: 'out\n', stderr: 'err\n', exitCode: 2 });
    const reply = answered(await route(signed(JSON.stringify(CALL))));
    const body = textOf(reply.body);
    assert.deepEqual([reply.status, JSON.parse(body), reply.headers['cache-control']], [200, { stdout: 'out\n', stderr: 'err\n', exitCode: 2 }, 'no-store']);
    assert.equal(isHookAnswerMac(KEY, NONCE, body, reply.headers[HOOK_ANSWER_MAC_HEADER] ?? ''), true);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(reply.headers[name], value, name);
    }
    assert.deepEqual(ran, [CALL]);
  });

  it('signs an answer only the key holder can check: another key or another nonce does not match it', async () => {
    const reply = answered(await running().route(signed(JSON.stringify(CALL))));
    const mac = reply.headers[HOOK_ANSWER_MAC_HEADER] ?? '';
    const body = textOf(reply.body);
    assert.equal(isHookAnswerMac('another-key-0123456789', NONCE, body, mac), false);
    assert.equal(isHookAnswerMac(KEY, 'another-nonce-0123456789', body, mac), false);
    assert.equal(isHookAnswerMac(KEY, NONCE, `${body} `, mac), false);
  });

  it('refuses a call signed with another key, or whose body changed after signing, 401, running nothing', async () => {
    const { ran, route } = running();
    const body = JSON.stringify(CALL);
    const tampered = request(body.replace('guards', 'tab-status'), { [HOOK_NONCE_HEADER]: NONCE, [HOOK_MAC_HEADER]: hookRequestMac(KEY, NONCE, body) });
    assert.equal(answered(await route(signed(body, 'another-key-0123456789'))).status, 401);
    assert.equal(answered(await route(tampered)).status, 401);
    assert.equal(answered(await route(request(body, {}))).status, 401);
    assert.deepEqual(ran, []);
  });

  it('answers a body past its cap 413 and one that never came whole 408, running nothing', async () => {
    const { ran, route } = running();
    const headers = { [HOOK_NONCE_HEADER]: NONCE, [HOOK_MAC_HEADER]: hookRequestMac(KEY, NONCE, '') };
    assert.equal(answered(await route(request('x'.repeat(HOOK_BODY_LIMIT + 1), headers))).status, 413);
    assert.equal(answered(await route(request({ kind: 'failed' }, headers))).status, 408);
    assert.deepEqual(ran, []);
  });

  it('refuses a signed body that is no hook call, 400, running nothing', async () => {
    const { ran, route } = running();
    const bodies = [
      'not json',
      '[]',
      JSON.stringify({ ...CALL, argv: ['task', 'list', '--host', 'claude-code'] }),
      JSON.stringify({ ...CALL, argv: ['hook', 'guards', 'not-a-hook', '--host', 'claude-code'] }),
      JSON.stringify({ ...CALL, argv: ['hook', '--host', 'claude-code'] }),
      JSON.stringify({ ...CALL, argv: ['hook', 'guards'] }),
      JSON.stringify({ ...CALL, argv: ['hook', 'guards', '--host', 'Claude Code'] }),
      JSON.stringify({ ...CALL, argv: ['hook', 'guards', '--team', 'other', '--host', 'claude-code'] }),
      JSON.stringify({ ...CALL, stdin: 3 }),
      JSON.stringify({ ...CALL, cwd: '' }),
      JSON.stringify({ ...CALL, cwd: '/work\u0000/app' }),
      JSON.stringify({ ...CALL, env: ['PATH'] }),
      JSON.stringify({ ...CALL, env: { ...CALL.env, PATH: 7 } }),
      JSON.stringify({ ...CALL, callerPid: 0 }),
      JSON.stringify({ ...CALL, parentPid: 1.5 }),
      JSON.stringify({ argv: CALL.argv, stdin: CALL.stdin, cwd: CALL.cwd, env: CALL.env, callerPid: CALL.callerPid, waitsUntil: CALL.waitsUntil }),
      JSON.stringify({ ...CALL, waitsUntil: undefined }),
      JSON.stringify({ ...CALL, waitsUntil: String(CALL.waitsUntil) }),
      JSON.stringify({ ...CALL, waitsUntil: NOW + 0.5 }),
      JSON.stringify({ ...CALL, waitsUntil: Number.MAX_SAFE_INTEGER + 1 }),
      JSON.stringify({ ...CALL, waitsUntil: null }),
    ];
    for (const body of bodies) {
      assert.equal(answered(await route(signed(body))).status, 400, body);
    }
    assert.deepEqual(ran, []);
  });

  it('cuts a client\'s wait to the most a client waits from now, and keeps a shorter or a past one (T8481, C5)', async () => {
    const { ran, route } = running();
    for (const waitsUntil of [Number.MAX_SAFE_INTEGER, NOW + HOOK_CLIENT_WAIT_MS + 1, NOW + 1, NOW - 1]) {
      assert.equal(answered(await route(signed(JSON.stringify({ ...CALL, waitsUntil })))).status, 200);
    }
    assert.deepEqual(ran.map((call) => call.waitsUntil), [NOW + HOOK_CLIENT_WAIT_MS, NOW + HOOK_CLIENT_WAIT_MS, NOW + 1, NOW - 1]);
  });

  it('lets through only the variables the allowlist names: one it cuts, or the client did not send, is unset in the run', async () => {
    const { ran, route } = running();
    const env = { CLAUDECODE: '1', SECRET_TOKEN: 'never', NODE_OPTIONS: '--require evil.js', ['__proto__']: 'x' };
    const body = JSON.stringify({ ...CALL, env });
    assert.equal(answered(await route(signed(body))).status, 200);
    assert.deepEqual(ran.map((call) => call.env), [{ CLAUDECODE: '1' }]);
    assert.equal(Object.getPrototypeOf(ran[0]?.env), Object.prototype);
  });

  it('answers a run stopped past its time 504, unsigned, so the client runs the hook itself', async () => {
    const reply = answered(await running({ kind: 'timed-out' }).route(signed(JSON.stringify(CALL))));
    assert.deepEqual([reply.status, reply.headers[HOOK_ANSWER_MAC_HEADER]], [504, undefined]);
  });

  it('answers a run handed back 409, unsigned, so the client runs the hook itself', async () => {
    const reply = answered(await running({ kind: 'handed-back' }).route(signed(JSON.stringify(CALL))));
    assert.deepEqual([reply.status, reply.headers[HOOK_ANSWER_MAC_HEADER]], [409, undefined]);
  });

  it('answers a run whose thread failed 502, unsigned, so the client runs the hook itself', async () => {
    const reply = answered(await running({ kind: 'failed' }).route(signed(JSON.stringify(CALL))));
    assert.deepEqual([reply.status, reply.headers[HOOK_ANSWER_MAC_HEADER]], [502, undefined]);
  });

  it('hands the runner the signal that tells when the client left', async () => {
    const lefts: AbortSignal[] = [];
    const route = hookRoute({
      key: KEY,
      hookNames: HOOK_NAMES,
      isAllowedEnv: () => true,
      clock: new FakeClock(NOW),
      run: async (_call, left) => {
        lefts.push(left);
        return { kind: 'handed-back' };
      },
    });
    const asked = signed(JSON.stringify(CALL));
    await route(asked);
    assert.equal(lefts.length, 1);
    assert.equal(lefts[0], asked.left);
  });

  it('takes POST alone', async () => {
    const { ran, route } = running();
    const body = JSON.stringify(CALL);
    const get = request(body, { [HOOK_NONCE_HEADER]: NONCE, [HOOK_MAC_HEADER]: hookRequestMac(KEY, NONCE, body) }, 'GET');
    assert.equal(answered(await route(get)).status, 405);
    assert.deepEqual(ran, []);
  });
});
