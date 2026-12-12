import type { DeliveryRepoConfig } from '../config/types.ts';
import { query, queryLine } from '../core/git-run.ts';
import type { TeamPaths } from '../core/home.ts';
import { teamPlace } from '../delivery/places.ts';
import { githubRepoOf } from '../sync/pull-conflicts.ts';
import { GIT_WORKTREES, parseStatus, type WorktreeEntry } from '../worktree/git.ts';
import { branchTaskOf } from '../worktree/owner.ts';
import type { CommittedPathsCache } from './committed-cache.ts';
import type { WorkFiles } from './overlap.ts';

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

/** Which tasks to read: `ids` by their committed paths, and those of `withUncommitted` by their uncommitted and untracked paths too. */
export interface TaskFilesAsk {
  readonly ids: ReadonlySet<string>;
  readonly withUncommitted: ReadonlySet<string>;
}

/** The committed paths of the HEAD at `top`, from `cache` when that head was read before against `base`. */
function committedOf(git: TaskFilesGit, cache: CommittedPathsCache, top: string, head: string | undefined, base: string): readonly string[] | undefined {
  const cached = head === undefined ? undefined : cache.get(base, head);
  if (cached !== undefined) {
    return cached;
  }
  const paths = git.committedPaths(top, base);
  if (paths !== undefined && head !== undefined) {
    cache.set(base, head, paths);
  }
  return paths;
}

/**
 * The files each task of `ask.ids` changes on the branches named for it (`branchTaskOf`), in every worktree of each
 * repo. Committed paths come from `cache` for a head read before, so only moved heads cost a git read; `git status`
 * runs only for the tasks of `ask.withUncommitted`, one worktree each, not for the whole team: two git reads per
 * worktree of a team with hundreds of them added seconds to every start. A repository whose `origin` is on no known
 * code host goes by its `delivery.repos` name, so only globs of every repository hold its paths. A task with no worktree has no files. Once every repository was listed,
 * `cache` keeps only heads some task worktree still has checked out.
 */
export function taskFilesOf(repos: readonly TaskRepo[], ask: TaskFilesAsk, git: TaskFilesGit, cache: CommittedPathsCache): TaskFiles {
  const files = new Map<string, WorkFiles[]>();
  const unread: string[] = [];
  const live: { base: string; head: string }[] = [];
  let listedAll = true;
  for (const repo of repos) {
    const worktrees = git.worktrees(repo.mainDir);
    const base = git.defaultBase(repo.mainDir);
    if (worktrees === undefined || base === undefined) {
      unread.push(`${repo.name}: its worktrees or default branch could not be read`);
      listedAll = false;
      continue;
    }
    const name = git.hostRepo(repo.mainDir) ?? repo.name;
    for (const worktree of worktrees) {
      const id = branchTaskOf(worktree.branch);
      if (id === undefined) {
        continue;
      }
      if (worktree.head !== undefined) {
        live.push({ base, head: worktree.head });
      }
      if (!ask.ids.has(id)) {
        continue;
      }
      const committed = committedOf(git, cache, worktree.path, worktree.head, base);
      const uncommitted = ask.withUncommitted.has(id) ? git.uncommittedPaths(worktree.path) : [];
      if (committed === undefined || uncommitted === undefined) {
        unread.push(`${id}: the changes of ${worktree.path} could not be read`);
        continue;
      }
      files.set(id, [...(files.get(id) ?? []), { repo: name, paths: [...new Set([...committed, ...uncommitted])] }]);
    }
  }
  if (listedAll) {
    cache.keepOnly(live);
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
