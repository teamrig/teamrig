import { runGit, type GitRun, type GitRunner } from '../core/git-run.ts';
import { normalisePath } from './paths.ts';

/** One `git grep` as the secret guard asks git about it: the trees it searches, the index or the work tree, and its pathspecs. */
export interface GitGrepSearch {
  /** The revisions it searches (`origin/main`, `HEAD`); none for the work tree or the index. */
  readonly trees: readonly string[];
  /** True for `--cached`: the index, not the work tree. */
  readonly cached: boolean;
  /** Every word after `--`, the ones that exclude too, as git reads them. */
  readonly pathspecs: readonly string[];
}

/**
 * The tracked files a `git grep` reads, as git itself picks them: absolute, `/`-separated; undefined when git does
 * not settle it, so the caller reads the pathspecs' text instead.
 */
export interface GitPicks {
  files(dir: string, search: GitGrepSearch): string[] | undefined;
}

/** For a line not run on this host: no pick settles, so the guard reads a pathspec's text alone. */
export const NO_GIT_PICKS: GitPicks = { files: () => undefined };

/**
 * `picks`, asked only while `allowed` holds; `allowed` is asked once, at the first pick, so a line with no pathspec to
 * settle spends no git call on it. Where it does not hold, no pick settles and the text rule decides.
 */
export function gatedGitPicks(picks: GitPicks, allowed: () => boolean): GitPicks {
  let open: boolean | undefined;
  return {
    files(dir, search) {
      open ??= allowed();
      return open ? picks.files(dir, search) : undefined;
    },
  };
}

/** Well inside a guard's time limit, as `gitWorkTree` (credential-reads.ts); a slower git leaves the text rule to decide. */
export const GIT_PICKS_TIMEOUT_MS = 3_000;

/**
 * Asks git which tracked files a `git grep` reads: the same search with an empty pattern, which every file with a line
 * fits, listing names only (`-l -z --full-name`), made absolute from the work tree's top. git matches the pathspecs
 * itself (`git ls-tree` would not: it reads them as plain paths), so no glob of ours can differ from git's. None of
 * the line's own options are passed, as some start a program (`-O`); the search then lists every file the line's
 * could read, and more. A file with no line prints nothing and is left out. Exit 1 with nothing said is "no file";
 * anything else git does not answer, or a name not under a searched tree, settles nothing.
 */
export function gitPicksOf(run: GitRunner = runGit): GitPicks {
  return {
    files(dir, search) {
      const top = run(dir, ['rev-parse', '--show-toplevel'], GIT_PICKS_TIMEOUT_MS);
      const root = answered(top) && top.status === 0 ? normalisePath(top.stdout.trim()) : '';
      if (root === '') {
        return undefined;
      }
      const args = ['grep', '-l', '-z', '--full-name', ...(search.cached ? ['--cached'] : []), '-e', '', ...search.trees, '--', ...search.pathspecs];
      const listed = run(dir, args, GIT_PICKS_TIMEOUT_MS);
      if (!answered(listed)) {
        return undefined;
      }
      if (listed.status === 1 && listed.stdout === '' && listed.stderr.trim() === '') {
        return [];
      }
      if (listed.status !== 0) {
        return undefined;
      }
      const names = listed.stdout.split('\0').filter((name) => name !== '');
      const paths = names.map((name) => pathIn(name, search.trees));
      return paths.every((path) => path !== undefined) ? paths.map((path) => `${root}/${path}`) : undefined;
    },
  };
}

/** True when git ran and exited by itself (git-run.ts `unansweredOf`). */
function answered(run: GitRun): boolean {
  return run.unanswered === undefined;
}

/** A listed name's path from the top: as listed for the work tree or index, after its `<tree>:` for a tree. */
function pathIn(name: string, trees: readonly string[]): string | undefined {
  if (trees.length === 0) {
    return name;
  }
  const tree = trees.find((one) => name.startsWith(`${one}:`));
  return tree === undefined ? undefined : name.slice(tree.length + 1);
}

/** This host's git. */
export const DISK_GIT_PICKS: GitPicks = gitPicksOf();
