import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { cpuWorkersOf } from '../../src/core/cpu-workers.ts';
import { EXIT_CLEAN, EXIT_FINDINGS, EXIT_USAGE } from '../lib/exit.ts';
import { readTextIfPresent } from '../lib/files.ts';
import { createGit } from '../lib/git.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import {
  COVERAGE_USAGE,
  coverageFindings,
  coverageGaps,
  coverageOptions,
  coverageRun,
  coverageTempBase,
  coverageTotals,
  parsePolicy,
  POLICY_FILE,
  removeRunDirs,
  runDirPrefix,
  SOURCE_DIRS,
  staleRunDirs,
  suiteArgs,
  suiteEnv,
  suiteWorkers,
} from './coverage.ts';
import { hangFinding, runSuite } from './suite-run.ts';

/**
 * Runs the whole test suite of this repo (or `--root <repo>`) once with coverage, then fails on a failing, skipped or
 * todo test, a source file no test loads, or a file or total below the floors in tools/ci/coverage.json.
 * `--alone` (CI, where the runner's VM runs this job only) runs a test file a core at once, not half (suiteWorkers).
 * A passing run lists the files leaving the most uncovered, `--gaps <n>` of them (DEFAULT_GAP_FILES), before its totals.
 * A suite that prints nothing for the policy's suiteIdleSeconds is stopped with its tree and fails as hung.
 * The run keeps its temporary files, Node's coverage folder among them, in one folder under teamrig's home
 * (`<home>/tmp/coverage`) that it removes at the end; a later run removes the folders of runs that were killed before
 * they could (#1585). A folder a leftover process still holds is reported and kept, never a failed gate (T4233).
 */
async function main(args: readonly string[]): Promise<number> {
  const { root: given, rest } = takeRoot(args);
  const options = coverageOptions(rest);
  if (options.kind === 'unknown') throw new Error(`unknown option ${options.option} (usage: ${COVERAGE_USAGE})`);
  if (options.kind === 'invalid') throw new Error(`${options.problem} (usage: ${COVERAGE_USAGE})`);
  const root = realpathSync(given);
  const parsed = parsePolicy(JSON.parse(readFileSync(join(root, POLICY_FILE), 'utf8')));
  if (parsed.kind === 'invalid') {
    console.log(`coverage: ${POLICY_FILE}: ${parsed.problem}`);
    return EXIT_USAGE;
  }
  const { policy } = parsed;
  // Untracked files count too, so a new file fails here before it is committed.
  const listed = await createGit(root).text(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...SOURCE_DIRS]);
  const listing = listed.split('\0').filter((path) => path !== '' && existsSync(join(root, path)));
  const base = coverageTempBase(process.env, homedir());
  mkdirSync(base, { recursive: true });
  reportLeft(removeRunDirs(staleRunDirs(readdirSync(base), isAlive).map((name) => join(base, name)), removeFolder));
  const out = mkdtempSync(join(base, runDirPrefix(process.pid)));
  const temp = join(out, 'tmp');
  mkdirSync(temp);
  try {
    const lcovPath = join(out, 'lcov.info');
    const tapPath = join(out, 'tap.txt');
    const idleMs = policy.suiteIdleSeconds * 1000;
    const end = await runSuite({ program: process.execPath, args: suiteArgs(policy, lcovPath, tapPath, suiteWorkers(availableParallelism(), options.host, cpuWorkersOf(process.env))), cwd: root, env: suiteEnv(process.env, temp), idleMs });
    if (end.kind === 'idle') {
      console.log(`coverage: ${hangFinding(end.silentMs, process.versions.node)}`);
      return EXIT_FINDINGS;
    }
    const run = coverageRun(
      { lcov: readTextIfPresent(lcovPath), tap: readTextIfPresent(tapPath), status: end.status },
      listing,
      // The suite ran in root, so its lcov paths resolve from there, not from this run's cwd.
      (path) => relative(root, resolve(root, path)).split(sep).join('/'),
    );
    const findings = coverageFindings(run, policy);
    if (findings.length === 0) {
      const gaps = coverageGaps(run, policy, options.gaps);
      if (gaps.length > 0) {
        console.log(`coverage: the ${gaps.length} file(s) leaving the most lines and branches uncovered:`);
        gaps.forEach((gap) => console.log(`  ${gap}`));
      }
      console.log(`coverage: ${coverageTotals(run, policy)}`);
      return EXIT_CLEAN;
    }
    console.log(`coverage: ${findings.length} finding(s); every change ships tests (see CONTRIBUTING.md):`);
    findings.forEach((finding) => console.log(`  ${finding}`));
    return EXIT_FINDINGS;
  } finally {
    reportLeft(removeRunDirs([out], removeFolder));
  }
}

function removeFolder(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

function reportLeft(lines: readonly string[]): void {
  lines.forEach((line) => console.log(`coverage: ${line}`));
}

/** Whether a process is alive; one this user may not signal (EPERM) is alive too. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

process.exitCode = await runMain('coverage', () => main(process.argv.slice(2)), (line) => console.error(line));
