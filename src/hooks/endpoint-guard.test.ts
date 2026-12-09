import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ENDPOINT_GUARD } from '../config/defaults.ts';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import type { HookReply } from '../ports/host/index.ts';
import { testConfig } from '../testing/config.ts';
import { FakeScripts } from '../testing/fake-scripts.ts';
import { hookEventOf, replyText } from '../testing/host.ts';
import { endpointGuardOf, endpointGuardReply, endpointReason, type EndpointGuardEnv } from './endpoint-guard.ts';

const APP = 'C:/work/app';
const OTHER = 'C:/work/other';

/** A team that keeps an admin console on port 7300, a proxy on one host and a cluster service from agents. */
const ENDPOINTS = ['7300', '192.0.2.10:7302', 'admin-proxy'];
const REASON = 'The admin console adds its own key: the owner runs it.';

function env(overrides: Partial<EndpointGuardEnv> = {}): EndpointGuardEnv {
  return { endpoints: ENDPOINTS, reason: REASON, cwd: APP, home: 'C:/u', scripts: new FakeScripts(), ...overrides };
}

function call(tool: string, input: JsonRecord, extra: Readonly<Record<string, string>> = {}): JsonRecord {
  return { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, ...extra };
}

function replyTo(payload: JsonRecord, guardEnv: EndpointGuardEnv = env(), platform: NodeJS.Platform = 'linux'): HookReply | undefined {
  return endpointGuardReply(hookEventOf(payload, platform), guardEnv);
}

/** The refusal's reason, or undefined for no reply; fails on any verdict but a refusal. */
function refusalOf(reply: HookReply | undefined): string | undefined {
  if (reply === undefined) {
    return undefined;
  }
  const { verdict } = reply;
  assert.ok(verdict?.kind === 'deny', `expected a refusal, got ${JSON.stringify(reply)}`);
  return verdict.reason;
}

describe('endpointGuardReply', () => {
  it('refuses a shell line that reaches a listed port, naming the endpoint, the form, the team reason and what to do', () => {
    const reply = replyTo(call('Bash', { command: 'curl -s http://localhost:7300/api/users' }));
    const excerpt = 'http://localhost:7300/api/users';
    assert.equal(refusalOf(reply), endpointReason({ match: { endpoint: '7300', form: 'host and port', excerpt }, script: undefined }, REASON));
    assert.match(refusalOf(reply) ?? '', /reaches 7300, an endpoint the team keeps from agents \[endpointGuard\.endpoints\]: a host and port, `http:\/\/localhost:7300\/api\/users`\. The admin console/);
    assert.match(refusalOf(reply) ?? '', /ask the owner to run the call in their own terminal\.$/);
  });

  it('hands the host a PreToolUse refusal', () => {
    const output: unknown = JSON.parse(replyText('tool-start', replyTo(call('Bash', { command: 'curl localhost:7300' }))));
    const hook = isRecord(output) ? output['hookSpecificOutput'] : undefined;
    assert.ok(isRecord(hook));
    assert.equal(stringField(hook, 'hookEventName'), 'PreToolUse');
    assert.equal(stringField(hook, 'permissionDecision'), 'deny');
  });

  it('refuses each shell tool, a page fetch and a tool of no known kind whose input names a listed endpoint, a bare port field too', () => {
    const calls = [
      call('PowerShell', { command: 'Invoke-RestMethod -Uri http://127.0.0.1:7300/x' }),
      call('Monitor', { command: 'kubectl port-forward svc/admin-proxy 9000:80', description: 'tunnel' }),
      call('WebFetch', { url: 'http://192.0.2.10:7302/health', prompt: 'read it' }),
      call('mcp__browser__navigate', { url: 'http://localhost:7300/' }),
      call('mcp__db__connect', { host: 'localhost', port: 7300 }),
      call('mcp__http__request', { requests: [{ target: { url: 'https://admin-proxy.tools.svc.cluster.local/q' } }] }),
    ];
    for (const payload of calls) {
      assert.ok(refusalOf(replyTo(payload)) !== undefined, JSON.stringify(payload));
    }
  });

  it('lets a call through that names no listed endpoint, another host of a listed host and port, or another port', () => {
    const calls = [
      call('Bash', { command: 'curl -s http://localhost:7301/x' }),
      call('Bash', { command: 'curl -s http://192.0.2.11:7302/x' }),
      call('Bash', { command: 'echo 17300 and admin-proxy-old' }),
      call('WebFetch', { url: 'https://example.com/7300', prompt: 'read it' }),
    ];
    for (const payload of calls) {
      assert.equal(replyTo(payload), undefined, JSON.stringify(payload));
    }
  });

  it('lets a read, an edit, a search and a shell description through that only name the endpoint', () => {
    const calls = [
      call('Read', { file_path: `${APP}/localhost:7300.md` }),
      call('Write', { file_path: `${APP}/notes.md`, content: 'the console is at http://localhost:7300/' }),
      call('Grep', { pattern: 'localhost:7300', path: APP }),
      call('WebFetch', { url: 'https://example.com', prompt: 'compare with http://localhost:7300/' }),
      call('Bash', { command: 'ls', description: 'check that localhost:7300 is free' }),
    ];
    for (const payload of calls) {
      assert.equal(replyTo(payload), undefined, JSON.stringify(payload));
    }
  });

  it('lets a lookup through that only names the port number or the resource', () => {
    const lines = [
      'grep -rn "7300" k8s/ deploy.yaml',
      'sed -n 7300p big.log',
      'teamrig show T7300',
      'kubectl logs deploy/admin-proxy -n ops --tail=20',
      'kubectl rollout status deploy/admin-proxy',
      'teamrig inbox add --text "the guard refuses port-forward or exec of admin-proxy"',
    ];
    for (const command of lines) {
      assert.equal(replyTo(call('Bash', { command })), undefined, command);
    }
  });

  it('refuses the port on any host spelling, given apart from its host, and a browser tool typing it', () => {
    const calls = [
      ...['[::1]', '127.1', '0.0.0.0', 'gateway.test', 'build-box'].map((host) => call('Bash', { command: `curl http://${host}:7300/api` })),
      call('Bash', { command: `node -e "http.get({host:'localhost',port:7300})"` }),
      call('Bash', { command: 'PORT=7300 node probe.js' }),
      call('PowerShell', { command: 'Test-NetConnection localhost -Port 7300' }),
      call('Bash', { command: 'nc -z localhost 7300' }),
      call('Bash', { command: `python -c "s.connect(('127.0.0.1', 7300))"` }),
      call('Bash', { command: 'kubectl exec deploy/api -- curl http://admin-proxy:8080/api' }),
      call('mcp__browser__computer', { action: 'type', text: 'localhost:7300/api' }),
    ];
    for (const payload of calls) {
      assert.ok(refusalOf(replyTo(payload)) !== undefined, JSON.stringify(payload));
    }
  });

  it('refuses a line that runs a script naming a listed endpoint, from the folder the call is in, and names the script', () => {
    const scripts = new FakeScripts({ [`${OTHER}/probe.ts`]: "await fetch('http://localhost:7300/api/users');\n", [`${APP}/probe.ts`]: 'console.log(1);\n' });
    const reason = refusalOf(replyTo(call('Bash', { command: 'node probe.ts' }, { cwd: OTHER }), env({ scripts })));
    assert.match(reason ?? '', /a host and port in the script C:.work.other.probe\.ts the line runs, `http:\/\/localhost:7300\/api\/users`\./);
    assert.equal(replyTo(call('Bash', { command: 'node probe.ts' }, { cwd: APP }), env({ scripts })), undefined);
    assert.equal(replyTo(call('WebFetch', { url: 'https://example.com', prompt: 'node probe.ts' }, { cwd: OTHER }), env({ scripts })), undefined);
  });

  it('reads a Windows Bash line as bash receives it, so a script run past a halved escape still counts', () => {
    const scripts = new FakeScripts({ [`${APP}/probe.ts`]: "await fetch('http://localhost:7300/');\n" });
    const payload = call('Bash', { command: String.raw`ls a\\\; node probe.ts` }, { cwd: APP });
    assert.equal(replyTo(payload, env({ scripts }), 'linux'), undefined);
    assert.match(refusalOf(replyTo(payload, env({ scripts }), 'win32')) ?? '', /in the script .*probe\.ts the line runs/);
  });

  it('does nothing with no endpoint listed, and quotes at most a short excerpt', () => {
    assert.equal(replyTo(call('Bash', { command: 'curl localhost:7300' }), env({ endpoints: [] })), undefined);
    const line = `kubectl exec ${'-x '.repeat(60)}admin-proxy -- sh`;
    const reason = refusalOf(replyTo(call('Bash', { command: line }), env({ reason: '' })));
    assert.match(reason ?? '', /a kubectl port-forward or exec, `kubectl exec -x [^`]{60,}\.\.\.`\. Do not reach it/);
    assert.ok((reason ?? '').length < line.length + 400);
  });

  it('quotes a control character in the excerpt as an escape, never raw', () => {
    assert.match(refusalOf(replyTo(call('mcp__x__y', { note: 'port:\t7300' }))) ?? '', /`port:\\t7300`/);
  });

  it('reads tool input at any depth, so nesting is no way past the guard', () => {
    let deep: JsonRecord = { url: 'http://localhost:7300/' };
    for (let level = 0; level < 500; level += 1) {
      deep = { next: deep };
    }
    assert.match(refusalOf(replyTo(call('mcp__x__y', deep))) ?? '', /reaches 7300, .*`http:\/\/localhost:7300\/`/);
  });

  it('reads the fields in the order the input holds them', () => {
    const input: JsonRecord = { list: ['http://localhost:7302/', { url: 'http://localhost:7300/' }], url: 'http://localhost:7303/' };
    assert.match(refusalOf(replyTo(call('mcp__x__y', input), env({ endpoints: ['7303', '7300', '7302'] }))) ?? '', /reaches 7302, /);
  });
});

describe('endpointGuardOf', () => {
  it("takes a loaded config's endpoints and keeps the empty default for a missing or broken one", () => {
    const config = testConfig({ endpointGuard: { endpoints: ['7300'], reason: REASON } });
    assert.deepEqual(endpointGuardOf({ status: 'loaded', path: 'c.json', config, issues: [], warnings: [] }), { endpoints: ['7300'], reason: REASON });
    for (const load of [undefined, { status: 'missing', path: 'c.json' } as const, { status: 'unreadable', path: 'c.json', issue: { path: '', message: 'bad' } } as const]) {
      assert.deepEqual(endpointGuardOf(load), DEFAULT_ENDPOINT_GUARD);
    }
  });
});
