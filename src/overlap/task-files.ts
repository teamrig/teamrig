import type { DeliveryRepoConfig } from '../config/types.ts';
import { query, queryLine } from '../core/git-run.ts';
import type { TeamPaths } from '../core/home.ts';
import { teamPlace } from '../delivery/places.ts';
import { githubRepoOf } from '../sync/pull-conflicts.ts';
import { GIT_WORKTREES, parseStatus, type WorktreeEntry } from '../worktree/git.ts';
import { branchTaskOf } from '../worktree/owner.ts';
import type { WorkFiles } from './overlap.ts';

/** The git reads that find what each task's branches change. */
export interface TaskFilesGit {
  /** Every worktree of the repository `dir` belongs to, the main one first. */
  worktrees(dir: string): readonly WorktreeEntry[] | undefined;
  /** The branch `origin/HEAD` names, such as `origin/main`. */
  defaultBase(dir: string): string | undefined;
  /** The code host's `owner/name` the `origin` remote of `dir` names, lower case; undefined for an unknown host or none. */
  hostRepo(dir: string): string | undefined;
  /** The paths the HEAD at `top` changes since its merge base with `base`, and its uncommitted and untracked paths. */
  branchPaths(top: string, base: string): readonly string[] | undefined;
}

/** A repository whose worktrees hold the team's branches: its `delivery.repos` name and its main checkout. */
export interface TaskRepo {
  readonly name: string;
  readonly mainDir: string;
}

/** The team's `delivery.repos`, each with its main checkout as a place (a relative one is in the team's folder). */
export function teamReposOf(repos: Readonly<Record<string, Pick<DeliveryRepoConfig, 'mainCheckout'>>>, paths: Pick<TeamPaths, 'home'>): TaskRepo[] {
  return Object.entries(repos).map(([name, config]) => ({ name, mainDir: teamPlace(paths, config.mainCheckout) }));
}

/** What each task's branches change, and each repository or worktree that could not be read. */
export interface TaskFiles {
  readonly files: ReadonlyMap<string, readonly WorkFiles[]>;
  readonly unread: readonly string[];
}

/**
 * The files each task of `ids` changes on the branches named for it (`branchTaskOf`), in every worktree of each repo.
 * A repository whose `origin` is on no known code host goes by its `delivery.repos` name, so only globs of every repository
 * hold its paths. A task with no worktree has no files.
 */
export function taskFilesOf(repos: readonly TaskRepo[], ids: ReadonlySet<string>, git: TaskFilesGit): TaskFiles {
  const files = new Map<string, WorkFiles[]>();
  const unread: string[] = [];
  for (const repo of repos) {
    const worktrees = git.worktrees(repo.mainDir);
    const base = git.defaultBase(repo.mainDir);
    if (worktrees === undefined || base === undefined) {
      unread.push(`${repo.name}: its worktrees or default branch could not be read`);
      continue;
    }
    const name = git.hostRepo(repo.mainDir) ?? repo.name;
    for (const worktree of worktrees) {
      const id = branchTaskOf(worktree.branch);
      if (id === undefined || !ids.has(id)) {
        continue;
      }
      const paths = git.branchPaths(worktree.path, base);
      if (paths === undefined) {
        unread.push(`${id}: the changes of ${worktree.path} could not be read`);
        continue;
      }
      files.set(id, [...(files.get(id) ?? []), { repo: name, paths }]);
    }
  }
  return { files, unread };
}

/** The git CLI. */
export const GIT_TASK_FILES: TaskFilesGit = {
  worktrees: (dir) => GIT_WORKTREES.worktrees(dir),
  defaultBase: (dir) => GIT_WORKTREES.defaultBase(dir),
  hostRepo(dir) {
    const url = queryLine(dir, ['remote', 'get-url', '--end-of-options', 'origin']);
    return url === undefined ? undefined : githubRepoOf(url);
  },
  branchPaths(top, base) {
    // Three dots: what HEAD changes since it left base, not what base gained since.
    const committed = query(top, ['diff', '--name-only', '-z', '--no-renames', '--end-of-options', `${base}...HEAD`]);
    const status = query(top, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
    if (committed === undefined || status === undefined) {
      return undefined;
    }
    const paths = [...committed.split('\0').filter((path) => path !== ''), ...parseStatus(status)];
    return [...new Set(paths)];
  },
};
