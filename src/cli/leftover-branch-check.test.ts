import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { leftoverBranchWarnings, type LeftoverCheck } from './leftover-branch-check.ts';

const MAIN = resolve('/w/web');
const PATHS = { home: resolve('/team') };

/**
 * A repository whose base is origin/main: locally a merged branch, one landed by subject, one with work not on main and
 * one checked out; on origin main itself, a protected branch, a merged branch and one with work not on main.
 */
const WORLD: FakeGitAnswers = {
  defaultBase: 'origin/main',
  worktrees: [
    { path: MAIN, branch: 'main', locked: undefined, head: undefined },
    { path: resolve('/w/t4'), branch: 't4-worktree', locked: undefined, head: undefined },
  ],
  localBranches: [
    { name: 'main', tip: 'm3' },
    { name: 't1-merged', tip: 'm2' },
    { name: 't2-landed', tip: 'x1' },
    { name: 't3-open', tip: 'u1' },
    { name: 't4-worktree', tip: 'm2' },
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
  remoteBranches: [
    { name: 'main', tip: 'm3' },
    { name: 'master', tip: 'm1' },
    { name: 't5-merged', tip: 'm1' },
    { name: 't6-open', tip: 'u6' },
  ],
  remoteOffBase: [{ id: 'u6', parents: ['m3'], subject: 'feat(u): six' }],
};

function check(limit: number): LeftoverCheck {
  return { repos: { web: { mainCheckout: MAIN, deploysOnPush: [], dependencyGate: false, reviewGate: false, decisionRecordGate: false, docLinksGate: false, updateMainCheckout: false } }, protectedBranches: ['main', 'master'], limit };
}

describe('leftoverBranchWarnings (BRANCH-LEFTOVER, T6932)', () => {
  it('flags a repository past the limit, counting local and remote branches that look landed, never the base, a protected or a worktree branch', () => {
    const warnings = leftoverBranchWarnings(new FakeWorktreeGit(WORLD), PATHS, check(2));
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['branch-leftover web'],
    );
    assert.match(warnings[0]?.text ?? '', /^BRANCH-LEFTOVER web \(.*\) has 3 branches, local and on origin as last fetched, that look landed on origin\/main, past 2 \[register\.check\.leftoverBranches\]: teamrig branch prune --repo web lists them/);
  });

  it('raises nothing at the limit, nor with the flag off', () => {
    assert.deepEqual(leftoverBranchWarnings(new FakeWorktreeGit(WORLD), PATHS, check(3)), []);
    assert.deepEqual(leftoverBranchWarnings(new FakeWorktreeGit(WORLD), PATHS, check(0)), []);
  });

  it('counts the local branches alone in a repository with no remote-tracking branch, and nothing where git cannot tell', () => {
    const local = leftoverBranchWarnings(new FakeWorktreeGit({ ...WORLD, remoteBranches: undefined }), PATHS, check(1));
    assert.match(local[0]?.text ?? '', / has 2 branches,/);
    assert.deepEqual(leftoverBranchWarnings(new FakeWorktreeGit({ ...WORLD, baseLog: undefined }), PATHS, check(1)), []);
  });

  it('reads no fetch and no patch: it changes nothing', () => {
    const git = new FakeWorktreeGit(WORLD);
    leftoverBranchWarnings(git, PATHS, check(1));
    assert.deepEqual(git.steps, []);
    assert.deepEqual(git.patchReads, []);
  });
});
