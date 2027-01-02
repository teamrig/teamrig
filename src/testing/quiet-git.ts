import type { CliRuntime } from '../cli/runtime.ts';
import { FakeChangeGit } from './fake-change-git.ts';
import { FakeGitHooks } from './fake-git-hooks.ts';
import { FakeMergeGit } from './fake-merge-git.ts';
import { FakePullGit } from './fake-pull-git.ts';
import { FakeTaskFilesGit } from './fake-task-files-git.ts';
import { noWorktrees } from './fake-worktrees.ts';

/** The git parts of a run's outside world: the repo, its commits, worktrees and the trees merge and pre-push read. */
export type GitWorld = Pick<
  CliRuntime,
  | 'git'
  | 'checkout'
  | 'gitSettings'
  | 'pointerGit'
  | 'commitLog'
  | 'helperChain'
  | 'secretsGit'
  | 'gitHooks'
  | 'worktrees'
  | 'trees'
  | 'mergeGit'
  | 'pulls'
  | 'changeGit'
  | 'taskFiles'
>;

/**
 * Git when a run does not care about it: the repo on `branch` with no push target or config, settings no one can read, a team pointer outside
 * git, no commits in any range, no credential helpers, no repository the secret scan or the hooks step can read, no worktrees, merge finds only the fake
 * repository at /w/feat (testing/fake-merge-git.ts), a pre-push check no repository and a change read no history.
 */
export function quietGit(branch: string): GitWorld {
  const git: CliRuntime['git'] = { branch: () => ({ ok: true, value: branch }), head: () => undefined, pushTarget: () => ({ ok: true, value: undefined }), config: () => ({ kind: 'unset' }) };
  return {
    git,
    checkout: git,
    gitSettings: () => undefined,
    pointerGit: { state: () => ({ kind: 'no-git' }) },
    commitLog: { between: () => ({ kind: 'listed', commits: [] }) },
    helperChain: { entries: () => ({ ok: true, value: [] }) },
    secretsGit: {
      root: () => undefined,
      staged: () => undefined,
      isCommit: () => false,
      commits: () => undefined,
      tagMessages: () => undefined,
      hooksDir: () => undefined,
      blob: () => undefined,
    },
    gitHooks: new FakeGitHooks(),
    worktrees: noWorktrees(),
    trees: { checked: () => ({ kind: 'none' }), ranIn: () => ({ kind: 'outside' }) },
    mergeGit: new FakeMergeGit(),
    pulls: new FakePullGit(),
    changeGit: new FakeChangeGit(),
    taskFiles: new FakeTaskFilesGit(),
  };
}
