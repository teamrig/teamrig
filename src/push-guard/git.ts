import { execFileSync } from 'node:child_process';
import { GIT_HARDENING_ARGS, runGit as runKitGit, type GitRead, type GitRun } from '../core/git-run.ts';
import { COMMIT_LOG_FORMAT, parseCommitLog, type CommitLog } from './commit-size.ts';
import type { HelperChain, HelperEntry } from './helper-chain.ts';
import type { ConfigValue } from './invocations.ts';
import { commitLogOnLocalDrives, helperChainOnLocalDrives, onLocalDrivesOnly } from './local-git.ts';
import type { RepoState } from './push.ts';
import { scaledLimitMs } from '../core/time-limit.ts';

/** The limit on one state read (branch, head, push target, a config value), stretched by `$TEAMRIG_TIME_SCALE`. */
const STATE_READ_TIMEOUT_MS = 5_000;

/**
 * One git query, trimmed: git's answer, where a failed or empty one (no upstream, a detached HEAD) reads as none, or
 * which query git did not answer and why (T3384). A git that did not start, was stopped by the timeout or died starting
 * says nothing of the repository, so the guard never reads it as a branch with no upstream.
 */
function readGit(dir: string, args: readonly string[]): GitRead<string | undefined> {
  const run = runKitGit(dir, args, STATE_READ_TIMEOUT_MS);
  if (run.unanswered !== undefined) {
    return { ok: false, reason: `git ${args.join(' ')} in ${dir} did not answer: ${run.unanswered}` };
  }
  const value = run.status === 0 ? run.stdout.trim() : '';
  return { ok: true, value: value === '' ? undefined : value };
}

/** A query's answer, or none when git did not answer: for a reader that only shows it, never one that judges by it. */
function answerOf(read: GitRead<string | undefined>): string | undefined {
  return read.ok ? read.value : undefined;
}

/** One config value as git in `dir` reads it: git exits 1 for a key that is not set, and fails otherwise for no git or no folder. */
function readConfig(dir: string, key: string): ConfigValue {
  try {
    const value = execFileSync('git', [...GIT_HARDENING_ARGS, 'config', '--get', key], { cwd: dir, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: scaledLimitMs(STATE_READ_TIMEOUT_MS) });
    return { kind: 'set', value: value.replace(/\r?\n$/, '') };
  } catch (error) {
    return error instanceof Error && 'status' in error && error.status === 1 ? { kind: 'unset' } : { kind: 'unreadable' };
  }
}

/** Repository state from the git CLI, read only in a folder on this host's drives (T3339). */
export const GIT_CLI: RepoState = onLocalDrivesOnly({
  // symbolic-ref names a branch before its first commit, and nothing on a detached HEAD.
  branch: (dir) => readGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD']),
  head: (dir) => answerOf(readGit(dir, ['rev-parse', '--short', '-q', '--verify', 'HEAD'])),
  // A name starting with `-` would read as an option, so it has no push target the guard can ask for.
  pushTarget: (dir, branch) => (branch?.startsWith('-') === true ? { ok: true, value: undefined } : readGit(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch ?? ''}@{push}`])),
  config: readConfig,
});

/**
 * The limit on one commit-log query. The push guard runs it, once per update a Bash line pushes, inside its own 12 s
 * limit (guard-runner.ts), so it gets less than the kit's query limit.
 */
export const COMMIT_LOG_TIMEOUT_MS = 5_000;

/** Runs one git query in `dir` with a time limit; the kit's runner keeps a run that gave no answer apart from git's own exit. */
export type GitRunner = (dir: string, args: readonly string[], timeoutMs: number) => GitRun;

/** The newest commits of a range the size rule reads; older ones in a longer range go unchecked. */
export const COMMIT_LOG_MAX = 200;

/**
 * Commits from git through `run`, with renames detected so a moved file weighs its edits, not its length. A run that
 * gave no answer reads as `unanswered` (#1523), so a slow host is never reported as git refusing the range.
 */
export function commitLogWith(run: GitRunner): CommitLog {
  return {
    between: (dir, base, tip) => {
      const range = `${base}..${tip}`;
      const args = ['-c', 'core.quotePath=false', 'log', '-M', '--numstat', `--format=${COMMIT_LOG_FORMAT}`, `--max-count=${COMMIT_LOG_MAX}`, '--end-of-options', range, '--'];
      const done = run(dir, args, COMMIT_LOG_TIMEOUT_MS);
      if (done.unanswered !== undefined) {
        return { kind: 'unanswered', reason: done.unanswered };
      }
      return done.status === 0 ? { kind: 'listed', commits: parseCommitLog(done.stdout) } : { kind: 'refused' };
    },
  };
}

/** Commits from the git CLI, read only in a folder on this host's drives (T3339). */
export const GIT_COMMIT_LOG: CommitLog = commitLogOnLocalDrives(commitLogWith(runKitGit));

/**
 * The entries of `git config -z --get-regexp`: each `<key>\n<value>\0`, a key with no value (`[credential] helper`)
 * as `<key>\0`, which reads as an empty value, as git refuses it rather than run a helper.
 */
export function parseHelperEntries(stdout: string): HelperEntry[] {
  return stdout
    .split('\0')
    .filter((record) => record !== '')
    .map((record) => {
      const newline = record.indexOf('\n');
      return newline === -1 ? { key: record, value: '' } : { key: record.slice(0, newline), value: record.slice(newline + 1) };
    });
}

/**
 * The credential helpers git in a folder reads, from git through `run`: git lists every scope, include and `-c` in
 * the order it reads them, and exits 1 when no key matches. A run that gave no answer, or any other failure, is not
 * ok, so the guard never reads it as no helpers.
 */
export function helperChainWith(run: GitRunner): HelperChain {
  return {
    entries: (dir) => {
      const args = ['config', '-z', '--get-regexp', '^credential\\.(.*\\.)?helper$'];
      const done = run(dir, args, STATE_READ_TIMEOUT_MS);
      if (done.unanswered !== undefined) {
        return { ok: false, reason: `git ${args.join(' ')} in ${dir} did not answer: ${done.unanswered}` };
      }
      if (done.status === 1) {
        return { ok: true, value: [] };
      }
      return done.status === 0 ? { ok: true, value: parseHelperEntries(done.stdout) } : { ok: false, reason: `git ${args.join(' ')} in ${dir} failed with ${String(done.status)}` };
    },
  };
}

/** The credential helpers from the git CLI, read only in a folder on this host's drives (T3339). */
export const GIT_HELPER_CHAIN: HelperChain = helperChainOnLocalDrives(helperChainWith(runKitGit));
