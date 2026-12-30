import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProgramRequest, ProgramResult } from '../core/program-runner.ts';
import type { ChatPorts, ChatSource } from './chat-ports.ts';
import type { OwnerProofAdapterId, OwnerProofAdapters } from '../owner-proof/port.ts';
import { connectorDeps } from '../testing/adapter-deps.ts';
import { FakeCheckout } from '../testing/fake-checkout.ts';
import { FakeExecSpawner } from '../testing/fake-exec-spawner.ts';
import { FakeHooks } from '../testing/fake-hooks.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { fakeOwnerProof, ownerProofWorld } from '../testing/fake-owner-proof.ts';
import { FakeReleaseAttestations } from '../testing/fake-release-attestations.ts';
import { FAKE_RUNTIME, FakeRuntimeProbe } from '../testing/fake-runtime-probe.ts';
import { FakeSteps } from '../testing/fake-steps.ts';
import { FakeWebhook } from '../testing/fake-webhook.ts';
import { RecordingMark } from '../testing/recording-mark.ts';
import type { ShellRequest, ShellResult, ShellRunner } from '../test-run/shell.ts';
import {
  deferredChatSource,
  deferredChatWebhook,
  deferredCheckoutProbe,
  deferredExecSpawner,
  deferredFunction,
  deferredHookRunner,
  deferredHttpClient,
  deferredInstallMark,
  deferredOwnerProof,
  deferredReleaseAttestations,
  deferredRuntimeProbe,
  deferredShellRunner,
  deferredStepRunner,
  deferredTerminalHosts,
  deferredTerminalPrograms,
} from './deferred-ports.ts';

/** A loader giving `value`, counting how many times it ran: the count is how many times a module would load. */
function counted<T>(value: T): { readonly load: () => Promise<T>; readonly loads: () => number } {
  let loads = 0;
  return {
    load: async () => {
      loads += 1;
      return value;
    },
    loads: () => loads,
  };
}

const NO_LINE = (): void => undefined;

describe('the ports node-main builds only when first used (T7036)', () => {
  it('deferredFunction loads nothing until called, passes the arguments, answers the real result and loads once', async () => {
    const seen: string[][] = [];
    const real = counted(async (a: string, b: string) => {
      seen.push([a, b]);
      return `${a}+${b}`;
    });
    const call = deferredFunction(real.load);
    assert.equal(real.loads(), 0);
    const [first, second] = await Promise.all([call('a', 'b'), call('c', 'd')]);
    assert.equal(first, 'a+b');
    assert.equal(second, 'c+d');
    assert.deepEqual(seen, [['a', 'b'], ['c', 'd']]);
    assert.equal(real.loads(), 1, 'two calls at once share one load');
  });

  it('deferredFunction passes on a failed load to each call, never a half-built port', async () => {
    const call = deferredFunction<[], string>(() => Promise.reject(new Error('module missing')));
    await assert.rejects(call(), /module missing/);
  });

  it('the hook runner hands the real one each request and its end', async () => {
    const hooks = new FakeHooks().answer(['npm', 'test'], { end: 3 });
    const real = counted(hooks);
    const runner = deferredHookRunner(real.load);
    assert.equal(real.loads(), 0);
    const request = { argv: ['npm', 'test'], cwd: '/repo', env: {}, timeoutMs: 1_000, onLine: NO_LINE };
    assert.deepEqual(await runner.run(request), await hooks.run(request));
    assert.equal(hooks.ran[0], request);
    assert.equal(real.loads(), 1);
  });

  it('the step runner hands the real one the request and its started callback', async () => {
    const steps = new FakeSteps().ends(2);
    const real = counted(steps);
    const runner = deferredStepRunner(real.load);
    assert.equal(real.loads(), 0);
    const pids: number[] = [];
    const request = { command: 'npm run check', cwd: '/repo', env: {}, timeoutMs: 1_000 };
    assert.deepEqual(await runner.run(request, (pid) => pids.push(pid)), { kind: 'exited', code: 2 });
    await runner.run(request);
    assert.deepEqual(steps.ran, [request, request]);
    assert.deepEqual(pids, [FakeSteps.PID]);
    assert.equal(real.loads(), 1);
  });

  it('the shell runner hands the real one each request as given and answers its result, from one load (T7932)', async () => {
    const result: ShellResult = { end: { kind: 'exited', code: 3 }, output: 'one test failed' };
    const asked: ShellRequest[] = [];
    const real = counted<ShellRunner>({
      run: async (request) => {
        asked.push(request);
        return result;
      },
    });
    const deferred = deferredShellRunner(real.load);
    assert.equal(real.loads(), 0);
    const request: ShellRequest = { command: 'npm test', cwd: '/repo', env: {}, onOutput: NO_LINE, idleMs: 60_000 };
    assert.equal(await deferred.run(request), result);
    assert.equal(await deferred.run(request), result);
    assert.equal(asked[0], request);
    assert.equal(asked.length, 2);
    assert.equal(real.loads(), 1);
  });

  it('the install mark lifts and sets through the real one, from one load', async () => {
    const mark = new RecordingMark();
    const real = counted(mark);
    const deferred = deferredInstallMark(real.load);
    assert.equal(real.loads(), 0);
    await deferred.lift([{ path: '/kit/a', tree: true }]);
    await deferred.set([{ path: '/kit/b', tree: false }]);
    assert.deepEqual(mark.log, ['lift /kit/a', 'set /kit/b']);
    assert.equal(real.loads(), 1);
  });

  it('the install mark passes on the real one\'s refusal', async () => {
    const mark = new RecordingMark();
    mark.failSet = true;
    await assert.rejects(deferredInstallMark(counted(mark).load).set([]), /set refused/);
  });

  it('the HTTP client sends through the real one and answers its result', async () => {
    const http = new FakeHttp().answers('GET', 'https://tracker.example/api', 200, 'body');
    const real = counted(http);
    const client = deferredHttpClient(real.load);
    assert.equal(real.loads(), 0);
    const result = await client.send({ method: 'GET', url: 'https://tracker.example/api' });
    assert.deepEqual(result, { kind: 'answered', status: 200, headers: {}, body: 'body' });
    assert.equal(http.requests.length, 1);
    assert.equal(real.loads(), 1);
  });

  it('the chat webhook posts through the real one and answers its problem', async () => {
    const webhook = new FakeWebhook('the server said 500');
    const real = counted(webhook);
    const deferred = deferredChatWebhook(real.load);
    assert.equal(real.loads(), 0);
    assert.equal(await deferred.post('https://chat.example/hook', 'hello'), 'the server said 500');
    assert.deepEqual(webhook.posts, [{ url: 'https://chat.example/hook', content: 'hello' }]);
    assert.equal(real.loads(), 1);
  });

  it('the chat source answers its ids and its ports from the real one, from one load', async () => {
    const config = { connectors: { telegram: {} } };
    const built: ChatPorts = { ports: {}, problems: ['chat connector telegram not started: no key'] };
    const asked: unknown[] = [];
    const real = counted<ChatSource>({
      ids: async (given) => Object.keys(given.connectors),
      ports: async (given, deps) => {
        asked.push(given, deps);
        return built;
      },
    });
    const deferred = deferredChatSource(real.load);
    assert.equal(real.loads(), 0);
    assert.deepEqual(await deferred.ids(config), ['telegram']);
    const deps = connectorDeps();
    assert.equal(await deferred.ports(config, deps), built);
    assert.deepEqual(asked, [config, deps]);
    assert.equal(real.loads(), 1);
  });

  it('the release attestations read the real ones by digest', async () => {
    const attestations = new FakeReleaseAttestations('teamrig/teamrig');
    const real = counted(attestations);
    const deferred = deferredReleaseAttestations(real.load);
    assert.equal(real.loads(), 0);
    const digest = 'b'.repeat(64);
    assert.deepEqual(await deferred.bundlesOf(digest), { kind: 'missing', where: 'teamrig/teamrig' });
    assert.deepEqual(attestations.asked, [digest]);
    assert.equal(real.loads(), 1);
  });

  it('the exec spawner runs each ask through the real one', async () => {
    const spawner = new FakeExecSpawner();
    const real = counted(spawner);
    const deferred = deferredExecSpawner(real.load);
    assert.equal(real.loads(), 0);
    const ask = { program: 'node', args: ['script.ts'], cwd: '/repo', env: {}, timeoutMs: 1_000 };
    assert.deepEqual(await deferred.run(ask), { exitCode: 0, timedOut: false, output: 'inserted 12\n' });
    assert.deepEqual(spawner.asks, [ask]);
    assert.equal(real.loads(), 1);
  });

  it('the checkout probe answers each of its four reads from the real one, from one load', async () => {
    const checkout = new FakeCheckout();
    checkout.top = '/repo';
    checkout.commit = 'c'.repeat(40);
    checkout.changed = ['M src/a.ts'];
    checkout.files.set('\\repo\\lock.json', 'd'.repeat(64));
    const real = counted(checkout);
    const probe = deferredCheckoutProbe(real.load);
    assert.equal(real.loads(), 0);
    assert.equal(await probe.topLevel('/repo/src'), '/repo');
    assert.equal(await probe.head('/repo'), 'c'.repeat(40));
    assert.deepEqual(await probe.changes('/repo'), ['M src/a.ts']);
    assert.equal(await probe.fileSha256('\\repo\\lock.json'), 'd'.repeat(64));
    assert.equal(real.loads(), 1);
  });

  it('the runtime probe answers its path and its hashed image from the real one', async () => {
    const runtime = new FakeRuntimeProbe();
    const real = counted(runtime);
    const probe = deferredRuntimeProbe(real.load);
    assert.equal(real.loads(), 0);
    assert.equal(await probe.path(), FAKE_RUNTIME.path);
    assert.deepEqual(await probe.current(), FAKE_RUNTIME);
    assert.equal(runtime.reads, 1);
    assert.equal(real.loads(), 1);
  });

  it('the terminal programs stage and run through the real ones, both from one load', async () => {
    const staged: string[] = [];
    const ran: ProgramRequest[] = [];
    const result: ProgramResult = { end: { kind: 'exited', code: 0 }, stdout: 'ok', stderr: '' };
    const real = counted({
      stage: async (bytes: Uint8Array, sha256: string, name: string) => {
        staged.push(`${bytes.length} ${sha256} ${name}`);
        return `/staged/${name}`;
      },
      run: async (request: ProgramRequest) => {
        ran.push(request);
        return result;
      },
    });
    const programs = deferredTerminalPrograms(real.load);
    assert.equal(real.loads(), 0);
    assert.equal(await programs.stage(new Uint8Array([1, 2]), 'e'.repeat(64), 'wt.exe'), '/staged/wt.exe');
    const request = { program: '/staged/wt.exe', args: ['--version'] };
    assert.equal(await programs.run(request), result);
    assert.deepEqual(staged, [`2 ${'e'.repeat(64)} wt.exe`]);
    assert.deepEqual(ran, [request]);
    assert.equal(real.loads(), 1);
  });

  it('the terminal host pins load at their first call, once for all four operations', async () => {
    const calls: string[] = [];
    const pin = { path: '/opt/term/host', sha256: 'a'.repeat(64), args: [] };
    const real = counted({
      found: async () => {
        calls.push('found');
        return { kind: 'refused' as const, why: 'gone' };
      },
      pinned: async (dir: string) => {
        calls.push(`pinned ${dir}`);
        return { pin };
      },
      serves: async (dir: string) => {
        calls.push(`serves ${dir}`);
        return { kind: 'failed' as const, why: 'none' };
      },
      prune: async (dir: string, keep: ReadonlySet<string>) => {
        calls.push(`prune ${dir} ${keep.size}`);
      },
    });
    const hosts = deferredTerminalHosts(real.load);
    assert.equal(real.loads(), 0);
    assert.deepEqual(await hosts.found(pin), { kind: 'refused', why: 'gone' });
    assert.deepEqual(await hosts.pinned('/copies', pin), { pin });
    assert.deepEqual(await hosts.serves('/copies', pin), { kind: 'failed', why: 'none' });
    assert.equal(await hosts.prune('/copies', new Set(['b'.repeat(64)])), undefined);
    assert.deepEqual(calls, ['found', 'pinned /copies', 'serves /copies', 'prune /copies 1']);
    assert.equal(real.loads(), 1);
  });

  it('the owner proof names its adapter before any load, and builds each adapter at its first call from one load', async () => {
    const world = ownerProofWorld();
    const built: OwnerProofAdapterId[] = [];
    const adapters: OwnerProofAdapters = (id) => {
      built.push(id);
      return fakeOwnerProof(world, id);
    };
    const real = counted(adapters);
    const deferred = deferredOwnerProof(real.load);
    const hello = deferred('windows-hello');
    const key = deferred('security-key');
    assert.equal(hello.id, 'windows-hello');
    assert.equal(key.id, 'security-key');
    assert.equal(real.loads(), 0);
    assert.deepEqual(built, []);

    assert.equal((await hello.readiness()).kind, 'ready');
    const enrolled = await hello.enrol('owner-key');
    assert.equal(enrolled.kind, 'enrolled');
    const signed = await hello.sign('owner-key', 'f'.repeat(64));
    assert.equal(signed.kind, 'signed');
    assert.equal(world.prompts.length, 2,'the enrol and the sign each reached the real adapter');
    assert.deepEqual(built, ['windows-hello'], 'one adapter built for its three calls');

    await key.readiness();
    assert.deepEqual(built, ['windows-hello', 'security-key']);
    assert.equal(real.loads(), 1);
  });
});
