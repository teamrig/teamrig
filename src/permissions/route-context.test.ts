import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BRANCHES } from '../config/defaults.ts';
import type { ConfigValue } from '../push-guard/invocations.ts';
import { gitContextOf, type GitPorts } from './route-context.ts';

const OWNERS: ReadonlyMap<string, string> = new Map([
  ['T1', 'alpha'],
  ['T2', 'bravo'],
]);

/** Ports where `alpha`'s tab sees the register above and `C:\w\app` has the remote `origin`. */
function portsOf(overrides: Partial<GitPorts> = {}): GitPorts {
  return {
    cwd: 'C:/w/app',
    home: 'C:/u',
    git: { config: (dir, key): ConfigValue => (dir === 'C:\\w\\app' && key === 'remote.origin.url' ? { kind: 'set', value: 'https://example.test/app.git' } : { kind: 'unset' }) },
    caller: async () => 'alpha',
    ownerOf: async (task) => OWNERS.get(task),
    protectedBranches: ['main'],
    branches: DEFAULT_BRANCHES,
    hasRef: () => false,
    ...overrides,
  };
}

describe('gitContextOf', () => {
  it("lets a branch the team's pattern names push, and one off it only when the remote-tracking ref shows the remote has it (#1433)", async () => {
    const hasRef = mock.fn((dir: string, ref: string) => dir === 'C:\\w\\app' && ref === 'refs/remotes/origin/t9-old');
    const context = gitContextOf(portsOf({ hasRef }));
    assert.equal(await context.mayPushBranch([], 'origin', 'feat/t9-parser'), true);
    assert.equal(hasRef.mock.callCount(), 0, 'a name the pattern makes reads no ref');
    assert.equal(await context.mayPushBranch([], 'origin', 't9-old'), true);
    assert.equal(await context.mayPushBranch([], 'origin', 't9-new'), false);
    assert.equal(await context.mayPushBranch([], 'up', 't9-old'), false);
    assert.deepEqual(hasRef.mock.calls.at(-1)?.arguments, ['C:\\w\\app', 'refs/remotes/up/t9-old']);
    const off = gitContextOf(portsOf({ branches: { ...DEFAULT_BRANCHES, enforce: false } }));
    assert.equal(await off.mayPushBranch([], 'origin', 't9-new'), true, 'enforce false lets any name through');
  });

  it("owns only a task the register names the tab's session as owner of", async () => {
    const context = gitContextOf(portsOf());
    assert.equal(await context.ownsTask('T1'), true);
    assert.equal(await context.ownsTask('T2'), false);
    assert.equal(await context.ownsTask('T3'), false);
  });

  it('owns nothing for a tab bound to no session, and then never reads the register', async () => {
    const ownerOf = mock.fn(async (task: string) => OWNERS.get(task));
    const context = gitContextOf(portsOf({ caller: async () => undefined, ownerOf }));
    assert.equal(await context.ownsTask('T1'), false);
    assert.equal(ownerOf.mock.callCount(), 0);
  });

  it('owns nothing when the roster or the register cannot be read', async () => {
    const broken = async (): Promise<never> => {
      throw new Error('locked');
    };
    assert.equal(await gitContextOf(portsOf({ caller: broken })).ownsTask('T1'), false);
    assert.equal(await gitContextOf(portsOf({ ownerOf: broken })).ownsTask('T1'), false);
  });

  it("asks git for the remote's URL in the folder the -C folders lead to, from the call's folder", async () => {
    const config = mock.fn((_dir: string, _key: string): ConfigValue => ({ kind: 'set', value: 'u' }));
    const context = gitContextOf(portsOf({ git: { config } }));
    for (const folders of [[], ['sub'], ['C:/x', '../y'], ['/d/z'], ['~/r']]) {
      assert.equal(await context.isRemote(folders, 'origin'), true);
    }
    assert.deepEqual(
      config.mock.calls.map((call) => call.arguments),
      [
        ['C:\\w\\app', 'remote.origin.url'],
        ['C:\\w\\app\\sub', 'remote.origin.url'],
        ['C:\\y', 'remote.origin.url'],
        ['D:\\z', 'remote.origin.url'],
        ['C:\\u\\r', 'remote.origin.url'],
      ],
    );
  });

  it('takes no remote git does not have set, or cannot read', async () => {
    assert.equal(await gitContextOf(portsOf()).isRemote([], 'origin'), true);
    assert.equal(await gitContextOf(portsOf()).isRemote([], 'upstream'), false);
    assert.equal(await gitContextOf(portsOf()).isRemote(['other'], 'origin'), false);
    assert.equal(await gitContextOf(portsOf({ git: { config: () => ({ kind: 'unreadable', reason: 'git exited 3: fatal: bad config' }) } })).isRemote([], 'origin'), false);
  });

  it('pushes to the same name only with no remote push refspec and a push.default that keeps the name', async () => {
    const withConfig = (values: Readonly<Record<string, string>>): GitPorts =>
      portsOf({ git: { config: (_dir, key): ConfigValue => (key in values ? { kind: 'set', value: values[key] ?? '' } : { kind: 'unset' }) } });
    for (const values of [{}, { 'push.default': 'simple' }, { 'push.default': 'current' }, { 'push.default': 'matching' }, { 'push.default': 'nothing' }]) {
      assert.equal(await gitContextOf(withConfig(values)).pushesToSameName([], 'origin'), true, JSON.stringify(values));
    }
    for (const values of [
      { 'push.default': 'upstream' },
      { 'push.default': 'tracking' },
      { 'push.default': 'Upstream' },
      { 'push.default': '' },
      { 'remote.origin.push': 'refs/heads/t1-x:refs/heads/main' },
      { 'remote.origin.push': 'refs/heads/t1-x:refs/heads/t1-x', 'push.default': 'simple' },
    ]) {
      assert.equal(await gitContextOf(withConfig(values)).pushesToSameName([], 'origin'), false, JSON.stringify(values));
    }
    assert.equal(await gitContextOf(withConfig({ 'remote.fork.push': 'refs/heads/t1-x:refs/heads/main' })).pushesToSameName([], 'origin'), true);
  });

  it('pushes to the same name only when git can read both keys, in the folder the -C folders lead to', async () => {
    const config = mock.fn((_dir: string, _key: string): ConfigValue => ({ kind: 'unset' }));
    assert.equal(await gitContextOf(portsOf({ git: { config } })).pushesToSameName(['C:/x', '../y'], 'up.stream'), true);
    assert.deepEqual(
      config.mock.calls.map((call) => call.arguments),
      [
        ['C:\\y', 'remote.up.stream.push'],
        ['C:\\y', 'push.default'],
      ],
    );
    const unreadable = (broken: string): GitPorts => portsOf({ git: { config: (_dir, key): ConfigValue => (key === broken ? { kind: 'unreadable', reason: 'git exited 3: fatal: bad config' } : { kind: 'unset' }) } });
    assert.equal(await gitContextOf(unreadable('remote.origin.push')).pushesToSameName([], 'origin'), false);
    assert.equal(await gitContextOf(unreadable('push.default')).pushesToSameName([], 'origin'), false);
  });

  it('keeps the protected branches it is given', () => {
    assert.deepEqual(gitContextOf(portsOf({ protectedBranches: ['main', 'release'] })).protectedBranches, ['main', 'release']);
  });
});
