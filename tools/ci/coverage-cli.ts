import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { EXIT_CLEAN, EXIT_FINDINGS, EXIT_USAGE } from '../lib/exit.ts';
import { readTextIfPresent } from '../lib/files.ts';
import { createGit } from '../lib/git.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { SHARD_COVERAGE_ENV } from './child-coverage.ts';
import {
  COVERAGE_USAGE,
  coverageFindings,
  coverageOptions,
  coverageTempBase,
  coverageTotals,
  parsePolicy,
  POLICY_FILE,
  removeRunDirs,
  runDirPrefix,
  SOURCE_DIRS,
  staleRunDirs,
  suiteEnv,
  suiteWorkers,
} from './coverage.ts';
import { COLLECT_FROM_ENV } from './coverage-collect.ts';
import {
  collectArgs,
  fileWeight,
  hasTopLevelHooks,
  mergeShardsRun,
  parseBatchTimings,
  planBatches,
  runBatchPool,
  shardArgs,
  testFilesOf,
  type BatchOutput,
  type CollectorOutput,
} from './coverage-shards.ts';
import { slowestReport, type Finished } from './slowest-reporter.ts';
import { hangFinding, runSuite, type SuiteEnd } from './suite-run.ts';

/**
 * Runs the whole test suite of this repo (or `--root <repo>`) once with coverage, then fails on a failing, skipped or
 * todo test, a source file no test loads, or a file or total below the floors in tools/ci/coverage.json.
 * Test files are planned into LPT/locality-balanced shared-isolation shards (`--experimental-test-isolation=none` on
 * Node 22, `--test-isolation=none` on Node 24+) plus process-isolated batches for any test listed under
 * `isolatedTests` in coverage.json, writing raw V8 coverage into one shared folder that Node's own coverage engine
 * merges once at the end for exact byte-offset line, branch, and function accuracy.
 * `--alone` (CI, where the runner's VM runs this job only) runs one worker per core, not half (suiteWorkers).
 * A batch that prints nothing for the policy's suiteIdleSeconds stops every running batch with its tree and fails as
 * hung. The run keeps its temporary files, Node's coverage folders among them, in one folder under teamrig's home
 * (`<home>/tmp/coverage`) that it removes at the end; a later run removes the folders of runs that were killed before
 * they could (#1585). A folder a leftover process still holds is reported and kept, never a failed gate (T4233).
 */
async function main(args: readonly string[]): Promise<number> {
  const { root: given, rest } = takeRoot(args);
  const options = coverageOptions(rest);
  if (options.kind === 'unknown') throw new Error(`unknown option ${options.option} (usage: ${COVERAGE_USAGE})`);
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
  const testFiles = testFilesOf(listing);
  const weights = new Map<string, number>();
  const isolated = new Set<string>(policy.isolatedTests.keys());
  for (const file of testFiles) {
    const source = readFileSync(join(root, file), 'utf8');
    weights.set(file, fileWeight(source));
    if (hasTopLevelHooks(source)) isolated.add(file);
  }
  const workers = suiteWorkers(availableParallelism(), options.host);
  const batches = planBatches(testFiles, weights, isolated, workers);

  const base = coverageTempBase(process.env, homedir());
  mkdirSync(base, { recursive: true });
  reportLeft(removeRunDirs(staleRunDirs(readdirSync(base), isAlive).map((name) => join(base, name)), removeFolder));
  const out = mkdtempSync(join(base, runDirPrefix(process.pid)));
  const temp = join(out, 'tmp');
  const covDir = join(out, 'v8-cov');
  mkdirSync(temp);
  mkdirSync(covDir);
  try {
    const idleMs = policy.suiteIdleSeconds * 1000;
    const abort = new AbortController();
    let hung: Extract<SuiteEnd, { readonly kind: 'idle' }> | undefined;
    const outputs: BatchOutput[] = new Array(batches.length);
    const allFinished: Finished[] = [];
    let nextBatch = 0;

    const runWorker = async (): Promise<void> => {
      while (!abort.signal.aborted) {
        const index = nextBatch;
        if (index >= batches.length) return;
        nextBatch += 1;
        const batch = batches[index];
        if (batch === undefined) return;
        const batchTemp = join(temp, String(index));
        mkdirSync(batchTemp);
        const tapPath = join(out, `tap-${index}.txt`);
        const timingsPath = join(out, `timings-${index}.json`);
        const baseEnv = { ...suiteEnv(process.env, batchTemp), NODE_V8_COVERAGE: covDir };
        const env = batch.isolated ? baseEnv : { ...baseEnv, [SHARD_COVERAGE_ENV]: '1' };
        const end = await runSuite(
          {
            program: process.execPath,
            args: shardArgs(tapPath, timingsPath, batch, process.versions.node),
            cwd: root,
            env,
            idleMs,
          },
          process.platform,
          undefined,
          undefined,
          undefined,
          abort.signal,
        );
        if (end.kind === 'idle') {
          hung ??= end;
          abort.abort();
          return;
        }
        outputs[index] = { tap: readTextIfPresent(tapPath), status: end.status };
        allFinished.push(...parseBatchTimings(readTextIfPresent(timingsPath)));
      }
    };

    const concurrency = Math.min(workers, batches.length);
    await runBatchPool(concurrency, () => runWorker(), abort);

    if (hung !== undefined) {
      console.log(`coverage: ${hangFinding(hung.silentMs, process.versions.node)}`);
      return EXIT_FINDINGS;
    }

    let collector: CollectorOutput = { lcov: undefined, status: 0 };
    if (batches.length > 0) {
      const lcovPath = join(out, 'lcov.info');
      const collectTemp = join(temp, 'collect');
      mkdirSync(collectTemp);
      const collectEnd = await runSuite({
        program: process.execPath,
        args: collectArgs(policy, lcovPath, process.versions.node),
        cwd: root,
        env: { ...suiteEnv(process.env, collectTemp), [COLLECT_FROM_ENV]: covDir },
        idleMs,
      });
      if (collectEnd.kind === 'idle') {
        console.log(`coverage: ${hangFinding(collectEnd.silentMs, process.versions.node)}`);
        return EXIT_FINDINGS;
      }
      collector = { lcov: readTextIfPresent(lcovPath), status: collectEnd.status };
    }

    if (allFinished.length > 0) {
      process.stdout.write(slowestReport(allFinished, root));
    }
    const run = mergeShardsRun(
      outputs,
      collector,
      listing,
      // The suite ran in root, so its lcov paths resolve from there, not from this run's cwd.
      (path) => relative(root, resolve(root, path)).split(sep).join('/'),
    );
    const findings = coverageFindings(run, policy);
    if (findings.length === 0) {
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
