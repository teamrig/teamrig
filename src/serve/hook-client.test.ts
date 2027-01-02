import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HOOK_ROUTE_NAMES } from '../cli/commands/serve.ts';
import { proofOf } from './credentials.ts';
import { askServe, HOOK_CLIENT_WAIT_MS, isServedHook, SERVED_HOOKS, sentEnvOf, servePathsOf, type HookClientCall, type HookClientPorts, type HookClientReply, type HookClientRequest } from './hook-client.ts';
import { HOOK_MAC_HEADER, HOOK_NONCE_HEADER, HOOK_PATH, hookAnswerMac, isHookRequestMac } from './hook-signing.ts';
import { hookEnvListOf } from './hook-env.ts';
import { HOOK_CONTRACT, hookKeyFileText } from './hook-key-file.ts';
import { serveRecordText } from './record.ts';

/** Built from parts at run time, so no file holds a secret-shaped value whole. */
const secretOf = (...parts: readonly string[]): string => parts.join('-');

const PATHS = { record: '/kit/serve.json', key: '/kit/serve-hook.key' };
const TOKEN = secretOf('service', 'token', '0123456789abcdef');
const KEY = secretOf('hook', 'key', '0123456789abcdefghij');
const OTHER_KEY = secretOf('another', 'key', '0123456789abcdef');
const PORT = 47_123;
const CALL: HookClientCall = { argv: ['hook', 'tab-status', '--host', 'claude-code'], stdin: '{"tool_name":"Bash"}', cwd: '/work', env: { TEAMRIG_TEAM: 'a', CLAUDECODE: '1', GH_TOKEN: secretOf('gh', 'token', '0123456789abcdef'), NODE_OPTIONS: '--require x' }, callerPid: 11, parentPid: 10 };
/** What the service publishes beside its key: a host that declares `CLAUDECODE`. */
const ENV_LIST = hookEnvListOf(['CLAUDECODE'], 'linux');
const ANSWER = `${JSON.stringify({ stdout: '{"decision":"allow"}\n', stderr: 'a note\n', exitCode: 0 })}\n`;

/** The wall clock's time when the fake ports' own clock shows 0. */
const WALL_START = 1_800_000_000_000;

type Service = (sent: HookClientRequest) => HookClientReply | undefined;

/** A service holding the token and the hook key, answering each call with `answer`, signed. */
function realService(answer = ANSWER): Service {
  return (sent) => {
    if (sent.method === 'GET') {
      const nonce = new URL(`http://x${sent.path}`).searchParams.get('n') ?? '';
      return reply(200, proofOf(TOKEN, nonce));
    }
    const nonce = sent.headers[HOOK_NONCE_HEADER] ?? '';
    assert.ok(isHookRequestMac(KEY, nonce, sent.body ?? '', sent.headers[HOOK_MAC_HEADER] ?? ''));
    return reply(200, answer, hookAnswerMac(KEY, nonce, answer));
  };
}

/** A service that proves the token, then answers each call with `answer`. */
function provingThen(answer: Service): Service {
  const service = realService();
  return (sent) => (sent.method === 'GET' ? service(sent) : answer(sent));
}

function reply(status: number, body: string, answerMac?: string): HookClientReply {
  return { status, answerMac, body: new TextEncoder().encode(body) };
}

/** One connection the client opened, and how often it closed it. */
interface OpenedConnection {
  readonly port: number;
  closed: number;
}

function portsOf(service: Service, files: Readonly<Record<string, string>> = defaultFiles()): HookClientPorts & { readonly sent: HookClientRequest[]; readonly opened: OpenedConnection[] } {
  const sent: HookClientRequest[] = [];
  const opened: OpenedConnection[] = [];
  let count = 0;
  let clock = 1_000;
  return {
    sent,
    opened,
    readText: (path) => Promise.resolve(files[path]),
    connect: (port) => {
      const connection: OpenedConnection = { port, closed: 0 };
      opened.push(connection);
      return {
        send: async (request) => {
          sent.push(request);
          clock += 100;
          return service(request);
        },
        close: () => {
          connection.closed += 1;
        },
      };
    },
    mint: () => `nonce-${String(++count).padStart(20, '0')}`,
    now: () => clock,
    wallNow: () => WALL_START + clock,
  };
}

function defaultFiles(): Record<string, string> {
  return { [PATHS.record]: serveRecordText({ port: PORT, pid: 4242, token: TOKEN, version: '1.0.0' }), [PATHS.key]: hookKeyFileText({ key: KEY, env: ENV_LIST }) };
}

describe('isServedHook', () => {
  it('takes a hook line of served names ending in --host <id>', () => {
    assert.ok(isServedHook(['hook', 'tab-status', '--host', 'claude-code']));
    assert.ok(isServedHook(['hook', 'guards', 'push-guard', 'secret-guard', '--host', 'codex']));
    assert.ok(isServedHook(['hook', 'after', 'secret-redact', 'loop-nudge', '--host', 'claude-code']));
  });

  it('keeps lines that change session state once, other shapes and other commands in-process', () => {
    for (const argv of [
      ['hook', 'session-start', '--host', 'claude-code'],
      ['hook', 'refresh-wake', '--host', 'claude-code'],
      ['hook', 'stop', '--host', 'claude-code'],
      ['hook', 'tab-status'],
      ['hook', 'tab-status', '--host', 'claude-code', '--host-event', 'PreToolUse'],
      ['hook', 'tab-status', '--host', 'Claude Code'],
      ['hook', '--host', 'claude-code'],
      ['list', '--session', 'a'],
    ]) {
      assert.equal(isServedHook(argv), false, argv.join(' '));
    }
  });

  it('serves only hooks the service runs', () => {
    assert.deepEqual([...SERVED_HOOKS].filter((name) => !HOOK_ROUTE_NAMES.has(name)), []);
  });
});

describe('askServe', () => {
  it('returns the signed answer of a service that proved it holds the token', async () => {
    const ports = portsOf(realService());
    assert.deepEqual(await askServe(CALL, PATHS, ports), { kind: 'answered', stdout: '{"decision":"allow"}\n', stderr: 'a note\n', exitCode: 0 });
    assert.deepEqual(
      ports.sent.map((request) => [request.method, request.path.split('?')[0]]),
      [
        ['GET', '/proof'],
        ['POST', HOOK_PATH],
      ],
    );
    assert.deepEqual(JSON.parse(ports.sent[1]?.body ?? ''), { ...CALL, env: { TEAMRIG_TEAM: 'a', CLAUDECODE: '1' }, waitsUntil: WALL_START + 1_000 + HOOK_CLIENT_WAIT_MS });
  });

  it('tells the service, as a whole number, the moment its own request gives up (T8481, C5)', async () => {
    let clock = 0;
    const now = (): number => {
      clock += 0.3;
      return clock;
    };
    const ports = { ...portsOf(realService()), now, wallNow: () => WALL_START };
    await askServe(CALL, PATHS, ports);
    const asked = ports.sent[1];
    assert.ok(asked !== undefined && !Number.isInteger(asked.timeoutMs), 'the rest of the wait is no whole number here');
    assert.equal(JSON.parse(asked.body ?? '').waitsUntil, WALL_START + Math.floor(asked.timeoutMs));
  });

  it('asks the proof and the call on one connection and closes it, whatever came of the ask (T7732, S1)', async () => {
    const services: readonly Service[] = [realService(), () => undefined, () => reply(200, 'not-the-proof'), provingThen(() => undefined), provingThen(() => reply(401, 'refused\n'))];
    for (const service of services) {
      const ports = portsOf(service);
      await askServe(CALL, PATHS, ports);
      assert.deepEqual(ports.opened, [{ port: PORT, closed: 1 }]);
    }
    const failing = portsOf(() => {
      throw new Error('the send failed');
    });
    await assert.rejects(askServe(CALL, PATHS, failing), /the send failed/);
    assert.deepEqual(failing.opened, [{ port: PORT, closed: 1 }]);
  });

  it('gives both requests no more than the client wait together', async () => {
    const ports = portsOf(realService());
    await askServe(CALL, PATHS, ports);
    assert.deepEqual(
      ports.sent.map((request) => request.timeoutMs),
      [HOOK_CLIENT_WAIT_MS, HOOK_CLIENT_WAIT_MS - 100],
    );
  });

  it('sends only the variables the published allowlist names: a declared host mark, never a token (T7731, C1)', async () => {
    const ports = portsOf(realService());
    await askServe(CALL, PATHS, ports);
    const body = ports.sent[1]?.body ?? '';
    assert.deepEqual(Object.keys(JSON.parse(body).env), ['TEAMRIG_TEAM', 'CLAUDECODE']);
    assert.doesNotMatch(body, /gh-token|NODE_OPTIONS/u);
  });

  it('falls back with no record, a torn record, no key or a key with no allowlist, sending nothing', async () => {
    const record = defaultFiles()[PATHS.record] ?? '';
    const cases: readonly (readonly [Record<string, string>, string])[] = [
      [{}, 'no-record'],
      [{ [PATHS.record]: '{"port":' }, 'no-record'],
      [{ [PATHS.record]: record }, 'no-key'],
      [{ [PATHS.record]: record, [PATHS.key]: '\n' }, 'no-key'],
      [{ [PATHS.record]: record, [PATHS.key]: `${KEY}\n` }, 'no-key'],
      [{ [PATHS.record]: record, [PATHS.key]: `${JSON.stringify({ contract: HOOK_CONTRACT, key: KEY })}\n` }, 'no-key'],
      [{ [PATHS.record]: record, [PATHS.key]: `${JSON.stringify({ contract: HOOK_CONTRACT, key: KEY, env: { names: 'PATH', prefix: 'TEAMRIG_', foldCase: false } })}\n` }, 'no-key'],
    ];
    for (const [files, reason] of cases) {
      const ports = portsOf(realService(), files);
      assert.deepEqual(await askServe(CALL, PATHS, ports), { kind: 'fallback', reason });
      assert.equal(ports.sent.length, 0);
    }
  });

  it('sends nothing to a service whose key file names no contract, as one started before the upgrade, or another one (T8481, C2)', async () => {
    const env = { names: ENV_LIST.names, prefix: ENV_LIST.prefix, foldCase: ENV_LIST.foldCase };
    for (const file of [{ key: KEY, env }, { contract: HOOK_CONTRACT + 1, key: KEY, env }]) {
      const ports = portsOf(realService(), { ...defaultFiles(), [PATHS.key]: `${JSON.stringify(file)}\n` });
      assert.deepEqual(await askServe(CALL, PATHS, ports), { kind: 'fallback', reason: 'no-key' });
      assert.equal(ports.sent.length, 0);
    }
  });

  it('sends no hook input to a port whose listener cannot prove the token', async () => {
    const ports = portsOf((sent) => (sent.method === 'GET' ? reply(200, 'not-the-proof') : reply(200, ANSWER)));
    assert.deepEqual(await askServe(CALL, PATHS, ports), { kind: 'fallback', reason: 'no-proof' });
    assert.equal(ports.sent.length, 1);
    const refused = portsOf((sent) => (sent.method === 'GET' ? reply(404, 'no\n') : reply(200, ANSWER)));
    assert.deepEqual(await askServe(CALL, PATHS, refused), { kind: 'fallback', reason: 'no-proof' });
  });

  it('falls back when nothing answers the proof or the call', async () => {
    assert.deepEqual(await askServe(CALL, PATHS, portsOf(() => undefined)), { kind: 'fallback', reason: 'unreachable' });
    assert.deepEqual(await askServe(CALL, PATHS, portsOf(provingThen(() => undefined))), { kind: 'fallback', reason: 'unreachable' });
  });

  it('falls back on a refusal, a body over the limit included', async () => {
    for (const status of [400, 401, 409, 413, 502, 504]) {
      const ports = portsOf(provingThen(() => reply(status, 'refused\n')));
      assert.deepEqual(await askServe(CALL, PATHS, ports), { kind: 'fallback', reason: 'refused' }, String(status));
    }
  });

  it('refuses an allow from a service that answers without the hook key (tr-security M1)', async () => {
    assert.deepEqual(await askServe(CALL, PATHS, portsOf(provingThen(() => reply(200, ANSWER)))), { kind: 'fallback', reason: 'unsigned' });
    const otherKey = provingThen((sent) => reply(200, ANSWER, hookAnswerMac(OTHER_KEY, sent.headers[HOOK_NONCE_HEADER] ?? '', ANSWER)));
    assert.deepEqual(await askServe(CALL, PATHS, portsOf(otherKey)), { kind: 'fallback', reason: 'unsigned' });
  });

  it('refuses an answer signed for another nonce', async () => {
    const replayed = provingThen(() => reply(200, ANSWER, hookAnswerMac(KEY, 'an-earlier-nonce-0000000', ANSWER)));
    assert.deepEqual(await askServe(CALL, PATHS, portsOf(replayed)), { kind: 'fallback', reason: 'unsigned' });
  });

  it('falls back on a signed answer that is not one', async () => {
    for (const answer of ['not json', '[]', '{"stdout":"","stderr":"","exitCode":1.5}', '{"stdout":1,"stderr":"","exitCode":0}']) {
      assert.deepEqual(await askServe(CALL, PATHS, portsOf(realService(answer))), { kind: 'fallback', reason: 'malformed' }, answer);
    }
  });
});

describe('servePathsOf', () => {
  it('finds the record and key in the kit home the variables name, else under the user home', () => {
    const named = servePathsOf({ TEAMRIG_HOME: '/kits/one' }, '/users-folder/u');
    assert.match(named.record, /kits[\\/]one[\\/]serve\.json$/);
    assert.match(named.key, /kits[\\/]one[\\/]serve-hook\.key$/);
    assert.match(servePathsOf({}, '/users-folder/u').record, /users-folder[\\/]u[\\/]\.teamrig[\\/]serve\.json$/);
  });
});

describe('sentEnvOf', () => {
  it('carries each variable that holds text and that the allowlist lets through', () => {
    assert.deepEqual(sentEnvOf({ A: '1', B: undefined, C: '', D: '4' }, (name) => name !== 'D'), { A: '1', C: '' });
  });
});
