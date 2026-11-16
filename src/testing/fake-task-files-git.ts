import type { TaskFilesGit } from '../overlap/task-files.ts';
import type { WorktreeEntry } from '../worktree/git.ts';

interface FakeRepo {
  readonly base: string | undefined;
  readonly github: string | undefined;
  readonly worktrees: WorktreeEntry[] | undefined;
}

/** A TaskFilesGit over repositories and worktrees set up in memory; a worktree with no paths set cannot be read. */
export class FakeTaskFilesGit implements TaskFilesGit {
  private readonly repos = new Map<string, FakeRepo>();
  private readonly paths = new Map<string, readonly string[]>();

  /** A repository at `mainDir` on `base`, its origin `github` (`owner/name`, or undefined for another host). */
  repo(mainDir: string, github: string | undefined, base: string | undefined = 'origin/main'): this {
    this.repos.set(mainDir, { base, github, worktrees: [{ path: mainDir, branch: 'main', locked: undefined }] });
    return this;
  }

  /** A repository at `mainDir` whose worktrees cannot be listed. */
  unlisted(mainDir: string): this {
    this.repos.set(mainDir, { base: 'origin/main', github: undefined, worktrees: undefined });
    return this;
  }

  /** A worktree of the repository at `mainDir` on `branch`, changing `paths` (undefined: its changes cannot be read). */
  worktree(mainDir: string, path: string, branch: string, paths: readonly string[] | undefined): this {
    this.repos.get(mainDir)?.worktrees?.push({ path, branch, locked: undefined });
    if (paths !== undefined) {
      this.paths.set(path, paths);
    }
    return this;
  }

  worktrees(dir: string): readonly WorktreeEntry[] | undefined {
    return this.repos.get(dir)?.worktrees;
  }

  defaultBase(dir: string): string | undefined {
    return this.repos.get(dir)?.base;
  }

  githubRepo(dir: string): string | undefined {
    return this.repos.get(dir)?.github;
  }

  branchPaths(top: string): readonly string[] | undefined {
    return this.paths.get(top);
  }
}
