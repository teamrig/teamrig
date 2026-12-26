import { parseArgs } from 'node:util';
import type { CommitLog } from '../../src/push-guard/commit-size.ts';
import { commitLogWith, type GitRunner } from '../../src/push-guard/git.ts';
import { commitLogOnLocalDrives } from '../../src/push-guard/local-git.ts';
import { revisionsFromGithubEnv, type ReadText, type Revisions } from './github-range.ts';

/** The base a local run compares with when `--base` is not given. */
const DEFAULT_BASE = 'origin/main';

/**
 * The limit on a check's commit-log query. The push guard's 5 s fits its 12 s hook; a check in a push or in CI has no
 * such bound, and at 5 s a busy host failed whole pushes (T7860). The slowest git query seen there took 30 s.
 */
export const RANGE_LOG_TIMEOUT_MS = 60_000;

export interface RangeCheckDeps {
  /** The repository the commits are read from. */
  readonly dir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readText: ReadText;
  readonly git: GitRunner;
  readonly out: (line: string) => void;
}

/** One check over a range of commits; it returns the exit code. */
export type RangeCheck = (ends: Revisions, deps: { readonly dir: string; readonly commitLog: CommitLog; readonly out: (line: string) => void }) => number;

/**
 * Runs one check over a branch's commits: those since `--base` (default origin/main), or with `--github` those the
 * GitHub Actions event names. Both checks read git through here, so neither can take the guard's shorter limit.
 */
export async function runRangeCheck(args: readonly string[], check: RangeCheck, deps: RangeCheckDeps): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      base: { type: 'string' },
      github: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const ends: Revisions = values.github
    ? await revisionsFromGithubEnv(deps.env, deps.readText)
    : { base: values.base ?? DEFAULT_BASE, head: 'HEAD' };
  return check(ends, { dir: deps.dir, commitLog: commitLogOnLocalDrives(commitLogWith(deps.git, RANGE_LOG_TIMEOUT_MS)), out: deps.out });
}
