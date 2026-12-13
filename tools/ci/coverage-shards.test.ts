import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestEvent } from 'node:test/reporters';
import { CHILD_COVERAGE_PRELOAD, parsePolicy, type CoveragePolicy } from './coverage.ts';
import { collectCoverageFiles } from './coverage-collect.ts';
import {
  COVERAGE_COLLECTOR,
  MAX_BATCH_CHARS,
  TIMING_REPORTER,
  collectArgs,
  fileWeight,
  hasTopLevelHooks,
  isolationFlag,
  mergeShardsRun,
  mergeTapSummaries,
  parseBatchTimings,
  planBatches,
  runBatchPool,
  shardArgs,
  testFilesOf,
} from './coverage-shards.ts';
import timingReporter from './timing-reporter.ts';

function samplePolicy(): CoveragePolicy {
  const parsed = parsePolicy({
    total: { lines: 90, branches: 80, functions: 90 },
    perFile: { lines: 80, branches: 70, functions: 80 },
    testSupport: ['src/testing/', 'tools/lib/fake-git.ts'],
  });
  if (parsed.kind === 'invalid') assert.fail(parsed.problem);
  return parsed.policy;
}

const POLICY = samplePolicy();

describe('isolationFlag', () => {
  it('uses the experimental flag on Node 22 and the unflagged option from Node 24 onward', () => {
    for (const version of ['22.18.0', '22.23.4', '23.9.0']) {
      assert.equal(isolationFlag(version), '--experimental-test-isolation=none', version);
    }
    for (const version of ['24.0.0', '24.18.0', '26.2.0']) {
      assert.equal(isolationFlag(version), '--test-isolation=none', version);
    }
  });
});

describe('testFilesOf', () => {
  it('keeps sorted .test.ts files under src/ and tools/ only', () => {
    assert.deepEqual(
      testFilesOf(['src/z.test.ts', 'src/a.ts', 'tools/b.test.ts', 'src/c.spec.ts', 'docs/d.test.ts', 'src/a.test.ts']),
      ['src/a.test.ts', 'src/z.test.ts', 'tools/b.test.ts'],
    );
  });
});

describe('fileWeight', () => {
  it('weights child-process, TypeScript compiler, and temp-repo tests above plain unit tests', () => {
    const plain = fileWeight('import assert from "node:assert/strict";\n');
    const temp = fileWeight('import { TempRepo } from "../lib/temp-repo.ts";\n');
    const proc = fileWeight('import { spawnSync } from "node:child_process";\n');
    const ast = fileWeight('import ts from "typescript";\n');
    const combined = fileWeight('import { spawnSync } from "node:child_process";\nimport { mkdtempSync } from "node:fs";\n');
    assert.equal(fileWeight(''), 100);
    assert.ok(plain < temp);
    assert.ok(temp < proc);
    assert.ok(proc < ast);
    assert.ok(combined > proc);
  });
});

describe('planBatches', () => {
  it('handles empty, isolated-only, and single-file suites', () => {
    assert.deepEqual(planBatches([], new Map(), new Set(), 4), []);
    assert.deepEqual(planBatches(['src/a.test.ts'], new Map(), new Set(['src/a.test.ts']), 4), [{ files: ['src/a.test.ts'], isolated: true }]);
    assert.deepEqual(planBatches(['src/a.test.ts'], new Map(), new Set(), 4), [{ files: ['src/a.test.ts'], isolated: false }]);
  });

  it('schedules isolated files first, heavy singles next, and locality-preserving pool chunks after', () => {
    const files = Array.from({ length: 20 }, (_, i) => `src/g${Math.floor(i / 5)}/f${String(i).padStart(2, '0')}.test.ts`);
    const weights = new Map<string, number>(files.map((file, i) => [file, (i + 1) * 100]));
    const isolated = new Set([files[0] ?? '', files[1] ?? '']);
    const batches = planBatches(files, weights, isolated, 2);

    const flattened = batches.flatMap((batch) => batch.files);
    assert.deepEqual([...flattened].sort(), [...files].sort());

    assert.deepEqual(batches.slice(0, 2), [
      { files: [files[1] ?? ''], isolated: true },
      { files: [files[0] ?? ''], isolated: true },
    ]);

    const sharedBatches = batches.slice(2);
    assert.ok(sharedBatches.every((batch) => !batch.isolated));
    const singleFiles = sharedBatches.filter((batch) => batch.files.length === 1).map((batch) => batch.files[0]);
    for (const heavyFile of files.slice(14)) {
      assert.ok(singleFiles.includes(heavyFile), `expected heavy file ${heavyFile} to run as its own batch`);
    }
    const pool = sharedBatches.filter((batch) => batch.files.length > 1);
    assert.ok(pool.length >= 1 && pool.length <= 8);
  });

  it('splits pool chunks when cumulative path length would exceed maxBatchChars even on 1 worker', () => {
    const files = Array.from({ length: 10 }, (_, i) => `src/very/long/path/segment/file-${String(i).padStart(2, '0')}.test.ts`);
    const batches = planBatches(files, new Map(), new Set(), 1, 120);
    assert.ok(batches.length > 2, `expected multiple batches under 120-char cap, got ${batches.length}`);
    for (const batch of batches) {
      const chars = batch.files.reduce((sum, file) => sum + file.length + 1, 0);
      assert.ok(chars <= 120, `batch exceeded cap: ${chars} chars`);
    }
    assert.ok(MAX_BATCH_CHARS <= 16_000);
  });
});

describe('shardArgs and collectArgs', () => {
  it('passes shared-isolation flag for pooled batches and process-isolation concurrency for isolated batches', () => {
    const shared = shardArgs('t.tap', 'm.json', { files: ['src/a.test.ts', 'src/b.test.ts'], isolated: false }, '22.18.0');
    assert.deepEqual(shared.slice(0, 3), ['--test', '--experimental-test-isolation=none', `--import=${CHILD_COVERAGE_PRELOAD}`]);
    assert.ok(!shared.includes('--experimental-test-coverage'));
    assert.ok(!shared.includes('--test-concurrency=1'));
    assert.ok(shared.includes(`--test-reporter=${TIMING_REPORTER}`));
    assert.ok(shared.includes('--test-reporter-destination=m.json'));
    assert.deepEqual(shared.slice(-2), ['src/a.test.ts', 'src/b.test.ts']);
    assert.ok(existsSync(fileURLToPath(TIMING_REPORTER)));

    const isolated = shardArgs('t.tap', 'm.json', { files: ['src/delivery/memory.test.ts'], isolated: true }, '24.18.0');
    assert.deepEqual(isolated.slice(0, 3), ['--test', '--test-concurrency=1', `--import=${CHILD_COVERAGE_PRELOAD}`]);
    assert.ok(!isolated.includes('--test-isolation=none'));
    assert.ok(!isolated.includes('--experimental-test-isolation=none'));
  });

  it('builds the collector invocation with policy include/exclude filters and lcov destination', () => {
    const args = collectArgs(POLICY, 'out.lcov', '24.18.0');
    assert.deepEqual(args.slice(0, 3), ['--test', '--test-isolation=none', '--experimental-test-coverage']);
    for (const expected of [
      '--test-coverage-include=src/**',
      '--test-coverage-include=tools/**',
      '--test-coverage-exclude=**/*.test.ts',
      '--test-coverage-exclude=src/testing/**',
      '--test-coverage-exclude=tools/lib/fake-git.ts',
      '--test-reporter=lcov',
      '--test-reporter-destination=out.lcov',
      COVERAGE_COLLECTOR,
    ]) {
      assert.ok(args.includes(expected), expected);
    }
    assert.ok(existsSync(COVERAGE_COLLECTOR));
  });
});

describe('collectCoverageFiles', () => {
  it('moves only V8 coverage JSON files and returns 0 when folders are unset', () => {
    assert.equal(collectCoverageFiles(undefined, '/to'), 0);
    assert.equal(collectCoverageFiles('/from', undefined), 0);
    assert.equal(collectCoverageFiles('', '/to'), 0);
    const root = mkdtempSync(join(tmpdir(), 'teamrig-collect-cov-'));
    try {
      const from = join(root, 'from');
      const to = join(root, 'to');
      mkdirSync(from);
      mkdirSync(to);
      writeFileSync(join(from, 'coverage-1-1700000000000-0.json'), '{"result":[]}');
      writeFileSync(join(from, 'notes.txt'), 'keep');
      assert.equal(collectCoverageFiles(from, to), 1);
      assert.deepEqual(readdirSync(to), ['coverage-1-1700000000000-0.json']);
      assert.deepEqual(readdirSync(from), ['notes.txt']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('mergeTapSummaries and mergeShardsRun', () => {
  it('sums TAP counts, deduplicates notOk names, and returns undefined if any shard lacks a summary', () => {
    assert.deepEqual(mergeTapSummaries([]), { tests: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, notOk: [], exits: [] });
    const tap1 = ['not ok 1 - shared', '# tests 4', '# fail 1', '# skipped 1'].join('\n');
    const tap2 = ['not ok 1 - shared', 'not ok 2 - extra', '# tests 6', '# cancelled 1', '# todo 2'].join('\n');
    assert.deepEqual(mergeTapSummaries([tap1, tap2]), {
      tests: 10,
      fail: 1,
      cancelled: 1,
      skipped: 1,
      todo: 2,
      notOk: ['shared', 'extra'],
      exits: [],
    });
    assert.equal(mergeTapSummaries([tap1, undefined]), undefined);
    assert.equal(mergeTapSummaries([tap1, 'TAP version 13\n']), undefined);
  });

  it('merges shard outcomes with the collector lcov and propagates any batch or collector failure status', () => {
    const lcov = 'SF:/repo/src/a.ts\nLF:4\nLH:4\nBRF:2\nBRH:2\nFNF:1\nFNH:1\nend_of_record\n';
    const ok = mergeShardsRun(
      [{ tap: '# tests 2\n', status: 0 }, { tap: '# tests 3\n', status: 0 }],
      { lcov, status: 0 },
      ['src/a.ts'],
      (path) => path.replace('/repo/', ''),
    );
    assert.equal(ok.status, 0);
    assert.equal(ok.summary?.tests, 5);
    assert.equal(ok.report.length, 1);

    const collectorFailed = mergeShardsRun([{ tap: '# tests 2\n', status: 0 }], { lcov: '', status: 1 }, ['src/a.ts'], (path) => path);
    assert.equal(collectorFailed.status, 1);
    assert.deepEqual(collectorFailed.report, []);

    const batchFailed = mergeShardsRun([{ tap: '# tests 2\n# fail 1\n', status: 1 }], { lcov: undefined, status: 0 }, ['src/a.ts'], (path) => path);
    assert.equal(batchFailed.status, 1);
    assert.deepEqual(batchFailed.report, []);
  });
});

describe('timingReporter and parseBatchTimings', () => {
  it('serializes finished test events and filters invalid JSON entries on read', async () => {
    async function* events(): AsyncGenerator<TestEvent, void> {
      yield { type: 'test:start', data: { name: 'a', nesting: 0, file: 'src/a.test.ts' } };
      yield { type: 'test:pass', data: { name: 'a', nesting: 0, file: 'src/a.test.ts', testNumber: 1, details: { duration_ms: 12.5 } } };
      yield { type: 'test:fail', data: { name: 'b', nesting: 0, file: 'src/b.test.ts', testNumber: 2, details: { duration_ms: 4, type: 'suite', error: Object.assign(new Error('x'), { cause: new Error('why') }) } } };
    }
    const chunks: string[] = [];
    for await (const chunk of timingReporter(events())) chunks.push(chunk);
    const parsed = parseBatchTimings(chunks.join(''));
    assert.deepEqual(parsed, [
      { file: 'src/a.test.ts', name: 'a', nesting: 0, durationMs: 12.5, suite: false },
      { file: 'src/b.test.ts', name: 'b', nesting: 0, durationMs: 4, suite: true },
    ]);
    assert.deepEqual(parseBatchTimings(undefined), []);
    assert.deepEqual(parseBatchTimings(''), []);
    assert.deepEqual(parseBatchTimings('not json'), []);
    assert.deepEqual(parseBatchTimings('{}'), []);
    assert.deepEqual(parseBatchTimings('[{"name":123}, null, {"name":"ok","nesting":0,"durationMs":1,"suite":false}]'), [
      { name: 'ok', nesting: 0, durationMs: 1, suite: false },
    ]);
  });
});

describe('hasTopLevelHooks', () => {
  it('flags module-level before/after/beforeEach/afterEach calls (bare or property access) for auto-isolation', () => {
    assert.equal(hasTopLevelHooks("import { beforeEach } from 'node:test';\nbeforeEach(() => {});\n"), true);
    assert.equal(hasTopLevelHooks("import { after } from 'node:test';\nafter(() => {});\n"), true);
    assert.equal(hasTopLevelHooks("import test from 'node:test';\ntest.afterEach(() => {});\n"), true);
  });

  it('ignores hooks scoped inside describe, comments, strings, or unrelated calls', () => {
    assert.equal(hasTopLevelHooks("describe('s', () => { beforeEach(() => {}); after(() => {}); });\n"), false);
    assert.equal(hasTopLevelHooks("// beforeEach(() => {});\nconst s = 'after(() => {})';\n"), false);
    assert.equal(hasTopLevelHooks("it('plain', () => {});\n"), false);
    assert.equal(hasTopLevelHooks("const x = 1;\nfoo();\n"), false);
  });
});

describe('runBatchPool', () => {
  it('aborts the shared controller when a worker rejects and waits for sibling workers before rethrowing', async () => {
    const controller = new AbortController();
    let siblingSettled = false;
    let siblingSawAbort = false;
    let workerId = 0;
    await assert.rejects(
      runBatchPool(
        2,
        async (signal) => {
          const id = workerId++;
          if (id === 0) {
            throw new Error('spawn failed');
          }
          await new Promise<void>((resolve) => {
            const done = (): void => {
              siblingSawAbort = signal.aborted;
              setTimeout(() => {
                siblingSettled = true;
                resolve();
              }, 15);
            };
            if (signal.aborted) done();
            else signal.addEventListener('abort', done, { once: true });
          });
        },
        controller,
      ),
      /spawn failed/,
    );
    assert.equal(controller.signal.aborted, true);
    assert.equal(siblingSawAbort, true);
    assert.equal(siblingSettled, true);
  });

  it('resolves cleanly when all workers succeed', async () => {
    let count = 0;
    await runBatchPool(3, async () => {
      count += 1;
    });
    assert.equal(count, 3);
  });
});
