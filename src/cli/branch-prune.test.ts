import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { bundleName } from '../worktree/branch-delete.ts';
import type { WorktreePorts } from '../worktree/remove.ts';
import { EXIT } from './runtime.ts';

const MAIN = resolve('/w/main');
const ARCHIVE = join(TEAM_HOME, 'state', 'archive', 'branches');
const BUNDLE = join(ARCHIVE, bundleName('t2-landed', 'x1'));

/** main, a merged branch, one landed by a rebase merge that changed its patch, and one with work not on main. */
function repository(answers: FakeGitAnswers = {}): { git: FakeWorktreeGit; ports: WorktreePorts } {
  const git = new FakeWorktreeGit({
    defaultBase: 'origin/main',
    worktrees: [{ path: '/w/main', branch: 'main', locked: undefined }],
    localBranches: [
      { name: 'main', tip: 'm3' },
      { name: 't1-merged', tip: 'm2' },
      { name: 't2-landed', tip: 'x1' },
      { name: 't3-open', tip: 'u1' },
    ],
    offBase: [
      { id: 'x1', parents: ['m2'], subject: 'feat(x): add x' },
      { id: 'u1', parents: ['m3'], subject: 'feat(u): not yet' },
    ],
    baseLog: [
      { id: 'm3', parents: ['m2'], subject: 'feat(x): add x' },
      { id: 'm2', parents: ['m1'], subject: 'second' },
      { id: 'm1', parents: [], subject: 'first' },
    ],
    patches: { x1: 'px', m3: 'px' },
    ...answers,
  });
  return { git, ports: { git, files: new FakeWorktreeFiles() } };
}

describe('runCli: branch prune (T4636)', () => {
  it('lists what it would delete and the counts, changing nothing, without --yes', async () => {
    const { git, ports } = repository();
    const result = await new CliHarness().run(['branch', 'prune'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      'would delete t1-merged',
      `would save t2-landed to ${BUNDLE}, then delete it`,
      'origin/main: 2 branch(es) to delete, 1 of them saved first; kept 2: 1 the base itself, 1 with a commit whose subject is not on the base',
      'dry run: nothing changed; give --yes to delete them',
    ]);
    assert.deepEqual(git.steps, []);
  });

  it("with --yes saves a branch landed by subject to the team's state archive, then deletes it and the merged one", async () => {
    const { git, ports } = repository();
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(git.steps, [`branch -D t1-merged in ${MAIN}`, `bundle create ${BUNDLE} t2-landed ^origin/main in ${MAIN}`, `branch -D t2-landed in ${MAIN}`]);
    assert.equal(result.stdout.at(-1), 'OK origin/main: 2 branch(es) deleted, 1 of them saved first; kept 2: 1 the base itself, 1 with a commit whose subject is not on the base');
  });

  it('keeps a branch landed by subject alone outside a team, with no archive to save it in', async () => {
    const { git, ports } = repository();
    const result = await new CliHarness(null, null).run(['branch', 'prune', '--yes', '--base', 'main'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(git.steps, [`branch -D t1-merged in ${MAIN}`]);
    assert.match(result.stdout.at(-1) ?? '', /^OK main: 1 branch\(es\) deleted, 0 of them saved first; kept 3: .*1 on the base by patch, with no team archive/);
  });

  it('keeps a branch on the base by subject but not by patch, saving and deleting nothing of it', async () => {
    const { git, ports } = repository({ patches: { x1: 'px', m3: 'p-other' } });
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(git.steps, [`branch -D t1-merged in ${MAIN}`]);
    assert.match(result.stdout.at(-1) ?? '', /^OK origin\/main: 1 branch\(es\) deleted, 0 of them saved first; kept 3: .*1 on the base by subject but not by patch/);
  });

  it('acts on the repository --repo names in delivery.repos, from any folder', async () => {
    const { git, ports } = repository();
    const config = { ...TEAM, delivery: { repos: { web: { mainCheckout: '/w/web' } } } };
    const result = await new CliHarness(config).run(['branch', 'prune', '--repo', 'web', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(git.steps.every((step) => step.endsWith(`in ${resolve('/w/web')}`)), git.steps.join('\n'));
  });

  it('refuses, changing nothing, where git cannot list the history against the base', async () => {
    const { git, ports } = repository({ baseLog: undefined });
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /^REFUSED git cannot list the branches, worktrees and history of .* against origin\/main/);
    assert.deepEqual(git.steps, []);
  });

  it('fails, naming each failed delete, once it carried out the rest', async () => {
    const { ports } = repository({ deletion: { ok: false, reason: 'error: cannot lock ref' } });
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, [
      'FAILED git branch -D t1-merged: error: cannot lock ref',
      'FAILED git branch -D t2-landed: error: cannot lock ref',
      'FAILED 2 of 2 branch(es) not deleted; the rest carried out',
    ]);
  });
});
