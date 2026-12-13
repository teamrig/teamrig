import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isRecord } from '../lib/guards.ts';
import { CHILD_COVERAGE_PRELOAD, SOURCE_DIRS, parseLcov, parseTapSummary, type CoveragePolicy, type CoverageRun, type TestSummary } from './coverage.ts';
import type { Finished } from './slowest-reporter.ts';

/**
 * Conservative cap on total test-file argument characters passed to one `node --test` invocation, staying well below
 * Windows' 32,767-character `CreateProcessW` limit even on 1-worker hosts.
 */
export const MAX_BATCH_CHARS = 16_000;

/**
 * The reporter each shard writes its finished test timings to as JSON, named by its own URL so `--root <repo>` runs
 * resolve it from this repo rather than the gated checkout.
 */
export const TIMING_REPORTER = new URL('./timing-reporter.ts', import.meta.url).href;

/** The collector entry script run once after all shards exit so Node merges every shard's raw V8 coverage files with byte-offset accuracy. */
export const COVERAGE_COLLECTOR = fileURLToPath(new URL('./coverage-collect-run.ts', import.meta.url));

/** Top-level `node:test` hook names whose effects leak into sibling files under `--test-isolation=none`. */
const TOP_LEVEL_HOOKS = new Set(['before', 'after', 'beforeEach', 'afterEach']);
const HOOK_CANDIDATE = /\b(?:before|after|beforeEach|afterEach)\s*\(/;

/**
 * Whether `source` calls a `node:test` lifecycle hook (`before`, `after`, `beforeEach`, `afterEach`) at module top
 * level (outside any `describe`). Under shared-process isolation, top-level hooks wrap or defer past later files in
 * the same shard, so those files are automatically isolated.
 */
export function hasTopLevelHooks(source: string): boolean {
  if (!HOOK_CANDIDATE.test(source)) return false;
  const file = ts.createSourceFile('check.ts', source, ts.ScriptTarget.Latest, false);
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const callee = statement.expression.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
    if (name !== undefined && TOP_LEVEL_HOOKS.has(name)) return true;
  }
  return false;
}

/**
 * Runs `workers` concurrent tasks sharing `controller`; if any rejects, aborts `controller` at once and waits for every
 * sibling worker to settle before rethrowing the first error (so callers' `finally` cleanup never races live children).
 */
export async function runBatchPool(
  workers: number,
  run: (signal: AbortSignal) => Promise<void>,
  controller: AbortController = new AbortController(),
): Promise<void> {
  const results = await Promise.allSettled(
    Array.from({ length: workers }, async () => {
      try {
        await run(controller.signal);
      } catch (error) {
        controller.abort();
        throw error;
      }
    }),
  );
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (rejected !== undefined) throw rejected.reason;
}

/** One scheduled `node --test` batch: either shared-process isolation (`isolated: false`) or process-per-file (`isolated: true`). */
export interface ShardBatch {
  readonly files: readonly string[];
  readonly isolated: boolean;
}

/** Outputs captured from one finished test batch. */
export interface BatchOutput {
  readonly tap: string | undefined;
  readonly status: number | null;
}

/** Output from the single post-shard V8 coverage merge pass. */
export interface CollectorOutput {
  readonly lcov: string | undefined;
  readonly status: number | null;
}

/**
 * The Node flag that runs test files in one shared process: `--experimental-test-isolation=none` on Node 22.x,
 * unflagged as `--test-isolation=none` from Node 24 onward.
 */
export function isolationFlag(nodeVersion: string): string {
  const [major = 0] = nodeVersion.split('.').map(Number);
  return major >= 24 ? '--test-isolation=none' : '--experimental-test-isolation=none';
}

/** Every `.test.ts` file under {@link SOURCE_DIRS} from a `/`-separated listing, sorted for deterministic scheduling. */
export function testFilesOf(listing: readonly string[]): string[] {
  return listing
    .filter((path) => path.endsWith('.test.ts') && SOURCE_DIRS.some((dir) => path.startsWith(`${dir}/`)))
    .sort();
}

/**
 * Generic, repo-agnostic weight estimate for LPT scheduling from a test file's source text: larger files and those
 * importing child processes, the TypeScript compiler, or temp-repo/temp-dir helpers take far longer than pure unit tests.
 */
export function fileWeight(text: string): number {
  let multiplier = 1;
  if (/['"]node:child_process['"]/.test(text)) multiplier *= 10;
  if (/['"]typescript['"]/.test(text)) multiplier *= 14;
  if (/temp-repo\.ts|mkdtemp/.test(text)) multiplier *= 5;
  return Math.max(100, text.length) * multiplier;
}

function weightOf(file: string, weights: ReadonlyMap<string, number>): number {
  return weights.get(file) ?? 100;
}

/**
 * Splits `files` into work-stealing batches for `workers` concurrent runners:
 * 1. Each file in `isolated` runs alone with standard process isolation (`isolated: true`), scheduled first.
 * 2. When many files remain, the heaviest `workers * 3` files run first as single-file shared-isolation batches so no
 *    slow file straggles behind a pool batch.
 * 3. Remaining files stay in path-sorted order (preserving ESM module-cache locality for shared harnesses) and are cut
 *    into weight-balanced contiguous pool chunks capped at `maxBatchChars`, ordered heaviest first.
 */
export function planBatches(
  files: readonly string[],
  weights: ReadonlyMap<string, number>,
  isolated: ReadonlySet<string>,
  workers: number,
  maxBatchChars: number = MAX_BATCH_CHARS,
): ShardBatch[] {
  const safeWorkers = Math.max(1, workers);
  const isolatedFiles = files.filter((file) => isolated.has(file)).sort((a, b) => weightOf(b, weights) - weightOf(a, weights));
  const isolatedBatches: ShardBatch[] = isolatedFiles.map((file) => ({ files: [file], isolated: true }));
  const shared = files.filter((file) => !isolated.has(file));
  if (shared.length === 0) {
    return isolatedBatches;
  }
  if (shared.length <= 1) {
    return [...isolatedBatches, { files: shared, isolated: false }];
  }

  const byWeight = [...shared].sort((a, b) => weightOf(b, weights) - weightOf(a, weights) || a.localeCompare(b));
  const singleCount = shared.length > safeWorkers * 4 ? Math.min(shared.length, safeWorkers * 3) : 0;
  const heavyFiles = byWeight.slice(0, singleCount);
  const heavySet = new Set(heavyFiles);
  const rest = shared.filter((file) => !heavySet.has(file)).sort((a, b) => a.localeCompare(b));

  const poolCount = Math.min(rest.length, Math.max(safeWorkers, safeWorkers * 4));
  const totalRestWeight = rest.reduce((sum, file) => sum + weightOf(file, weights), 0);
  const targetWeight = totalRestWeight / poolCount;

  const chunks: Array<{ files: string[]; weight: number; chars: number }> = [];
  let current: { files: string[]; weight: number; chars: number } = { files: [], weight: 0, chars: 0 };
  for (const file of rest) {
    const fileChars = file.length + 1;
    const exceedsChars = current.files.length > 0 && current.chars + fileChars > maxBatchChars;
    const reachesTarget = current.files.length > 0 && current.weight >= targetWeight && chunks.length < poolCount - 1;
    if (exceedsChars || reachesTarget) {
      chunks.push(current);
      current = { files: [], weight: 0, chars: 0 };
    }
    current.files.push(file);
    current.weight += weightOf(file, weights);
    current.chars += fileChars;
  }
  if (current.files.length > 0) {
    chunks.push(current);
  }
  const sharedBatches: Array<{ files: readonly string[]; weight: number }> = [
    ...heavyFiles.map((file) => ({ files: [file], weight: weightOf(file, weights) })),
    ...chunks.map((chunk) => ({ files: chunk.files, weight: chunk.weight })),
  ];
  sharedBatches.sort((a, b) => b.weight - a.weight);

  return [...isolatedBatches, ...sharedBatches.map((batch) => ({ files: batch.files, isolated: false }))];
}

/** The `node --test` arguments for one test batch (coverage is written to `NODE_V8_COVERAGE` and merged once at the end). */
export function shardArgs(tapPath: string, timingsPath: string, batch: ShardBatch, nodeVersion: string): string[] {
  return [
    '--test',
    ...(batch.isolated ? ['--test-concurrency=1'] : [isolationFlag(nodeVersion)]),
    `--import=${CHILD_COVERAGE_PRELOAD}`,
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=tap',
    `--test-reporter-destination=${tapPath}`,
    `--test-reporter=${TIMING_REPORTER}`,
    `--test-reporter-destination=${timingsPath}`,
    ...batch.files,
  ];
}

/** The `node --test` arguments for the single post-shard pass that merges every shard's raw V8 coverage into lcov. */
export function collectArgs(policy: CoveragePolicy, lcovPath: string, nodeVersion: string): string[] {
  return [
    '--test',
    isolationFlag(nodeVersion),
    '--experimental-test-coverage',
    ...SOURCE_DIRS.map((dir) => `--test-coverage-include=${dir}/**`),
    '--test-coverage-exclude=**/*.test.ts',
    ...policy.testSupport.map((entry) => `--test-coverage-exclude=${entry.endsWith('/') ? `${entry}**` : entry}`),
    '--test-reporter=lcov',
    `--test-reporter-destination=${lcovPath}`,
    COVERAGE_COLLECTOR,
  ];
}

/** Combines parsed TAP summaries from all shards; returns `undefined` if any shard wrote no TAP summary. */
export function mergeTapSummaries(taps: readonly (string | undefined)[]): TestSummary | undefined {
  if (taps.length === 0) {
    return { tests: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, notOk: [], exits: [] };
  }
  let tests = 0;
  let fail = 0;
  let cancelled = 0;
  let skipped = 0;
  let todo = 0;
  const notOk = new Set<string>();
  const exits = [];
  for (const tap of taps) {
    if (tap === undefined) {
      return undefined;
    }
    const summary = parseTapSummary(tap);
    if (summary === undefined) {
      return undefined;
    }
    tests += summary.tests;
    fail += summary.fail;
    cancelled += summary.cancelled;
    skipped += summary.skipped;
    todo += summary.todo;
    for (const name of summary.notOk) notOk.add(name);
    exits.push(...summary.exits);
  }
  return { tests, fail, cancelled, skipped, todo, notOk: [...notOk], exits };
}

/** Combines every shard's TAP outcome and the single V8 coverage merge pass into one {@link CoverageRun}. */
export function mergeShardsRun(
  batches: readonly BatchOutput[],
  collector: CollectorOutput,
  listing: readonly string[],
  toRepoPath: (path: string) => string,
): CoverageRun {
  const summary = mergeTapSummaries(batches.map((batch) => batch.tap));
  const failedBatch = batches.find((batch) => batch.status !== 0);
  const status = failedBatch !== undefined ? failedBatch.status : collector.status;
  const report = collector.lcov === undefined ? [] : parseLcov(collector.lcov, toRepoPath);
  return { report, listing, summary, status };
}

/** Parses one batch's JSON timing output from {@link TIMING_REPORTER}, returning empty on missing or invalid JSON. */
export function parseBatchTimings(text: string | undefined): Finished[] {
  if (text === undefined || text.trim() === '') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isFinished);
  } catch {
    return [];
  }
}

function isFinished(value: unknown): value is Finished {
  if (!isRecord(value)) return false;
  return (
    (value['file'] === undefined || typeof value['file'] === 'string') &&
    typeof value['name'] === 'string' &&
    typeof value['nesting'] === 'number' &&
    typeof value['durationMs'] === 'number' &&
    typeof value['suite'] === 'boolean'
  );
}
