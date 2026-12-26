import type { TaskFilesGit } from '../overlap/task-files-git.ts';
import type { WorktreeEntry } from '../worktree/git.ts';

interface FakeRepo {
  readonly base: string | undefined;
  readonly github: string | undefined;
  readonly worktrees: WorktreeEntry[] | undefined;
}

/** What a fake worktree holds beyond its committed paths: its head commit (else one named for its folder) and its uncommitted paths. */
export interface FakeWorktreeState {
  readonly head?: string | undefined;
  readonly uncommitted?: readonly string[] | undefined;
}

/**
 * A TaskFilesGit over repositories and worktrees set up in memory; a worktree with no paths set cannot be read. It
 * counts each committed and uncommitted read by worktree folder, so a spec can tell a cached read from a git one.
 */
export class FakeTaskFilesGit implements TaskFilesGit {
  private readonly repos = new Map<string, FakeRepo>();
  private readonly committed = new Map<string, readonly string[]>();
  private readonly uncommitted = new Map<string, readonly string[]>();
  readonly committedReads: string[] = [];
  readonly uncommittedReads: string[] = [];

  /** A repository at `mainDir` on `base`, its origin `github` (`owner/name`, or undefined for another host). */
  repo(mainDir: string, github: string | undefined, base: string | undefined = 'origin/main'): this {
    this.repos.set(mainDir, { base, github, worktrees: [{ path: mainDir, branch: 'main', locked: undefined, head: `head:${mainDir}` }] });
    return this;
  }

  /** A repository at `mainDir` whose worktrees cannot be listed. */
  unlisted(mainDir: string): this {
    this.repos.set(mainDir, { base: 'origin/main', github: undefined, worktrees: undefined });
    return this;
  }

  /**
   * A worktree of the repository at `mainDir` on `branch`, committing `paths` (undefined: its changes cannot be read),
   * with no uncommitted paths unless `state` names some.
   */
  worktree(mainDir: string, path: string, branch: string, paths: readonly string[] | undefined, state: FakeWorktreeState = {}): this {
    const head = 'head' in state ? state.head : `head:${path}`;
    this.repos.get(mainDir)?.worktrees?.push({ path, branch, locked: undefined, head });
    if (paths !== undefined) {
      this.committed.set(path, paths);
      this.uncommitted.set(path, state.uncommitted ?? []);
    }
    return this;
  }

  worktrees(dir: string): readonly WorktreeEntry[] | undefined {
    return this.repos.get(dir)?.worktrees;
  }

  defaultBase(dir: string): string | undefined {
    return this.repos.get(dir)?.base;
  }

  hostRepo(dir: string): string | undefined {
    return this.repos.get(dir)?.github;
  }

  committedPaths(top: string): readonly string[] | undefined {
    this.committedReads.push(top);
    return this.committed.get(top);
  }

  uncommittedPaths(top: string): readonly string[] | undefined {
    this.uncommittedReads.push(top);
    return this.uncommitted.get(top);
  }
}
