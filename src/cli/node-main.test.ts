import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeGitHooks } from '../testing/fake-git-hooks.ts';
import { lazyGitHooks, nodeRuntimeOf, type NodeEntry, type NodeProcessContext } from './node-main.ts';

const QUIET_ENTRY: NodeEntry = {
  out: { stdout: () => undefined, stderr: () => undefined },
  script: 'main.js',
  readStdin: () => Promise.resolve(''),
};

/** A fake port and a loader that counts how often it was called. */
function counted(): { fake: FakeGitHooks; loads: () => number; load: () => Promise<FakeGitHooks> } {
  const fake = new FakeGitHooks();
  let calls = 0;
  return {
    fake,
    loads: () => calls,
    load: () => {
      calls += 1;
      return Promise.resolve(fake);
    },
  };
}

describe('lazyGitHooks', () => {
  it('loads nothing until the port is first used', () => {
    const { load, loads } = counted();
    lazyGitHooks(load);
    assert.equal(loads(), 0);
  });

  it('loads the port once across every read and write, each answer passed through', async () => {
    const { fake, load, loads } = counted();
    fake.places.set('/repo', { kind: 'git', dir: '/repo/.git/hooks' });
    fake.modes.set('/repo/.git/hooks/pre-push', 0o755);
    fake.links.add('/repo/.git/hooks/pre-commit');
    const hooks = lazyGitHooks(load);

    assert.deepEqual(await hooks.place('/repo'), { kind: 'git', dir: '/repo/.git/hooks' });
    assert.equal(await hooks.mode('/repo/.git/hooks/pre-push'), 0o755);
    assert.equal(await hooks.setMode('/repo/.git/hooks/post-merge', 0o700), true);
    assert.equal(await hooks.isLink('/repo/.git/hooks/pre-commit'), true);

    assert.equal(loads(), 1);
    assert.deepEqual(fake.set, [{ path: '/repo/.git/hooks/post-merge', mode: 0o700 }]);
  });

  it('loads once when the first calls run together', async () => {
    const { load, loads } = counted();
    const hooks = lazyGitHooks(load);
    await Promise.all([hooks.place('/a'), hooks.mode('/b'), hooks.isLink('/c')]);
    assert.equal(loads(), 1);
  });
});

describe('nodeRuntimeOf', () => {
  it("takes the caller's environment, folder, parent process and shim line from its context, the process's own pid kept", async () => {
    const folder = mkdtempSync(join(tmpdir(), 'teamrig-context-'));
    try {
      const context: NodeProcessContext = {
        env: { ...process.env, TEAMRIG_CONTEXT_PROBE: 'from the caller' },
        cwd: folder,
        callerPid: 424242,
        parentPid: 434343,
        cmdShimLine: 'teamrig list',
      };
      const runtime = await nodeRuntimeOf(QUIET_ENTRY, context);
      assert.equal(runtime.env, context.env);
      assert.equal(runtime.cwd, folder);
      assert.equal(runtime.cmdShimLine, 'teamrig list');
      assert.equal(runtime.sessionProcesses.parentPid, 434343);
      assert.equal(runtime.pid, process.pid);
      // A program the run starts with no environment or folder of its own takes the caller's, not this process's.
      const print = ['-e', 'process.stdout.write(`${process.env.TEAMRIG_CONTEXT_PROBE ?? "unset"}|${process.cwd()}`)'];
      const [probe, cwd] = (await runtime.run({ program: process.execPath, args: print })).stdout.split('|');
      assert.equal(probe, 'from the caller');
      assert.equal(realpathSync(cwd ?? ''), realpathSync(folder));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('gives the wake tokens a file at the path asked for, which the user alone can read', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'teamrig-tokens-'));
    try {
      const path = join(folder, 'tokens.json');
      const runtime = await nodeRuntimeOf(QUIET_ENTRY, { env: process.env, cwd: folder, callerPid: process.pid, parentPid: process.ppid });
      const file = runtime.hostTokenFile(path);
      assert.equal(await file.read(), undefined);
      await file.writePrivate('{}\n');
      assert.equal(await file.read(), '{}\n');
      // Windows keeps no such mode bits; the kit home's folder rights hold the file there.
      if (process.platform !== 'win32') {
        assert.equal(statSync(path).mode & 0o777, 0o600);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
