import { resolve } from 'node:path';

/** The branch that merged, and the sha of it that did. */
export interface MergedBranch {
  readonly head: string;
  readonly sha: string;
}

export interface MergedWorktreeDeps {
  /** Runs git in the repo dir and returns its trimmed stdout; throws when git fails. */
  readonly git: (...args: string[]) => string;
  /** Fetches origin's main, which the removal compares the branch with as of the last fetch. */
  readonly fetchMain: () => void;
  /** Runs the teamrig CLI, its lines going to the step's log, and returns its exit code. */
  readonly runCli: (args: readonly string[]) => Promise<number>;
  readonly out: (line: string) => void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Why the worktree holds something other than the merged head, so it stays; null when it is at that head. */
function otherWork(git: MergedWorktreeDeps['git'], merged: MergedBranch): string | null {
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== merged.head) return `it has ${branch} checked out, not the merged ${merged.head}`;
  const at = git('rev-parse', 'HEAD');
  return at === merged.sha ? null : `${branch} is at ${at.slice(0, 7)}, not the merged ${merged.sha.slice(0, 7)}`;
}

/**
 * Removes the linked worktree a merge ran for, with its local branch, through `teamrig worktree remove
 * --delete-branch` (T5571), whose own refusals stand: a dirty tree, a program inside it, work its base lacks, another
 * session's worktree. The main checkout is left alone unsaid. The merge landed whatever happens here, so nothing is
 * thrown: a worktree that stays is one KEPT line with the reason and the command to run by hand.
 */
export async function clearMergedWorktree(dir: string, merged: MergedBranch, deps: MergedWorktreeDeps): Promise<void> {
  const { git } = deps;
  let top = resolve(dir);
  const kept = (why: string): void => deps.out(`KEPT the worktree ${top}: ${why}; once it is done with: teamrig worktree remove "${top}" --delete-branch`);
  try {
    if (resolve(dir, git('rev-parse', '--git-dir')) === resolve(dir, git('rev-parse', '--git-common-dir'))) return;
    top = resolve(git('rev-parse', '--show-toplevel'));
    const other = otherWork(git, merged);
    if (other !== null) {
      kept(other);
      return;
    }
    deps.fetchMain();
    const code = await deps.runCli(['worktree', 'remove', top, '--delete-branch']);
    if (code !== 0) kept(`teamrig worktree remove exited ${code}`);
  } catch (error) {
    kept(messageOf(error));
  }
}
