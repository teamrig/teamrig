import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeHooks, type HookScript } from '../testing/fake-hooks.ts';
import { shippedPlugin } from '../testing/shipped-plugin.ts';
import { APPLY_TIMEOUT_MS, applyUpdate, GIT_TIMEOUT_MS, hookGit, runSteps } from './runner.ts';

describe('hookGit', () => {
  it('answers git stdout on exit 0, without the variables that redirect git and with no login prompt', async () => {
    const hooks = new FakeHooks().answer(['git', 'ls-remote', 'origin', 'HEAD'], { lines: ['abc\tHEAD', 'def\trefs/x'] });
    const git = hookGit(hooks, { PATH: '/bin', GIT_DIR: '/elsewhere' });
    assert.equal(await git.run('/repo', ['ls-remote', 'origin', 'HEAD']), 'abc\tHEAD\ndef\trefs/x');
    const [request] = hooks.ran;
    assert.equal(request?.cwd, '/repo');
    assert.equal(request?.timeoutMs, GIT_TIMEOUT_MS);
    assert.deepEqual(request?.env, { PATH: '/bin', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' });
  });

  it('answers undefined when git fails or is killed', async () => {
    const hooks = new FakeHooks()
      .answer(['git', 'fetch'], { end: 128 })
      .answer(['git', 'show'], { end: { kind: 'timedOut' } });
    const git = hookGit(hooks, {});
    assert.equal(await git.run('/repo', ['fetch']), undefined);
    assert.equal(await git.run('/repo', ['show']), undefined);
  });
});

describe('applyUpdate', () => {
  const program = { command: '/bin/node', prefix: ['/lib/claude/cli.js'] };
  const plugin = shippedPlugin();
  const UPDATE = ['/bin/node', '/lib/claude/cli.js', 'plugin', 'update', 'teamrig@kit'] as const;

  it('updates the marketplace, then the plugin, through Claude Code', async () => {
    const hooks = new FakeHooks();
    assert.deepEqual(await applyUpdate({ hooks, env: { PATH: '/bin' }, program, name: 'claude', cwd: '/home', plugin }, 'teamrig', 'kit'), { ok: true });
    assert.deepEqual(hooks.commands, [
      '/bin/node /lib/claude/cli.js plugin marketplace update kit',
      '/bin/node /lib/claude/cli.js plugin update teamrig@kit',
    ]);
    assert.equal(hooks.ran[0]?.timeoutMs, APPLY_TIMEOUT_MS);
    assert.equal(hooks.ran[0]?.cwd, '/home');
    assert.deepEqual(hooks.ran.map((request) => request.keepsPriority), [true, true]);
  });

  it('stops at the first step that fails, naming it with what it printed', async () => {
    const hooks = new FakeHooks().answer(['/bin/node', '/lib/claude/cli.js', 'plugin', 'marketplace', 'update', 'kit'], { lines: ['network down '], end: 1 });
    assert.deepEqual(await applyUpdate({ hooks, env: {}, program, name: 'claude', cwd: '/home', plugin }, 'teamrig', 'kit'), {
      ok: false,
      step: 'claude plugin marketplace update kit',
      said: 'network down',
    });
    assert.equal(hooks.ran.length, 1);
  });

  it('says what the step printed on stderr, not the progress it printed on stdout', async () => {
    const hooks = new FakeHooks().answer(UPDATE, { lines: ['Checking for updates'], errorLines: ['fatal: no route to host'], end: 1 });
    assert.deepEqual(await applyUpdate({ hooks, env: {}, program, name: 'claude', cwd: '/home', plugin }, 'teamrig', 'kit'), { ok: false, step: 'claude plugin update teamrig@kit', said: 'fatal: no route to host' });
  });

  for (const [why, script, said] of [
    ['ran out of time', { lines: ['Checking for updates'], end: { kind: 'timedOut' } }, 'not finished after 3 minutes, so it was stopped; it had printed: Checking for updates'],
    ['ran out of time printing nothing', { end: { kind: 'timedOut' } }, 'not finished after 3 minutes, so it was stopped'],
    ['could not start', { end: { kind: 'notStarted', error: 'ENOENT' } }, 'could not start (ENOENT)'],
  ] as const satisfies readonly (readonly [string, HookScript, string])[]) {
    it(`says so when the step ${why}`, async () => {
      const hooks = new FakeHooks().answer(UPDATE, script);
      assert.deepEqual(await applyUpdate({ hooks, env: {}, program, name: 'claude', cwd: '/home', plugin }, 'teamrig', 'kit'), { ok: false, step: 'claude plugin update teamrig@kit', said });
    });
  }

  it("runs the steps the host's plugin port names, in its order", async () => {
    const hooks = new FakeHooks();
    const steps = { updateSteps: (name: string, from: string) => [['refresh', from], ['install', name]] };
    assert.deepEqual(await applyUpdate({ hooks, env: {}, program, name: 'claude', cwd: '/home', plugin: steps }, 'teamrig', 'kit'), { ok: true });
    assert.deepEqual(hooks.commands, ['/bin/node /lib/claude/cli.js refresh kit', '/bin/node /lib/claude/cli.js install teamrig']);
  });
});

describe('runSteps', () => {
  it("names a failed step by the host's own program, whichever host it is", async () => {
    const program = { command: '/opt/agent/bin/agent', prefix: [] };
    const hooks = new FakeHooks().answer(['/opt/agent/bin/agent', 'plugin', 'install', 'teamrig@teamrig'], { lines: ['not found'], end: 1 });
    assert.deepEqual(await runSteps({ hooks, env: {}, program, name: 'agent', cwd: '/home' }, [['plugin', 'install', 'teamrig@teamrig']]), {
      ok: false,
      step: 'agent plugin install teamrig@teamrig',
      said: 'not found',
    });
  });
});
