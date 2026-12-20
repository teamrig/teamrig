import type { GitHooks, HooksPlace } from '../git-hooks/hooks-place.ts';

/** What the fake answers for a repository folder `places` does not list: git reads no repository there. */
export const NO_REPOSITORY: HooksPlace = { kind: 'unreadable', reason: 'git rev-parse --git-common-dir exited 128: fatal: not a git repository' };

/**
 * The install's git hooks reads, in memory: the hooks place of each repository folder is its entry in `places`
 * (none: `NO_REPOSITORY`), the mode of a file its entry in `modes` (none: unreadable). `setMode` keeps the mode in
 * `modes`, unless `modeFails`, and logs each call in `set`.
 */
export class FakeGitHooks implements GitHooks {
  readonly places = new Map<string, HooksPlace>();
  readonly modes = new Map<string, number>();
  /** The paths that are symbolic links. */
  readonly links = new Set<string>();
  readonly set: { path: string; mode: number }[] = [];
  modeFails = false;

  place(dir: string): Promise<HooksPlace> {
    return Promise.resolve(this.places.get(dir) ?? NO_REPOSITORY);
  }

  mode(path: string): Promise<number | undefined> {
    return Promise.resolve(this.modes.get(path));
  }

  setMode(path: string, mode: number): Promise<boolean> {
    this.set.push({ path, mode });
    if (this.modeFails) {
      return Promise.resolve(false);
    }
    this.modes.set(path, mode);
    return Promise.resolve(true);
  }

  isLink(path: string): Promise<boolean> {
    return Promise.resolve(this.links.has(path));
  }
}
