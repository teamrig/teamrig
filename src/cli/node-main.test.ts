import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHooks } from '../testing/fake-git-hooks.ts';
import { lazyGitHooks } from './node-main.ts';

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
