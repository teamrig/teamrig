import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readTextIfPresent } from '../lib/files.ts';
import { createGit, type Git } from '../lib/git.ts';
import { parsePassRecord, type PassRecord } from '../../src/push-guard/pass-record.ts';
import { type CheckLimits, type CheckRun, machineLimits, runProgram, runSpecs } from './check-run.ts';
import { type CheckScope, recordPathOf, recordPathsFor } from './check-scope.ts';
import { protectedPushRefusal } from './protected-refs.ts';

/**
 * The local gate: runs every check CI runs on a committed tree, on this machine, and records the pass so a
 * tree is checked once. The record (src/push-guard/pass-record.ts) lives at `<git common dir>/local-ci/<tree sha>.json`,
 * so every worktree of the clone shares it, and is written only when every check passed on a clean checkout the
 * checks left as they found it. The pre-push hook and `tools/ci/local.ts` read it first; any tool that proves a tree
 * the same way may write it. A short proof (check-scope.ts) runs fewer checks and keeps its record apart, in
 * `local-ci/short/`, which only another short proof reads.
 */

/** Hands on each finished test's result at once, so the silence limit bounds one test, not its whole file (T8296). */
const FINISHED_TEST_OUTPUT = new URL('./finished-test-output.ts', import.meta.url).href;

/** One check: a CI job or step, as a command run from the repo root. */
export interface LocalCheck {
  /** What it prints; CI's job name where the job is one check. */
  readonly name: string;
  /** The program and its arguments; `node` runs this Node. */
  readonly argv: readonly [string, ...string[]];
  /** The folder it runs in, relative to the repo root; the root when absent. */
  readonly cwd?: string;
  /** Runs with an empty home and Claude config folder, so no account, settings or other plugins reach it. */
  readonly isolatedHome?: boolean;
  /**
   * When its program is not installed here, a proof short of full skips it, printing this note (where the check is
   * still proven) instead of failing; a full proof still fails. For a program a contributor need not have (T6787).
   */
  readonly skipWhenAbsent?: string;
  /**
   * The files it cannot do without, relative to the repo root: with one gone it fails, naming each, and its program
   * never starts. For a program that passes over a missing file, as `node --test` does while it finds another (T8077).
   */
  readonly needs?: readonly string[];
  /**
   * Spec files, each added to `argv` (a `node --test`) in a run of its own, so one that hangs is ended at its own limit
   * and named while the others finish (T8191).
   */
  readonly specs?: readonly string[];
}

export interface GateDeps {
  /** git in the repo root. */
  readonly git: Git;
  readonly root: string;
  readonly run: (check: LocalCheck) => Promise<CheckRun>;
  /** A file's text, or undefined when there is none. */
  readonly readText: (path: string) => string | undefined;
  /** Writes a file, creating its folder. */
  readonly writeText: (path: string, text: string) => void;
  readonly now: () => Date;
  /** The Node version the checks ran on, for the record. */
  readonly node: string;
  readonly out: (line: string) => void;
}

export type Verdict = { readonly passed: true } | { readonly passed: false; readonly reason: string };

const PASSED: Verdict = { passed: true };
const ZERO_SHA = /^0+$/;

const short = (sha: string): string => sha.slice(0, 7);
const seconds = (ms: number): string => `${Math.round(ms / 1000)}s`;
const firstLines = (text: string): string => text.split('\n').slice(0, 3).join('; ');

async function gitLine(git: Git, args: readonly string[]): Promise<string> {
  return (await git.text(args)).trim();
}

/** Prints a failed check with its output, and gives the refusal naming what it failed on and, where the gate ended it, why. */
function failureOf(deps: GateDeps, check: LocalCheck, result: CheckRun, on: string): Verdict {
  const how = result.stopped === undefined ? `exit ${result.status ?? 'none: it did not start or was killed'}` : `stopped: ${result.stopped}`;
  deps.out(`FAIL: ${check.name} (${how}, ${seconds(result.ms)})`);
  deps.out(result.output.trimEnd());
  const why = result.stopped === undefined ? '' : `: ${result.stopped}, so it was stopped`;
  return { passed: false, reason: `${check.name} failed on ${on}${why}` };
}

/** What a proof of each scope prints its lines as. */
const LABEL: Readonly<Record<CheckScope, string>> = { full: 'local checks', light: 'pre-push checks', short: 'short checks' };

const commonDirOf = (deps: GateDeps): Promise<string> => gitLine(deps.git, ['rev-parse', '--git-common-dir']);

/** The first record that proves `tree` for the scope (check-scope.ts), or undefined. */
function earlierPass(deps: GateDeps, scope: CheckScope, commonDir: string, tree: string): PassRecord | undefined {
  for (const path of recordPathsFor(scope, deps.root, commonDir, tree)) {
    const record = parsePassRecord(deps.readText(path), tree);
    if (record !== undefined) return record;
  }
  return undefined;
}

/**
 * Proves the tree checked out in the repo root: refuses uncommitted changes, reuses a record that proves the tree for
 * the scope, else runs every check in order, stopping at the first failure with its output, refuses when the checks
 * changed the checkout, and records the pass where the scope keeps it (check-scope.ts).
 */
export async function proveHead(checks: readonly LocalCheck[], deps: GateDeps, scope: CheckScope = 'full'): Promise<Verdict> {
  const status = await deps.git.text(['status', '--porcelain']);
  if (status.trim() !== '') return { passed: false, reason: `the checkout has uncommitted changes (${firstLines(status.trim())}): commit or stash them, the checks prove a committed tree` };
  const tree = await gitLine(deps.git, ['rev-parse', 'HEAD^{tree}']);
  const commit = await gitLine(deps.git, ['rev-parse', 'HEAD']);
  const commonDir = await commonDirOf(deps);
  const earlier = earlierPass(deps, scope, commonDir, tree);
  if (earlier !== undefined) {
    deps.out(`${LABEL[scope]}: passed earlier on tree ${short(tree)} (commit ${short(earlier.commit)}, ${earlier.passedAt}, ${earlier.checks.length} check(s))`);
    return PASSED;
  }
  if (checks.length === 0) return { passed: false, reason: 'no checks are listed: nothing would prove the tree' };

  const ran: string[] = [];
  for (const check of checks) {
    const result = await deps.run(check);
    if (result.missing === true && check.skipWhenAbsent !== undefined && scope !== 'full') {
      deps.out(`skip: ${check.name} (${check.argv[0]} is not installed): ${check.skipWhenAbsent}`);
      continue;
    }
    if (result.status !== 0) return failureOf(deps, check, result, `tree ${short(tree)}`);
    deps.out(`pass: ${check.name} (${seconds(result.ms)})`);
    ran.push(check.name);
  }

  const statusAfter = (await deps.git.text(['status', '--porcelain'])).trim();
  const treeAfter = await gitLine(deps.git, ['rev-parse', 'HEAD^{tree}']);
  if (statusAfter !== '' || treeAfter !== tree) {
    const what = statusAfter !== '' ? firstLines(statusAfter) : `HEAD now holds tree ${short(treeAfter)}`;
    return { passed: false, reason: `the checks left the checkout changed (${what}): a generated file differs from the committed one, commit it and push again` };
  }
  // The record lists only the checks that ran, so it never claims a skipped one passed.
  const record: PassRecord = { tree, commit, checks: ran, passedAt: deps.now().toISOString(), node: deps.node };
  const path = recordPathOf(scope, deps.root, commonDir, tree);
  deps.writeText(path, `${JSON.stringify(record, null, 2)}\n`);
  const skipped = checks.length - ran.length;
  deps.out(`${LABEL[scope]}: ${ran.length} passed${skipped === 0 ? '' : `, ${skipped} skipped`} on tree ${short(tree)}, recorded in ${path}`);
  return PASSED;
}

/** One line git gives a pre-push hook on stdin. */
export interface PushUpdate {
  readonly localRef: string;
  readonly localSha: string;
  readonly remoteRef: string;
}

/** The updates in a pre-push hook's stdin (`<local ref> <local sha> <remote ref> <remote sha>` per line). */
export function parsePushUpdates(text: string): PushUpdate[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const fields = line.split(/\s+/);
      const [localRef, localSha, remoteRef] = fields;
      if (fields.length !== 4 || localRef === undefined || localSha === undefined || remoteRef === undefined) {
        throw new Error(`pre-push: unexpected line from git: ${line}`);
      }
      return { localRef, localSha, remoteRef };
    });
}

/**
 * Refuses a push that updates or deletes a protected branch (protected-refs.ts), then proves each commit it sends:
 * a deletion sends none; every other commit first passes its own scan (`scanOf`), whatever record its tree has, since a
 * record says nothing of the commits behind the tree (T8107); then a commit whose tree has a record proving it for the
 * scope passes; the commit checked out runs the checks; any other is refused, since the checks run on the checkout.
 */
export async function provePush(updates: readonly PushUpdate[], scanOf: (commit: string) => LocalCheck, checks: readonly LocalCheck[], deps: GateDeps, scope: CheckScope = 'full'): Promise<Verdict> {
  if (updates.length === 0) {
    deps.out('local checks: nothing to push');
    return PASSED;
  }
  const refusal = protectedPushRefusal(updates.map((update) => update.remoteRef));
  if (refusal !== undefined) return { passed: false, reason: refusal };
  for (const commit of new Set(updates.map((update) => update.localSha).filter((sha) => !ZERO_SHA.test(sha)))) {
    const scan = scanOf(commit);
    const result = await deps.run(scan);
    if (result.status !== 0) return failureOf(deps, scan, result, `commit ${short(commit)}`);
    deps.out(`pass: ${scan.name} ${short(commit)} (${seconds(result.ms)})`);
  }
  const head = await gitLine(deps.git, ['rev-parse', 'HEAD']);
  for (const update of updates) {
    if (ZERO_SHA.test(update.localSha)) {
      deps.out(`local checks: ${update.remoteRef} is deleted, nothing to check`);
      continue;
    }
    const tree = await gitLine(deps.git, ['rev-parse', `${update.localSha}^{tree}`]);
    const earlier = earlierPass(deps, scope, await commonDirOf(deps), tree);
    if (earlier !== undefined) {
      deps.out(`${LABEL[scope]}: ${update.localRef} (tree ${short(tree)}) passed earlier (${earlier.passedAt}, ${earlier.checks.length} check(s))`);
      continue;
    }
    if (update.localSha !== head) {
      return { passed: false, reason: `${update.localRef} is at ${short(update.localSha)}, but the checkout has ${short(head)} and the checks run on the checkout: check out ${update.localRef} and push again` };
    }
    const verdict = await proveHead(checks, deps, scope);
    if (!verdict.passed) return verdict;
  }
  return PASSED;
}

/** The environment a check runs in: the caller's, without the GIT_* variables a git hook sets, which would point a check's own git calls at this repo. */
export function checkEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_/i.test(name) && name !== 'NODE_TEST_CONTEXT'));
}

/** An environment whose home and Claude config folder are the given empty folder. */
export function isolatedEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  return { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude') };
}

/** The files the check needs that are not in the checkout. */
function goneFiles(root: string, check: LocalCheck): string[] {
  return (check.needs ?? []).filter((path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile() !== true);
}

/**
 * Runs checks as child processes from the repo root, capturing their output, each one ended past its limit; one that
 * lacks a file it needs fails unrun.
 */
export function spawnChecks(root: string, env: NodeJS.ProcessEnv, limits: CheckLimits = machineLimits()): (check: LocalCheck) => Promise<CheckRun> {
  return async (check) => {
    const gone = goneFiles(root, check);
    if (gone.length > 0) return { status: 1, output: gone.map((path) => `${path} is not in the checkout, and this check needs it\n`).join(''), ms: 0 };
    const home = check.isolatedHome === true ? mkdtempSync(join(tmpdir(), 'teamrig-local-home-')) : undefined;
    try {
      if (home !== undefined) mkdirSync(join(home, '.claude'));
      const [program, ...args] = check.argv;
      const run = (added: readonly string[], idleMs: number): Promise<CheckRun> =>
        runProgram(
          {
            program: program === 'node' ? process.execPath : program,
            args: [...args, ...added],
            cwd: check.cwd === undefined ? root : join(root, check.cwd),
            env: home === undefined ? env : isolatedEnv(env, home),
            idleMs,
          },
          limits,
        );
      if (check.specs === undefined) return await run([], limits.checkIdleMs);
      return await runSpecs(check.specs, (file) => run(['--import', FINISHED_TEST_OUTPUT, file], limits.specIdleMs), limits.lanes);
    } finally {
      if (home !== undefined) rmSync(home, { recursive: true, force: true });
    }
  };
}

/** Writes a file, creating its folder. */
export function writeTextFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** What the gate uses on this machine: git in the repo root, files on disk, checks as child processes of this Node. */
export function machineDeps(root: string, env: NodeJS.ProcessEnv, out: (line: string) => void): GateDeps {
  return {
    git: createGit(root),
    root,
    run: spawnChecks(root, checkEnv(env)),
    readText: readTextIfPresent,
    writeText: writeTextFile,
    now: () => new Date(),
    node: process.version,
    out,
  };
}
