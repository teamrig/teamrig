import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { errorCode } from './guards.ts';
import type { Env } from './home.ts';
import { NODE_PRIORITIES, atNormalPriority, type Priorities } from './priority.ts';
import { scaledLimitMs } from './time-limit.ts';

/**
 * Runs the git CLI for the kit's git ports: in the folder a command names, never in a repository a caller's hook
 * points git at, and with stdout and stderr captured.
 */

/** How a git step that changes something ended: done, or git's own reason for refusing it. */
export type GitOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * A read's answer, or which read git did not answer and why (T3368): a git that did not start, was stopped or died
 * starting is never taken for git's "no".
 */
export type GitRead<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/** A query answers in well under a second. */
export const QUERY_TIMEOUT_MS = 10_000;

/**
 * Variables that point git at a repository other than the one its folder is in, as a git hook sets them. Each run
 * drops them, so git acts on the worktree the command names and never on the repository a caller's hook runs in.
 */
const REPOSITORY_VARIABLES = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']);

/**
 * Variables that would have git ask a person for a user name or key, set so it never does: git runs unattended here,
 * where a prompt waits for no one, and a key typed into one would bypass the key teamrig picks. An empty GIT_ASKPASS
 * also stops git falling back to `core.askPass` and SSH_ASKPASS.
 */
const NO_PROMPTS: Readonly<Record<string, string>> = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' };
const PROMPT_VARIABLES = new Set(Object.keys(NO_PROMPTS));

/**
 * Config every kit git run sets ahead of its own words, over what the repository it runs in says. `core.fsmonitor`
 * names a program git starts on each index refresh (`git status`, `git diff`); the folder a command names can be a
 * repository someone else made, and an AI CLI may run an allowed teamrig command outside its sandbox (T6144), so no
 * repository's config may start a program there.
 */
export const GIT_HARDENING_ARGS = ['-c', 'core.fsmonitor=false'] as const;

/** `env` with git's prompts off and all else kept, the variables that redirect git too. */
export function withoutPrompts(env: Env): Env {
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => !PROMPT_VARIABLES.has(name.toUpperCase()))), ...NO_PROMPTS };
}

/** The process environment without the variables that redirect git, and with git's prompts off. */
export function gitEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return withoutPrompts(Object.fromEntries(Object.entries(env).filter(([name]) => !REPOSITORY_VARIABLES.has(name.toUpperCase()))));
}

export interface GitRun {
  /** The exit code; null when git did not run or was stopped. */
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /**
   * Why git gave no answer of its own (T3368), as {@link unansweredOf} reads it; undefined when git ran and exited by
   * itself, whatever its code, since git's own "no" (1, 128) is an answer.
   */
  readonly unanswered?: string;
  /** True when `unanswered` is because the working folder is missing or not a directory, not git itself. */
  readonly missingDir?: boolean;
}

/** The highest code a program's own exit gives; Windows reports a process that died starting as an NTSTATUS above it. */
const HIGHEST_EXIT_CODE = 255;

/** How a spawned git ended, as `spawnSync` reports it. */
export interface GitEnd {
  readonly error?: Error;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
}

/**
 * Why git gave no answer of its own, or undefined when it ran and exited by itself (T3368): it did not start, it was
 * stopped (by the query timeout too), or it ended with a code no program's own exit gives, such as 0xC0000142 when
 * Windows cannot start one more process under load. A reader must never take such a run for git's "no".
 */
export function unansweredOf(end: GitEnd): string | undefined {
  if (end.error !== undefined) {
    return end.error.message;
  }
  if (end.status === null) {
    return `stopped by ${end.signal ?? 'a signal'}`;
  }
  if (end.status < 0 || end.status > HIGHEST_EXIT_CODE) {
    return `ended with 0x${(end.status >>> 0).toString(16).toUpperCase()}, as a process that died starting does`;
  }
  return undefined;
}

/** Why `dir` cannot hold a spawned git run, or undefined when `dir` exists as a directory. */
function workingFolderProblem(dir: string): string | undefined {
  try {
    return statSync(dir).isDirectory() ? undefined : `the working folder is not a directory: ${dir}`;
  } catch (error) {
    const code = errorCode(error);
    return code === 'ENOENT' || code === 'ENOTDIR' ? `the working folder does not exist: ${dir}` : undefined;
  }
}

/**
 * Classifies an unanswered git spawn in `dir`: when `spawnSync` fails with ENOENT or ENOTDIR because `dir` is absent
 * or not a directory, names `dir` instead of reporting a misleading `spawnSync git ENOENT`.
 */
export function unansweredIn(dir: string, end: GitEnd): { readonly unanswered?: string; readonly missingDir?: true } {
  const code = errorCode(end.error);
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    const problem = workingFolderProblem(dir);
    if (problem !== undefined) {
      return { unanswered: problem, missingDir: true };
    }
  }
  const unanswered = unansweredOf(end);
  return unanswered === undefined ? {} : { unanswered };
}

/** The most a git run may print; one that prints more is stopped, and reads as unanswered. */
export const QUERY_MAX_BYTES = 16 * 1024 * 1024;

/**
 * One git run with `timeout` as its limit, stretched by `$TEAMRIG_TIME_SCALE` (time-limit.ts). Own process on purpose:
 * git takes the machine's environment with its repository and prompt variables cut (gitEnvironment), so no session's
 * variable changes its answer. At normal priority under a lowered step, which would starve it past its limit (T7966).
 */
export function runGit(dir: string, args: readonly string[], timeout: number = QUERY_TIMEOUT_MS): GitRun {
  const result = atNormalPriority(() => spawnSync('git', [...GIT_HARDENING_ARGS, ...args], { cwd: dir, windowsHide: true, env: gitEnvironment(process.env), encoding: 'utf8', timeout: scaledLimitMs(timeout), maxBuffer: QUERY_MAX_BYTES }));
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', ...unansweredIn(dir, result) };
}

/** Runs one git command in `dir` with its words and timeout, as {@link runGit} does. */
export type GitRunner = (dir: string, args: readonly string[], timeout?: number) => GitRun;

/**
 * A runner for queries that runs a query git gave no answer of its own to (stopped at its timeout on a loaded host,
 * or it could not start) once more, so the first stall never reads as git's "no" or as "git could not tell" (#847).
 * Only for queries: a step that changes something is never run twice.
 */
export function retryUnanswered(run: GitRunner): GitRunner {
  return (dir, args, timeout) => againIfUnanswered(() => run(dir, args, timeout));
}

/** `attempt` once more when git gave no answer of its own to the first, except when the working folder itself is missing. */
function againIfUnanswered<T extends { readonly unanswered?: string; readonly missingDir?: boolean }>(attempt: () => T): T {
  const first = attempt();
  return first.unanswered === undefined || first.missingDir === true ? first : attempt();
}

/** The readers of git's answers to queries: each reads undefined when git says no or gives no answer of its own. */
export interface GitQueries {
  /** A query's stdout when git exits 0, else undefined; `timeout` as {@link runGit} takes it. */
  query(dir: string, args: readonly string[], timeout?: number): string | undefined;
  /** A one-line query, trimmed; an empty answer reads as unknown too. */
  queryLine(dir: string, args: readonly string[]): string | undefined;
}

/** The query readers over `run`, each query asked again once when git stalled on it ({@link retryUnanswered}). */
export function queriesBy(run: GitRunner): GitQueries {
  const ask = retryUnanswered(run);
  const query = (dir: string, args: readonly string[], timeout?: number): string | undefined => {
    const result = ask(dir, args, timeout);
    return result.status === 0 ? result.stdout : undefined;
  };
  const queryLine = (dir: string, args: readonly string[]): string | undefined => {
    const value = query(dir, args)?.trim();
    return value === '' ? undefined : value;
  };
  return { query, queryLine };
}

const GIT_QUERIES = queriesBy(runGit);

/**
 * A query fed `input` on stdin whose stdout is kept as bytes, for an answer that counts its lengths in bytes, such as
 * `git cat-file --batch` (T4035); asked again once when git stalled on it, and undefined unless git exits 0.
 * Own process on purpose: git takes the machine's environment, as {@link runGit} says. `timeout` as {@link runGit}
 * takes it: a read whose work grows with its input gives a limit that grows with it.
 */
export function queryBytes(dir: string, args: readonly string[], input: string, maxBuffer: number, timeout: number = QUERY_TIMEOUT_MS): Buffer | undefined {
  const result = againIfUnanswered(() => {
    const run = atNormalPriority(() => spawnSync('git', [...GIT_HARDENING_ARGS, ...args], { cwd: dir, windowsHide: true, env: gitEnvironment(process.env), input, timeout: scaledLimitMs(timeout), maxBuffer }));
    return { status: run.status, stdout: run.stdout, ...unansweredIn(dir, run) };
  });
  return result.unanswered === undefined && result.status === 0 ? result.stdout : undefined;
}

/** Runs one query and keeps its stdout as bytes, as {@link queryBytes} does. */
export type BytesQuery = typeof queryBytes;

/**
 * Every setting git applies in `dir` under `env`, as `git config -z --show-scope --list` prints it, for a program git
 * itself started that must see what that git sees; undefined unless git exits 0. Unlike {@link runGit} it keeps the
 * variables that name a repository (`git --git-dir` passes GIT_DIR on), and drops GIT_CONFIG alone: that one points
 * `git config`, and no other git command, at another file. Asked again once when git stalled on it. At normal priority
 * under a lowered step: starved past its limit there, a queued push would get no key (T8292).
 */
export function effectiveGitSettings(dir: string, env: NodeJS.ProcessEnv, priorities: Priorities = NODE_PRIORITIES): string | undefined {
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== 'GIT_CONFIG'));
  const result = againIfUnanswered(() => {
    const run = atNormalPriority(() => spawnSync('git', [...GIT_HARDENING_ARGS, 'config', '-z', '--show-scope', '--list'], { cwd: dir, windowsHide: true, env: kept, encoding: 'utf8', timeout: scaledLimitMs(QUERY_TIMEOUT_MS), maxBuffer: 16 * 1024 * 1024 }), priorities);
    return { status: run.status, stdout: run.stdout, ...unansweredIn(dir, run) };
  });
  return result.unanswered === undefined && result.status === 0 ? result.stdout : undefined;
}

/** A query's stdout when git exits 0, else undefined; a query git stalled on is asked again once. */
export function query(dir: string, args: readonly string[]): string | undefined {
  return GIT_QUERIES.query(dir, args);
}

/** A one-line query, trimmed; an empty answer reads as unknown too. A query git stalled on is asked again once. */
export function queryLine(dir: string, args: readonly string[]): string | undefined {
  return GIT_QUERIES.queryLine(dir, args);
}

/** A changing step's outcome: done on exit 0, else git's stderr, or the exit code when git said nothing. */
export function outcome(run: GitRun, what: string): GitOutcome {
  if (run.status === 0) {
    return { ok: true };
  }
  const said = run.stderr.trim();
  return { ok: false, reason: said === '' ? `${what} exited ${run.status ?? 'without a code'}` : said };
}
