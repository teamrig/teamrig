import type { GitGrepSearch, GitPicks } from '../secret-guard/git-picks.ts';

/** One ask a `FakeGitPicks` was given. */
export interface GitPicksAsk {
  readonly dir: string;
  readonly search: GitGrepSearch;
}

/**
 * A `GitPicks` that answers every ask with `files` (undefined: git settles nothing), recording each ask, so a spec sees
 * whether the guard asked git and with which search.
 */
export class FakeGitPicks implements GitPicks {
  readonly asked: GitPicksAsk[] = [];
  private readonly answer: readonly string[] | undefined;

  constructor(files: readonly string[] | undefined) {
    this.answer = files;
  }

  files(dir: string, search: GitGrepSearch): string[] | undefined {
    this.asked.push({ dir, search });
    return this.answer === undefined ? undefined : [...this.answer];
  }
}
