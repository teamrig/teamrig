import { query } from '../core/git-run.ts';
import { GIT_PULLS } from '../sync/pull-conflicts.ts';
import { GIT_WORKTREES, parseStatus, type WorktreeEntry } from '../worktree/git.ts';

/** The git reads that find what each task's branches change. */
export interface TaskFilesGit {
  /** Every worktree of the repository `dir` belongs to, the main one first. */
  worktrees(dir: string): readonly WorktreeEntry[] | undefined;
  /** The branch `origin/HEAD` names, such as `origin/main`. */
  defaultBase(dir: string): string | undefined;
  /** The code host's `owner/name` the `origin` remote of `dir` names, lower case; undefined for an unknown host or none. */
  hostRepo(dir: string): string | undefined;
  /** The paths the HEAD at `top` changes since its merge base with `base`. */
  committedPaths(top: string, base: string): readonly string[] | undefined;
  /** The paths with uncommitted changes, and the untracked ones, in the worktree at `top`. */
  uncommittedPaths(top: string): readonly string[] | undefined;
}

/** The git CLI. Apart from task-files.ts, since every CLI start and guard run loads it and only a few commands gather the files. */
export const GIT_TASK_FILES: TaskFilesGit = {
  worktrees: (dir) => GIT_WORKTREES.worktrees(dir),
  defaultBase: (dir) => GIT_WORKTREES.defaultBase(dir),
  // The pull-request read parses the remote URL by its code host already: one parser, outside this host-neutral module.
  hostRepo: (dir) => GIT_PULLS.remoteRepo(dir, 'origin'),
  committedPaths(top, base) {
    // Three dots: what HEAD changes since it left base, not what base gained since.
    const committed = query(top, ['diff', '--name-only', '-z', '--no-renames', '--end-of-options', `${base}...HEAD`]);
    return committed?.split('\0').filter((path) => path !== '');
  },
  uncommittedPaths(top) {
    const status = query(top, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
    return status === undefined ? undefined : parseStatus(status);
  },
};
