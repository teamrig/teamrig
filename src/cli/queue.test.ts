import { describe, it } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CPU_READ_GAP_MS } from '../delivery/cpu.ts';
import { FIRST_IN_LINE_POLL_MS } from '../delivery/host-lock.ts';
import { parseQueuedStep, type QueuedStepRecord, type RefusalOutcome, type RefusalRecord } from '../delivery/ledger.ts';
import { lineFrontPath, LineFrontStore } from '../delivery/line-front-store.ts';
import { isLineSample } from '../delivery/line-sample.ts';
import { LINE_SAMPLE_EVERY_MS } from './commands/queue-dispatch.ts';
import { LIGHT_TEXT } from './commands/queue.ts';
import { isRecord } from '../core/guards.ts';
import { pathKey } from '../core/paths.ts';
import { recordPass } from '../delivery/push-pass.ts';
import { park, PARKED_AFTER_FORMAT, PARKED_FORMAT, parkedDirOf, parseParked, PARKED_SUFFIX, type ParkedStep } from '../delivery/parked.ts';
import { keepRunEnd, readRunEnd, RUN_END_FORMAT, runEndPathOf } from '../delivery/run-ends.ts';
import { CLAIM_FORMAT, claimPathOf, claimsDirOf, writeClaim } from '../delivery/claims.ts';
import { formatRunRecord, parseRunRecord, RUN_RECORD_FORMAT, runRecordPathOf } from '../delivery/detached-runs.ts';
import { KIT_VERSION } from '../core/version.ts';
import { APP, CliHarness, CONFIG_PATH, EVENTS_PATH, KIT, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { BUSY_HOLDERS, BUSY_HOLDERS_TEXT, FakeHostMemory } from '../testing/fake-host-memory.ts';
import { cleanTree, FakeTrees, GIT_DIR } from '../testing/fake-trees.ts';
import type { RunTree } from '../delivery/run-tree.ts';
import { CLAUDE, FakeStarterWatch, SHELL } from '../testing/fake-starter-watch.ts';
import { FakeMergeGit, MAIN_CHECKOUT } from '../testing/fake-merge-git.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { SHIP_TOOL_READS, SHIP_TOOL_REREAD_MS } from './ship-role-check.ts';
import { FakeSteps } from '../testing/fake-steps.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { bothRun, heldBy, OTHER, otherRuns, waiterAhead } from '../testing/held-lock.ts';
import { hostNaming, hostTelling, NO_SESSION_HOST } from '../testing/host.ts';
import { lineRequests } from '../testing/line-tickets.ts';
import { ROOMY_FREE_MB } from '../testing/quiet-delivery.ts';
import { WakeAsks } from '../wake/asks.ts';
import { EXIT } from './runtime.ts';

const LEDGER = join(TEAM_HOME, 'state', 'deploys', 'ledger.jsonl');
const LOCK = join(KIT, 'host.lock');
const SHARED = `${LOCK}.shared`;
const MINUTE = 60_000;
const PIPELINE_FREEZES = join(KIT, 'pipeline-freezes.json');
/** The refusal under {@link pipelineFreezes}' freeze. */
const FROZEN = 'the pipeline is frozen until 2030-01-08 12:00 UTC by po (PC down; F1); no new step starts until then. The lead or the delivery owner ends it early with: teamrig pipeline unfreeze F1';

/** The pipeline freezes file holding F1 by po from `from` until 12:00 UTC, on `kinds` (every kind when absent). */
function pipelineFreezes(freeze: { readonly from: string; readonly kinds?: readonly string[] }): string {
  return JSON.stringify([{ id: 'F1', session: 'po', to: '2030-01-08T12:00:00.000Z', reason: 'PC down', at: '2030-01-08T08:00:00.000Z', ...freeze }]);
}

/** The team config naming admission `serial`, where a heavy step takes the lock file. */
const SERIAL = { ...TEAM, delivery: { queue: { admission: 'serial' } } };

/** The team config naming admission `pipeline`, the default, where a heavy step shares the host. */
const PIPELINE = { ...TEAM, delivery: { queue: { admission: 'pipeline' } } };

/** The line of a heavy step admitted at `stamp` as the only heavy share, its 2048 MB held, with roomy free memory. */
function heavyShared(stamp: string): string {
  return `${stamp} sharing the host as a heavy step: 2048 MB held for it (${ROOMY_FREE_MB} MB free, 0 other heavy steps)`;
}

function ledgerOf(kit: CliHarness, path: string = LEDGER): unknown[] {
  return (kit.files.get(path) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));
}

function harness(config: Readonly<Record<string, unknown>> = TEAM): { kit: CliHarness; steps: FakeSteps } {
  const kit = new CliHarness(config);
  return { kit, steps: new FakeSteps(kit.clock) };
}

const BUILD = ['queue', '--session', 'alpha', '--what', 'build api', '--', 'npm', 'run', 'build'];

/** A queued step's label and the kind of work its command does. */
type Step = Pick<RefusalRecord, 'what' | 'kind'>;

const BUILD_STEP: Step = { what: 'build api', kind: 'build' };
const SPECS_STEP: Step = { what: 'specs', kind: 'test' };

/** The refusal record of alpha's `step`, which began to wait at 10:00 with `freeMb` free and ended without running, the free memory unchanged. */
function refused(step: Step, freeMb: number, end: Pick<RefusalRecord, 'endedAt' | 'outcome' | 'reason' | 'waits' | 'lastWait'>): RefusalRecord {
  return { type: 'refusal', id: 'id-2', session: 'alpha', ...step, kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', ...end, queueFreeMb: freeMb, endFreeMb: freeMb };
}

/** The refusal record of alpha's `build api`, which waited on po's lock (`heldBy`) until `endedAt` and did not run. */
function buildRefused(endedAt: string, lockMs: number, outcome: RefusalOutcome, reason: string): RefusalRecord {
  const lastWait = { cause: 'lock', text: 'waiting for the host lock: po (heavy: build) since 2030-01-08 09:50 UTC' } as const;
  return refused(BUILD_STEP, ROOMY_FREE_MB, { endedAt, outcome, reason, waits: { lock: lockMs }, lastWait });
}

/** The refusal record of alpha's `step`, refused at 10:01 after a minute's wait on host memory stuck at `freeMb`: `waiting` starts its wait line. */
function memoryRefused(step: Step, freeMb: number, waiting: string, short: string): RefusalRecord {
  const lastWait = { cause: 'memory', text: `${waiting}: ${short}` } as const;
  return refused(step, freeMb, { endedAt: '2030-01-08T10:01:00.000Z', outcome: 'timedOut', reason: `host memory still short: ${short}`, waits: { memory: MINUTE }, lastWait });
}

const SPECS = ['queue', '--session', 'alpha', '--what', 'specs', '--small', '--', 'npm', 'test'];

/** A small step sharing the host: po's spec run, taken at 09:50 by `OTHER`, 2048 MB held for it, lasting to `expiresAt`. */
function sharedBy(expiresAt: string = '2030-01-08T12:20:00.000Z'): string {
  return JSON.stringify({ token: 'other', pid: OTHER, session: 'po', purpose: 'heavy: specs', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt, reserveMb: 2048 });
}

/** A small step of alpha's own sharing the host: `purpose`, taken at 09:50 by `OTHER` under `token`, 2048 MB held for it. */
function ownShare(token: string, purpose: string): string {
  return JSON.stringify({ token, pid: OTHER, session: 'alpha', purpose, kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt: '2030-01-08T12:20:00.000Z', reserveMb: 2048 });
}

/** A heavy step of alpha's own sharing the host under pipeline admission: as {@link ownShare}, marked heavy. */
function ownHeavyShare(token: string, purpose: string): string {
  return JSON.stringify({ token, pid: OTHER, session: 'alpha', purpose, kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt: '2030-01-08T12:20:00.000Z', reserveMb: 2048, heavy: true });
}

/** What else an earlier run recorded: its kind of work, and the host's free memory when it started and at its lowest. */
type RanAlso = Partial<Pick<QueuedStepRecord, 'kind' | 'startFreeMb' | 'lowFreeMb'>>;

/** An ended run of `what` by `session` the day before, whose process tree held `peakTreeMb` at most, with `also`. */
function ranBefore(session: string, what: string, peakTreeMb: number, also: RanAlso = {}): string {
  return JSON.stringify({ type: 'heavy', id: `${session}-${peakTreeMb}`, session, what, ...also, cwd: APP, startedAt: '2030-01-07T10:00:00.000Z', endedAt: '2030-01-07T10:05:00.000Z', exitCode: 0, peakTreeMb, ownPeak: true });
}

describe('teamrig queue', () => {
  it('shares the host as a heavy step under the default admission, pipeline, its share marked heavy and the lock file free, recorded as not shared (T2250)', async () => {
    const { kit, steps } = harness();
    let whileRunning: unknown[] = [];
    steps.ends(0, 5 * MINUTE).whileRunning(async () => {
      whileRunning = [kit.files.get(LOCK), JSON.parse(kit.files.get(`${SHARED}/id-1.json`) ?? '{}')];
    });
    const result = await kit.run(BUILD, { steps });
    assert.deepEqual(result, { code: 0, stdout: [heavyShared('2030-01-08 10:00:04 UTC'), '2030-01-08 10:00:04 UTC running: build api (killed after 45m)', 'DONE exit 0'], stderr: [] });
    const request = { kind: 'build', class: 'Improvements', classPct: 15, needMb: 2048, heavy: true, exclusive: false, maxRunMinutes: 45 };
    const share = { id: 'id-1', pid: 4242, session: 'alpha', purpose: 'heavy: build api', kit: KIT_VERSION, acquiredAt: '2030-01-08T10:00:04.000Z', expiresAt: '2030-01-08T12:30:04.000Z', reserveMb: 2048, heavy: true, request };
    assert.deepEqual(whileRunning, [undefined, share]);
    assert.equal(kit.files.get(`${SHARED}/id-1.json`), undefined, 'the share is released');
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:05:04.000Z', exitCode: 0 }], 'a heavy share is not recorded as shared: that marks a small step');
  });

  it('reads the heavy cap again at each look, so a step waiting on it is let in once the team raises maxHeavyParallel (T2942)', async () => {
    const capped = (maxHeavyParallel: number): Readonly<Record<string, unknown>> => ({ ...TEAM, delivery: { queue: { maxHeavyParallel } } });
    const { kit, steps } = harness(capped(1));
    const share = { id: 'other', pid: OTHER, session: 'po', purpose: 'heavy: specs', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt: '2030-01-08T12:20:00.000Z', reserveMb: 2048, heavy: true };
    await kit.files.write(`${SHARED}/other.json`, JSON.stringify(share));
    let raised = false;
    const sleep = async (ms: number): Promise<void> => {
      if (!raised) {
        raised = true;
        await kit.files.write(CONFIG_PATH, JSON.stringify(capped(2)));
      }
      await kit.clock.sleep(ms);
    };
    const result = await kit.run(BUILD, { steps, sleep, sessionProcesses: otherRuns() });
    assert.deepEqual(result, {
      code: 0,
      stdout: [
        '2030-01-08 10:00:00 UTC waiting for the host lock: 1 heavy step running, the cap 1: po (heavy: specs) since 2030-01-08 09:50 UTC',
        '2030-01-08 10:00:08 UTC sharing the host as a heavy step: 2048 MB held for it (16000 MB free, 1 other heavy step)',
        '2030-01-08 10:00:08 UTC running: build api (killed after 45m)',
        'DONE exit 0',
      ],
      stderr: [],
    });
    assert.equal(steps.ran.length, 1);
  });

  it('runs the command under the host lock with delivery.queue.admission serial, records its start and end, and prints DONE', async () => {
    const { kit, steps } = harness(SERIAL);
    let lockWhileRunning: unknown;
    steps.ends(0, 5 * MINUTE).whileRunning(async () => {
      lockWhileRunning = JSON.parse(kit.files.get(LOCK) ?? '{}');
    });
    const result = await kit.run(BUILD, { steps });
    assert.deepEqual(result, { code: 0, stdout: ['2030-01-08 10:00:04 UTC running: build api (killed after 45m)', 'DONE exit 0'], stderr: [] });
    assert.deepEqual(lockWhileRunning, {
      id: 'id-1',
      pid: 4242,
      session: 'alpha',
      purpose: 'heavy: build api',
      kit: KIT_VERSION,
      acquiredAt: '2030-01-08T10:00:04.000Z',
      expiresAt: '2030-01-08T12:30:04.000Z',
    });
    assert.equal(kit.files.get(LOCK), undefined, 'the lock is released');
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:05:04.000Z', exitCode: 0 }]);
  });

  it('runs the command line in the shell, in the current folder with the environment as it is, limited to 45 minutes', async () => {
    const { kit, steps } = harness();
    await kit.run(['queue', '--session', 'alpha', '--what', 'tests', '--', 'node', '--test', 'src/**/*.test.ts'], { steps, env: { PROBE: 'yes' } });
    const [request] = steps.ran;
    assert.equal(request?.command, "node --test 'src/**/*.test.ts'");
    assert.equal(request?.cwd, APP);
    assert.equal(request?.env['PROBE'], 'yes');
    assert.equal(request?.timeoutMs, 45 * MINUTE);
  });

  it('lets the run read the time its step spent with its share set aside, which its time limit does not count (T4218)', async () => {
    const { kit, steps } = harness();
    let away: number | undefined;
    steps.ends(0, 5 * MINUTE).whileRunning(async (request) => {
      const [name] = await kit.files.list(SHARED);
      const path = `${SHARED}/${name}`;
      const held: unknown = JSON.parse(kit.files.get(path) ?? '{}');
      assert.ok(isRecord(held), 'the build shares the host');
      await kit.files.write(path, JSON.stringify({ ...held, awayMs: 7 * MINUTE }));
      away = await request.awayMs?.();
    });
    await kit.run(BUILD, { steps });
    assert.equal(away, 7 * MINUTE);
  });

  it('starts the command without the credential variables delivery.passEnv does not name', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { passEnv: ['NPM_TOKEN'] } });
    const env = { PROBE: 'yes', GH_TOKEN: 'not-a-real-credential', NPM_TOKEN: 'not-a-real-credential' };
    await kit.run(['queue', '--session', 'alpha', '--what', 'install', '--', 'npm', 'ci'], { steps, env });
    const [request] = steps.ran;
    assert.deepEqual([request?.env['PROBE'], request?.env['GH_TOKEN'], request?.env['NPM_TOKEN']], ['yes', undefined, 'not-a-real-credential']);
  });

  it('prints FAILED with the exit code and records it', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(BUILD, { steps: steps.ends(3) });
    assert.deepEqual([result.code, result.stdout.at(-1)], [1, 'FAILED exit 3']);
    assert.deepEqual(ledgerOf(kit).map((record) => JSON.stringify(record).includes('"exitCode":3')), [false, true]);
    assert.equal(kit.files.get(LOCK), undefined);
  });

  it('prints TIMED OUT for a step killed at its limit, recorded as exit 124', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(BUILD, { steps: steps.ends({ kind: 'timedOut' }, 45 * MINUTE) });
    assert.deepEqual(result, {
      code: 1,
      stdout: [
        heavyShared('2030-01-08 10:00:04 UTC'),
        '2030-01-08 10:00:04 UTC running: build api (killed after 45m)',
        '2030-01-08 10:45:04 UTC timed out after 45m: killed its process tree',
        'TIMED OUT killed, recorded as exit 124',
      ],
      stderr: [],
    });
    assert.deepEqual(ledgerOf(kit)[1], { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: '2030-01-08T10:45:04.000Z', exitCode: 124, endFreeMb: ROOMY_FREE_MB });
  });

  it('tells a step let in on few idle cores its worker count, and gives it a longer limit, said, applied and recorded (T7734)', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(BUILD, { steps: steps.ends({ kind: 'timedOut' }, 135 * MINUTE), cpu: new FakeHostCpu(20, 10) });
    assert.deepEqual(result.stdout, [
      heavyShared('2030-01-08 10:00:04 UTC'),
      '2030-01-08 10:00:04 UTC few cores are idle: TEAMRIG_CPU_WORKERS=2 asks it to run that many processes at once',
      '2030-01-08 10:00:04 UTC running: build api (killed after 2h15m)',
      '2030-01-08 12:15:04 UTC timed out after 2h15m: killed its process tree',
      'TIMED OUT killed, recorded as exit 124',
    ]);
    assert.deepEqual([steps.ran[0]?.env['TEAMRIG_CPU_WORKERS'], steps.ran[0]?.timeoutMs], ['2', 135 * MINUTE]);
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 20, cpuWorkers: 2, maxRunMinutes: 135, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit)[0], start);
  });

  it("keeps a heavy step on an idle host under the CPU ceiling, its limit as usual, not at the worker count of the step it was started from (T7734, T8427)", async () => {
    const { kit, steps } = harness();
    await kit.run(BUILD, { steps, env: { TEAMRIG_CPU_WORKERS: '1' } });
    assert.deepEqual([steps.ran[0]?.env['TEAMRIG_CPU_WORKERS'], steps.ran[0]?.timeoutMs], ['7', 45 * MINUTE]);
    assert.equal(JSON.stringify(ledgerOf(kit)).includes('cpuWorkers'), false, 'its record is no fitted one');
  });

  it('prints FAILED for a step a signal stopped, recorded as exit 1', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(BUILD, { steps: steps.ends({ kind: 'signal', signal: 'SIGTERM' }) });
    assert.deepEqual([result.code, result.stdout.at(-1)], [1, 'FAILED stopped by SIGTERM, recorded as exit 1']);
  });

  it('records a step that could not start as exit 1 and releases the lock', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(BUILD, { steps: steps.failsWith(new Error('spawn cmd.exe ENOENT')) });
    assert.deepEqual([result.code, result.stderr], [1, ['FAILED spawn cmd.exe ENOENT']]);
    assert.deepEqual(ledgerOf(kit).map((record) => JSON.stringify(record).endsWith('"exitCode":1}')), [false, true]);
    assert.equal(kit.files.get(LOCK), undefined);
  });

  it('kills the step after --max-minutes', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'replay', '--max-minutes', '90', '--', 'npm', 'run', 'replay'], { steps });
    assert.equal(result.stdout[1], '2030-01-08 10:00:04 UTC running: replay (killed after 1h30m)');
    assert.equal(steps.ran[0]?.timeoutMs, 90 * MINUTE);
  });

  for (const minutes of ['0', '141', '1.5', 'soon']) {
    it(`refuses --max-minutes ${minutes} before taking the lock`, async () => {
      const { kit, steps } = harness();
      const result = await kit.run(['queue', '--session', 'alpha', '--what', 'replay', '--max-minutes', minutes, '--', 'npm', 'test'], { steps });
      assert.equal(result.code, 64);
      assert.match(result.stderr.join('\n'), /--max-minutes is a whole number from 1 to 140 \(delivery\.queue\.lockTtlMinutes less 10\)/);
      assert.deepEqual([steps.ran, kit.files.get(LOCK)], [[], undefined]);
    });
  }

  it('refuses from the queue cutoff on, before taking the lock', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '09:30' } } });
    const result = await kit.run(BUILD, { steps });
    assert.deepEqual(result, { code: 2, stdout: ['REFUSED queue cutoff 09:30-00:00 UTC (now 10:00 UTC)'], stderr: [] });
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
  });

  it("names the cutoff on the team's clock", async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '09:30' } } });
    const result = await kit.run(BUILD, { steps, timeZone: 'Asia/Jerusalem' });
    assert.deepEqual(result, { code: 2, stdout: ['REFUSED queue cutoff 11:30-02:00 IST (now 12:00 IST)'], stderr: [] });
  });

  it("stamps its progress lines on the team's clock", async () => {
    const { kit, steps } = harness();
    steps.ends(0, MINUTE);
    const result = await kit.run(BUILD, { steps, timeZone: 'Asia/Jerusalem' });
    assert.deepEqual(result.stdout, [heavyShared('2030-01-08 12:00:04 IST'), '2030-01-08 12:00:04 IST running: build api (killed after 45m)', 'DONE exit 0']);
  });

  it('holds a step already in line in its place through the cutoff, and runs it after midnight UTC, with delivery.queue.admission serial (T2896)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '10:30' }, queue: { admission: 'serial' } } });
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    steps.ends(0, MINUTE);
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns() });
    assert.deepEqual(result, {
      code: 0,
      stdout: [
        '2030-01-08 10:00:00 UTC waiting for the host lock: po (heavy: build) since 2030-01-08 09:50 UTC',
        '2030-01-08 10:30:00 UTC waiting for the host lock: the queue cutoff 10:30-00:00 UTC, held in its place until 00:00 UTC',
        '2030-01-09 00:00:04 UTC running: build api (killed after 45m)',
        'DONE exit 0',
      ],
      stderr: [],
    });
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', waits: { lock: 30 * MINUTE, cutoff: 13.5 * 60 * MINUTE + FIRST_IN_LINE_POLL_MS + CPU_READ_GAP_MS }, queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-09T00:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-09T00:01:04.000Z', exitCode: 0 }]);
  });

  it('refuses under a pipeline freeze on its kind before taking the lock, and runs under one on other kinds', async () => {
    const { kit, steps } = harness();
    await kit.files.write(PIPELINE_FREEZES, pipelineFreezes({ from: '2030-01-08T09:00:00.000Z', kinds: ['build'] }));
    const result = await kit.run(BUILD, { steps });
    assert.deepEqual(result, { code: 2, stdout: [`REFUSED ${FROZEN}`], stderr: [] });
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
    await kit.files.write(PIPELINE_FREEZES, pipelineFreezes({ from: '2030-01-08T09:00:00.000Z', kinds: ['merge'] }));
    steps.ends(0, MINUTE);
    assert.equal((await kit.run(BUILD, { steps })).code, 0);
  });

  describe('a folder whose linked install is older than its package-lock.json (T7046)', () => {
    const MAIN_MODULES = resolve('/', 'main', 'node_modules');

    /** `lockPackages` locked in APP's package-lock.json; `installed` recorded in the main install APP's node_modules links to. */
    async function linkedInstall(kit: CliHarness, lockPackages: Readonly<Record<string, { readonly version: string }>>, installed: Readonly<Record<string, { readonly version: string }>>): Promise<void> {
      const lock = (packages: typeof installed): string => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'app' }, ...packages } });
      await kit.files.write(join(APP, 'package-lock.json'), lock(lockPackages));
      await kit.files.write(join(MAIN_MODULES, '.package-lock.json'), lock(installed));
      kit.files.link(join(APP, 'node_modules'), MAIN_MODULES);
    }

    it('refuses a build before taking the lock when the install lacks a locked package, naming the refresh', async () => {
      const { kit, steps } = harness();
      await linkedInstall(kit, { 'node_modules/semver': { version: '7.6.0' } }, {});
      const result = await kit.run(BUILD, { steps });
      assert.equal(result.code, EXIT.refused);
      assert.match(result.stdout.join('\n'), /^REFUSED .*package-lock\.json names 1 package\(s\) missing from the install its node_modules links to .*: semver@7\.6\.0; .*Refresh: /);
      assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
    });

    it('runs a build with a warning when a package is installed at another version', async () => {
      const { kit, steps } = harness();
      await linkedInstall(kit, { 'node_modules/semver': { version: '7.6.0' } }, { 'node_modules/semver': { version: '7.5.0' } });
      steps.ends(0, MINUTE);
      const result = await kit.run(BUILD, { steps });
      assert.equal(result.code, 0);
      assert.ok(result.stdout.some((line) => line.endsWith('semver 7.6.0 locked, 7.5.0 installed')));
    });

    it('runs a step of a kind that loads no install, such as other, unchecked', async () => {
      const { kit, steps } = harness();
      await linkedInstall(kit, { 'node_modules/semver': { version: '7.6.0' } }, {});
      steps.ends(0, MINUTE);
      const result = await kit.run(['queue', '--session', 'alpha', '--kind', 'other', '--what', 'notes', '--', 'echo', 'hi'], { steps });
      assert.equal(result.code, 0);
    });
  });

  it('refuses every step while the pipeline freezes file is unreadable', async () => {
    const { kit, steps } = harness();
    await kit.files.write(PIPELINE_FREEZES, '[{');
    const result = await kit.run(BUILD, { steps });
    assert.deepEqual(result, { code: 2, stdout: [`REFUSED the pipeline freezes in ${PIPELINE_FREEZES} are unreadable (not JSON), so no new step starts until the file reads or is removed`], stderr: [] });
  });

  it('refuses, recording its refusal, a step whose wait ran into a pipeline freeze, with delivery.queue.admission serial', async () => {
    const { kit, steps } = harness(SERIAL);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    await kit.files.write(PIPELINE_FREEZES, pipelineFreezes({ from: '2030-01-08T10:30:00.000Z' }));
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns() });
    assert.deepEqual(result.stdout.at(-1), `REFUSED ${FROZEN}`);
    const refusal = buildRefused('2030-01-08T10:40:04.000Z', 40 * MINUTE + FIRST_IN_LINE_POLL_MS + CPU_READ_GAP_MS, 'refused', FROZEN);
    assert.deepEqual([steps.ran, kit.files.get(LOCK), ledgerOf(kit)], [[], undefined, [refusal]]);
  });

  it('refuses when its line has not moved for its whole wait and no step runs, leaving the line to the step ahead and recording its refusal', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    const [ahead, ticket] = waiterAhead(LOCK);
    await kit.files.write(ahead, ticket);
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns() });
    assert.deepEqual(result, {
      code: 2,
      stdout: ['2030-01-08 10:00:00 UTC waiting for the host lock: po (heavy: build), next in line, waiting since 2030-01-08 09:50 UTC; 1 ahead in line', 'REFUSED host lock still held by po (heavy: build), next in line, waiting since 2030-01-08 09:50 UTC'],
      stderr: [],
    });
    assert.deepEqual(kit.clock.sleeps, [30_000, 30_000], 'a step behind another looks every pollSeconds');
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(ahead)], [[], undefined, ticket]);
    const lastWait = { cause: 'line', text: 'waiting for the host lock: po (heavy: build), next in line, waiting since 2030-01-08 09:50 UTC; 1 ahead in line' } as const;
    const end = { endedAt: '2030-01-08T10:01:00.000Z', outcome: 'timedOut', reason: 'host lock still held by po (heavy: build), next in line, waiting since 2030-01-08 09:50 UTC', waits: { line: MINUTE }, lastWait } as const;
    assert.deepEqual(ledgerOf(kit), [refused(BUILD_STEP, ROOMY_FREE_MB, end)]);
  });

  it('waits on past delivery.queue.waitMinutes while the step holding the lock runs, then takes its turn (T7777)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.write(LOCK, heldBy('2030-01-08T10:05:00.000Z'));
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns() });
    assert.deepEqual([result.code, steps.ran.length], [0, 1], result.stdout.join('\n'));
    assert.equal(result.stdout[0], '2030-01-08 10:00:00 UTC waiting for the host lock: po (heavy: build) since 2030-01-08 09:50 UTC');
  });

  it('refuses, running nothing and recording its refusal, when its ticket is withdrawn while it waits, leaving the lock to its holder', async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const queue = `${LOCK}.queue`;
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      for (const name of await kit.files.list(queue)) {
        await kit.files.remove(join(queue, name));
      }
    };
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns(), sleep });
    assert.deepEqual(result, {
      code: 2,
      stdout: ['2030-01-08 10:00:00 UTC waiting for the host lock: po (heavy: build) since 2030-01-08 09:50 UTC', "REFUSED withdrawn from the host lock's line (teamrig withdraw): build api did not run"],
      stderr: [],
    });
    const refusal = buildRefused('2030-01-08T10:00:02.000Z', 2_000, 'withdrawn', "withdrawn from the host lock's line (teamrig withdraw): build api did not run");
    assert.deepEqual([steps.ran, kit.files.get(LOCK), ledgerOf(kit), await kit.files.list(queue)], [[], heldBy(), [refusal], []]);
  });

  it('records when the step began to wait, how long the lock held it, and what its process tree and the host held while it ran', async () => {
    const { kit, steps } = harness();
    steps.ends(0, 5 * MINUTE);
    const memory = new FakeHostMemory(ROOMY_FREE_MB).measures({ peakTreeMb: 1900, lowFreeMb: 6400 });
    await kit.files.write(LOCK, heldBy('2030-01-08T10:03:00.000Z'));
    assert.equal((await kit.run(BUILD, { steps, memory, sessionProcesses: otherRuns() })).code, 0);
    assert.deepEqual(memory.watches, [{ root: FakeSteps.PID, intervalMs: 15_000, stopped: true }], "the step's own process's tree, not the dispatcher's (T4291), every 15 s");
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', waits: { lock: 3 * MINUTE + 2_000 + CPU_READ_GAP_MS }, queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:03:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:08:04.000Z', exitCode: 0, peakTreeMb: 1900, ownPeak: true, lowFreeMb: 6400 }]);
  });

  it('watches no memory when the config samples it every 0 seconds', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { memorySampleSeconds: 0 } } });
    const memory = new FakeHostMemory(ROOMY_FREE_MB).measures({ peakTreeMb: 1900, lowFreeMb: 6400 });
    assert.equal((await kit.run(BUILD, { steps, memory })).code, 0);
    assert.deepEqual(memory.watches, []);
    assert.equal(ledgerOf(kit).some((record) => JSON.stringify(record).includes('peakTreeMb')), false);
  });

  it("stops waiting for the lock once the shell that started it ended in a person's own terminal, leaving the lock to its holder and recording its refusal", async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { wait: { pollSeconds: 30 } } });
    await kit.files.write(LOCK, heldBy());
    const starters = new FakeStarterWatch([SHELL]);
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      starters.end();
    };
    const result = await kit.run(BUILD, { steps, starters, sleep, sessionProcesses: otherRuns() });
    assert.deepEqual(result, {
      code: 1,
      stdout: [
        '2030-01-08 10:00:00 UTC waiting for the host lock: po (heavy: build) since 2030-01-08 09:50 UTC',
        '2030-01-08 10:00:02 UTC its launching shell ended (bash.exe 4100) while it waited: no one waits for it any more',
        "STOPPED before the host lock was free: nothing ran; re-run the same command in the background with no human's OK, unless you or the human stopped it on purpose",
      ],
      stderr: [],
    });
    const refusal = buildRefused('2030-01-08T10:00:02.000Z', 2_000, 'stopped', 'its launching shell ended (bash.exe 4100) while it waited');
    assert.deepEqual([steps.ran, kit.files.get(LOCK), ledgerOf(kit), starters.openWatches], [[], heldBy(), [refusal], 0]);
  });

  it('kills a running step once the shell that started it ended, records exit 129 and frees the lock with delivery.queue.admission serial', async () => {
    const { kit, steps } = harness(SERIAL);
    const starters = new FakeStarterWatch();
    steps.ends(0, MINUTE).whileRunning(async () => starters.end());
    const result = await kit.run(BUILD, { steps, starters });
    assert.deepEqual(result, {
      code: 1,
      stdout: [
        '2030-01-08 10:00:04 UTC running: build api (killed after 45m)',
        '2030-01-08 10:00:04 UTC its launching shell ended (bash.exe 4100): killed its process tree',
        "STOPPED killed, recorded as exit 129; re-run the same command in the background with no human's OK, unless you or the human stopped it on purpose or its part run changed stored data",
      ],
      stderr: [],
    });
    assert.equal(steps.ran[0]?.stop?.aborted, true);
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:00:04.000Z', exitCode: 129, endFreeMb: ROOMY_FREE_MB }]);
    assert.deepEqual([kit.files.get(LOCK), starters.openWatches], [undefined, 0]);
  });

  it('kills a running step when this run is told to end, then ends with its lock freed and exit 129 recorded (#1532)', async () => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      const { kit, steps } = harness(SERIAL);
      const signals = new EventEmitter();
      const listening = (): number => ['SIGINT', 'SIGTERM', 'SIGHUP'].reduce((sum, each) => sum + signals.listenerCount(each), 0);
      let during = 0;
      steps.ends(0, MINUTE).whileRunning(async () => {
        during = listening();
        signals.emit(signal);
      });
      const result = await kit.run(BUILD, { steps, signals, platform: 'linux' });
      assert.deepEqual(result.stdout, [
        '2030-01-08 10:00:04 UTC running: build api (killed after 45m)',
        `2030-01-08 10:00:04 UTC this run got ${signal}: killed its process tree`,
        "STOPPED killed, recorded as exit 129; re-run the same command in the background with no human's OK, unless you or the human stopped it on purpose or its part run changed stored data",
      ]);
      assert.deepEqual([result.code, steps.ran[0]?.stop?.aborted, kit.files.get(LOCK)], [1, true, undefined]);
      assert.deepEqual([during, listening()], [3, 0], 'listens only while the step runs');
      const record = ledgerOf(kit).at(-1);
      assert.ok(isRecord(record));
      assert.equal(record['exitCode'], 129);
    }
  });

  it('listens for no signal on Windows, where Ctrl-C reaches the step through the console', async () => {
    const { kit, steps } = harness(SERIAL);
    const signals = new EventEmitter();
    let during = -1;
    steps.whileRunning(async () => {
      during = signals.listenerCount('SIGINT');
    });
    const result = await kit.run(BUILD, { steps, signals, platform: 'win32' });
    assert.deepEqual([result.code, during], [0, 0]);
  });

  it("kills a step run under its parent's lock once its shell ended, leaving the parent's lock", async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const starters = new FakeStarterWatch([SHELL]);
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'pre-commit checks', '--', 'npm', 'test'], {
      steps: steps.whileRunning(async () => starters.end(SHELL)),
      starters,
      sessionProcesses: otherRuns(),
      env: { TEAMRIG_HOST_LOCK: 'other' },
    });
    assert.deepEqual([result.code, result.stdout.at(-1), kit.files.get(LOCK), starters.openWatches], [1, "STOPPED killed, recorded as exit 129; re-run the same command in the background with no human's OK, unless you or the human stopped it on purpose or its part run changed stored data", heldBy(), 0]);
  });

  it('says when it cannot list the processes that started it, and runs the step as usual', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(BUILD, { steps, starters: new FakeStarterWatch([]) });
    assert.deepEqual(result.stdout, [
      '2030-01-08 10:00:00 UTC could not list the processes that started this one: the step runs on if its shell ends',
      heavyShared('2030-01-08 10:00:04 UTC'),
      '2030-01-08 10:00:04 UTC running: build api (killed after 45m)',
      'DONE exit 0',
    ]);
  });

  it('takes over a lock its process left behind with delivery.queue.admission serial', async () => {
    const { kit, steps } = harness(SERIAL);
    await kit.files.write(LOCK, heldBy());
    const result = await kit.run(BUILD, { steps });
    assert.deepEqual([result.code, result.stdout.at(-1), kit.files.get(LOCK)], [0, 'DONE exit 0', undefined]);
  });

  it("gives its command the lock's id, so a queued step the command starts runs under this lock, and the file it may write its status to", async () => {
    const { kit, steps } = harness();
    await kit.run(BUILD, { steps });
    assert.equal(steps.ran[0]?.env['TEAMRIG_HOST_LOCK'], 'id-1');
    assert.equal(steps.ran[0]?.env['TEAMRIG_STEP_STATUS'], join(`${LOCK}.status`, 'id-1.json'), 'the file it may write its status to, for teamrig queue --json (T3364)');
  });

  it("runs a step its parent's live lock covers at once, in the parent's session, without a ledger record", async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const result = await kit.run(['queue', '--what', 'pre-commit checks', '--', 'npm', 'test'], {
      steps: steps.ends(0, MINUTE),
      sessionProcesses: otherRuns(),
      env: { TEAMRIG_HOST_LOCK: 'other' },
    });
    assert.deepEqual(result, {
      code: 0,
      stdout: ['2030-01-08 10:00:00 UTC running: pre-commit checks under the host lock of po (heavy: build) since 2030-01-08 09:50 UTC (killed after 45m)', 'DONE exit 0'],
      stderr: [],
    });
    assert.deepEqual([steps.ran.length, steps.ran[0]?.env['TEAMRIG_HOST_LOCK'], kit.clock.sleeps], [1, 'other', []]);
    assert.equal(steps.ran[0]?.cpu, 'inherited', "it keeps its parent's CPU priority (T7966)");
    assert.deepEqual([kit.files.get(LOCK), kit.files.get(LEDGER)], [heldBy(), undefined], "the parent's lock stays, and its record covers the step");
  });

  it("never reads the host's CPU for a git hook's step under its parent's live lock, however busy the host (T7734)", async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const cpu = new FakeHostCpu(0);
    const result = await kit.run(['queue', '--what', 'pre-commit checks', '--', 'npm', 'test'], {
      steps: steps.ends(0, MINUTE),
      sessionProcesses: otherRuns(),
      env: { TEAMRIG_HOST_LOCK: 'other' },
      cpu,
    });
    assert.deepEqual([result.code, steps.ran.length, cpu.reads, kit.clock.sleeps], [0, 1, 0, []]);
  });

  it("stretches the limit of a git hook's step under a fitted parent, and hands on the parent's worker count (T7734)", async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const result = await kit.run(['queue', '--what', 'pre-commit checks', '--', 'npm', 'test'], {
      steps: steps.ends(0, MINUTE),
      sessionProcesses: otherRuns(),
      env: { TEAMRIG_HOST_LOCK: 'other', TEAMRIG_CPU_WORKERS: '2' },
      cpu: new FakeHostCpu(0, 4),
    });
    assert.equal(result.stdout[0], '2030-01-08 10:00:00 UTC running: pre-commit checks under the host lock of po (heavy: build) since 2030-01-08 09:50 UTC (killed after 1h30m)');
    assert.deepEqual([result.code, steps.ran[0]?.timeoutMs, steps.ran[0]?.env['TEAMRIG_CPU_WORKERS']], [0, 90 * MINUTE, '2']);
  });

  it('runs under a parent lock even from the queue cutoff on, since its parent started before it', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '09:30' } } });
    await kit.files.write(LOCK, heldBy());
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns(), env: { TEAMRIG_HOST_LOCK: 'other' } });
    assert.deepEqual([result.code, steps.ran.length], [0, 1]);
  });

  /** The lock taken carries its ticket's id, also when taking it first removes a lock left behind. */
  for (const [label, lock] of [
    ['a lock its process left behind', heldBy()],
    ['no lock at all', undefined],
  ] as const) {
    it(`takes the lock as usual when $TEAMRIG_HOST_LOCK names ${label}, with delivery.queue.admission serial`, async () => {
      const { kit, steps } = harness(SERIAL);
      if (lock !== undefined) {
        await kit.files.write(LOCK, lock);
      }
      const result = await kit.run(BUILD, { steps, env: { TEAMRIG_HOST_LOCK: 'other' } });
      assert.deepEqual(result.stdout.slice(0, 2), [
        '2030-01-08 10:00:00 UTC $TEAMRIG_HOST_LOCK names no live host lock: taking the lock as usual',
        '2030-01-08 10:00:04 UTC running: build api (killed after 45m)',
      ]);
      assert.deepEqual([result.code, steps.ran[0]?.env['TEAMRIG_HOST_LOCK'], ledgerOf(kit).length], [0, 'id-1', 2]);
    });
  }

  it('waits for a live lock whose id is not the one in $TEAMRIG_HOST_LOCK', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.write(LOCK, heldBy('2030-01-08T10:02:00.000Z'));
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns(), env: { TEAMRIG_HOST_LOCK: 'someone-else' } });
    assert.ok(result.stdout.some((line) => line.includes('waiting for the host lock: po (heavy: build)')), result.stdout.join('\n'));
    assert.deepEqual([result.code, steps.ran[0]?.env['TEAMRIG_HOST_LOCK']], [0, 'id-1'], 'it ran under a lock of its own');
  });

  it('takes the session this Claude Code tab is bound to when none is named', async () => {
    const { kit, steps } = harness();
    const tab = { CLAUDE_CODE_SESSION_ID: '9f8e7d6c-1111-2222-3333-444455556666' };
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: tab });
    const result = await kit.run(['queue', '--what', 'pre-commit checks', '--', 'npm', 'test'], { steps, env: tab });
    assert.equal(result.code, 0);
    assert.deepEqual(
      ledgerOf(kit).map((record) => JSON.stringify(record).includes('"session":"alpha"')),
      [true, true],
    );
  });

  it("takes the tab's id from the host, and no tab where the host tells none, whatever the environment holds", async () => {
    const { kit, steps } = harness();
    const id = '9f8e7d6c-1111-2222-3333-444455556666';
    const told = hostTelling({ sessionId: id });
    await kit.run(['inbox', 'read', '--session', 'alpha'], { host: told });
    const result = await kit.run(['queue', '--what', 'pre-commit checks', '--', 'npm', 'test'], { steps, host: told });
    assert.equal(result.code, 0);
    assert.deepEqual(
      ledgerOf(kit).map((record) => JSON.stringify(record).includes('"session":"alpha"')),
      [true, true],
    );
    const untold = await kit.run(['queue', '--what', 'build', '--', 'npm', 'test'], { steps, env: { CLAUDE_CODE_SESSION_ID: id }, host: NO_SESSION_HOST });
    assert.equal(untold.code, 64, 'no tab is told, so a session must be named');
  });

  it('prints the usage when no session is named and the tab is bound to none', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--what', 'build', '--', 'npm', 'test'], { steps, env: { CLAUDE_CODE_SESSION_ID: '9f8e7d6c-1111-2222-3333-444455556666' } });
    assert.deepEqual([result.code, steps.ran], [64, []]);
  });

  it("keeps the lock and ledger where the team's config puts them", async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { dir: 'data/deploys', queue: { lockPath: 'data/deploys/host.lock', admission: 'serial' } } });
    const lock = join(TEAM_HOME, 'data', 'deploys', 'host.lock');
    let lockWhileRunning: string | undefined;
    steps.whileRunning(async () => {
      lockWhileRunning = kit.files.get(lock);
    });
    await kit.run(BUILD, { steps });
    assert.equal(JSON.parse(lockWhileRunning ?? '{}').session, 'alpha');
    assert.equal(ledgerOf(kit, join(TEAM_HOME, 'data', 'deploys', 'ledger.jsonl')).length, 2);
  });

  it('refuses a session not on the team', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--session', 'zulu', '--what', 'build', '--', 'npm', 'test'], { steps });
    assert.equal(result.code, 2);
    assert.deepEqual([steps.ran, kit.files.get(LOCK)], [[], undefined]);
  });

  it('refuses teamrig heavy, its old name, with the new one and exit 64, running nothing', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['heavy', '--session', 'alpha', '--what', 'build', '--', 'npm', 'test'], { steps });
    assert.deepEqual([result.code, result.stdout, result.stderr[0]?.split('\n')[0]], [EXIT.usage, [], 'heavy was renamed: use queue']);
    assert.deepEqual([steps.ran, kit.files.get(LOCK)], [[], undefined]);
  });

  it('refuses on Windows a command with a line break, which cmd.exe would cut, before it queues (T2156)', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'build', '--', 'bash', '-c', '\nnpm test'], { steps, platform: 'win32' });
    assert.deepEqual([result.code, result.stdout], [EXIT.usage, []]);
    assert.match(result.stderr[0] ?? '', /^a word of the command holds a line break, and cmd\.exe/u);
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
  });

  it('refuses a word that is only &&, before it queues, and names the one-word form (#661)', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'build', '--', 'npm', 'run', 'build', '&&', 'npm', 'test'], { steps });
    assert.deepEqual([result.code, result.stdout], [EXIT.usage, []]);
    assert.match(result.stderr[0]?.split('\n')[0] ?? '', /^the word "&&" of the command is a shell operator.*-- "npm run build && npm test"$/u);
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
  });

  it('runs the same command on Linux, whose shell keeps a quoted line break', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'build', '--', 'bash', '-c', '\nnpm test'], { steps });
    assert.equal(result.code, 0);
    assert.deepEqual(
      steps.ran.map((request) => request.command),
      ["bash -c '\nnpm test'"],
    );
  });

  for (const [label, argv] of [
    ['no session', ['queue', '--what', 'build', '--', 'npm', 'test']],
    ['an empty command', ['queue', '--session', 'alpha', '--what', 'build', '--', ' ']],
    ['no label', ['queue', '--session', 'alpha', '--', 'npm', 'test']],
    ['no command', ['queue', '--session', 'alpha', '--what', 'build', '--']],
    ['a word before --', ['queue', '--session', 'alpha', '--what', 'build', 'npm', '--', 'test']],
  ] as const) {
    it(`prints the usage for ${label}`, async () => {
      const { kit, steps } = harness();
      const result = await kit.run(argv, { steps });
      assert.equal(result.code, 64);
      assert.deepEqual(steps.ran, []);
    });
  }

  for (const [label, flags, what, command, request] of [
    ['given with --kind and --task', ['--kind', 'test', '--task', 'T7'], 'build api', ['npm', 'run', 'build'], { kind: 'test', task: 'T7' }],
    ['read from its command and the task its label names', [], 'teamrig T2192 specs', ['node', '--test', 'a.test.ts'], { kind: 'test', task: 'T2192' }],
    ['read from its command, with no task when its label names none', [], 'checks', ['npm', 'run', 'check'], { kind: 'other' }],
  ] as const) {
    it(`records the kind of work and the task ${label} on its start and end records (T2209)`, async () => {
      const { kit, steps } = harness();
      steps.ends(0, MINUTE);
      assert.equal((await kit.run(['queue', '--session', 'alpha', '--what', what, ...flags, '--', ...command], { steps })).code, 0);
      const start = { type: 'heavy', id: 'id-1', session: 'alpha', what, ...request, kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
      assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:01:04.000Z', exitCode: 0 }]);
    });
  }

  it("records the register priority of the task its label names on its start and end records (T2209)", async () => {
    const { kit, steps } = harness();
    const added = await kit.run(['add', '--title', 'Ship the build', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    steps.ends(0, MINUTE);
    assert.equal((await kit.run(['queue', '--session', 'alpha', '--what', 'T1 build', '--', 'npm', 'run', 'build'], { steps })).code, 0);
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'T1 build', kind: 'build', task: 'T1', priority: 2, kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:01:04.000Z', exitCode: 0 }]);
  });

  describe('the CPU priority of a step that took its turn (T7966)', () => {
    const T1_BUILD = ['queue', '--session', 'alpha', '--what', 'T1 build', '--', 'npm', 'run', 'build'];

    /** A team whose T1, alpha's, has `priority`. */
    async function withTask(priority: string): Promise<{ kit: CliHarness; steps: FakeSteps }> {
      const { kit, steps } = harness();
      const added = await kit.run(['add', '--title', 'Ship the build', '--description', 'what and why', '--priority', priority, '--session', 'alpha']);
      assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
      return { kit, steps };
    }

    /** The harness clock's sleep, calling `change` once, in the first wait: the step is in line by then. */
    function changingOnce(kit: CliHarness, change: () => Promise<void>): (ms: number) => Promise<void> {
      let changed = false;
      return async (ms) => {
        if (!changed) {
          changed = true;
          await change();
        }
        await kit.clock.sleep(ms);
      };
    }

    for (const [priority, cpu] of [
      ['blocker', 'normal'],
      ['p0', undefined],
      ['p2', undefined],
    ] as const) {
      it(`asks for ${cpu ?? 'the default, below normal,'} when its task is a ${priority}`, async () => {
        const { kit, steps } = await withTask(priority);
        assert.equal((await kit.run(T1_BUILD, { steps })).code, 0);
        assert.deepEqual(steps.ran.map((step) => step.cpu), [cpu]);
      });
    }

    it('asks for the default when it names no task', async () => {
      const { kit, steps } = harness();
      assert.equal((await kit.run(BUILD, { steps })).code, 0);
      assert.deepEqual(steps.ran.map((step) => step.cpu), [undefined]);
    });

    it('asks for normal when its task is raised to a blocker while it waits', async () => {
      const { kit, steps } = await withTask('p2');
      const sleep = changingOnce(kit, async () => {
        const raised = await kit.run(['update', 'T1', '--priority', 'blocker', '--session', 'alpha']);
        assert.equal(raised.code, EXIT.ok, raised.stderr.join('\n'));
      });
      assert.equal((await kit.run(T1_BUILD, { steps, sleep })).code, 0);
      assert.deepEqual(steps.ran.map((step) => step.cpu), ['normal']);
    });

    it('keeps the priority it queued with when another process holds the register as its turn comes', async () => {
      const { kit, steps } = await withTask('blocker');
      const files = new FaultyFiles(kit.files);
      const sleep = changingOnce(kit, async () => {
        files.fail('read', EVENTS_PATH, systemError('EBUSY'));
      });
      assert.equal((await kit.run(T1_BUILD, { steps, sleep, files })).code, 0);
      assert.deepEqual(steps.ran.map((step) => step.cpu), ['normal']);
    });
  });

  it("puts what the step asks on its ticket in the host lock's line: its kind, the task its label names with that task's priority and class, and the memory it needs (T2210)", async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1, admission: 'pipeline' }, wait: { pollSeconds: 30 } } });
    const added = await kit.run(['add', '--title', 'Ship the build', '--description', 'what and why', '--priority', 'p2', '--class', 'Maintenance', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    const requests: unknown[] = [];
    const sleep = async (ms: number): Promise<void> => {
      requests.push(...(await lineRequests(kit.files, LOCK)));
      await kit.clock.sleep(ms);
    };
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'T1 build', '--', 'npm', 'run', 'build'], { steps, memory: new FakeHostMemory(5000), sleep });
    assert.equal(result.code, 2, 'host memory stays short past the wait');
    const request = { kind: 'build', task: 'T1', priority: 2, class: 'Maintenance', classPct: 25, needMb: 2048, heavy: true, exclusive: false, maxRunMinutes: 45 };
    assert.deepEqual([requests.length > 0, requests.filter((seen) => !isDeepStrictEqual(seen, request))], [true, []]);
  });

  it("marks a fronted task's step on its ticket, from the start or once the lead fronts it while the step waits (T4082)", async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 3, admission: 'pipeline' }, wait: { pollSeconds: 30 } } });
    for (const title of ['Ship the build', 'Fix the gate']) {
      const added = await kit.run(['add', '--title', title, '--description', 'what and why', '--priority', 'p2', '--class', 'Maintenance', '--session', 'alpha']);
      assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    }
    const front = new LineFrontStore(kit.files, lineFrontPath(join(TEAM_HOME, 'state')));
    await front.put({ task: 'T2', at: '2030-01-08T09:00:00.000Z', by: 'lead' });
    const LATER = '2030-01-08T10:05:00.000Z';
    /** The front each look at the line sees on the step's ticket, the lead fronting T1 after the first look when `frontT1` says so. */
    const fronts = async (label: string, frontT1: boolean): Promise<(string | undefined)[]> => {
      const seen: (string | undefined)[] = [];
      const sleep = async (ms: number): Promise<void> => {
        for (const request of await lineRequests(kit.files, LOCK)) {
          const frontAt = isRecord(request) ? request['frontAt'] : undefined;
          seen.push(typeof frontAt === 'string' ? frontAt : undefined);
        }
        if (frontT1 && seen.length > 0) {
          await front.put({ task: 'T1', at: LATER, by: 'lead' });
        }
        await kit.clock.sleep(ms);
      };
      const result = await kit.run(['queue', '--session', 'alpha', '--what', label, '--', 'npm', 'run', 'build'], { steps, memory: new FakeHostMemory(5000), sleep });
      assert.equal(result.code, 2, `host memory stays short past the wait (${label})`);
      return seen;
    };
    const fromStart = await fronts('T2 build', false);
    assert.deepEqual([fromStart.length > 0, fromStart.filter((at) => at !== '2030-01-08T09:00:00.000Z')], [true, []], 'fronted when it queued');
    const later = await fronts('T1 build', true);
    assert.deepEqual([later[0], later.at(-1)], [undefined, LATER], 'fronted at its next read of the register');
  });

  for (const [flag, value, message] of [
    ['--kind', 'tests', /--kind is one of build, test, lint, push, merge, deploy, other, ship/],
    ['--task', 'merge', /--task is a register task id, such as T12/],
    ['--task', 'T0', /--task is a register task id, such as T12/],
    ['--memory-mb', '0', /--memory-mb is a whole number of MB from 1/],
    ['--memory-mb', 'x', /--memory-mb is a whole number of MB from 1/],
    ['--memory-mb', '1.5', /--memory-mb is a whole number of MB from 1/],
  ] as const) {
    it(`refuses ${flag} ${value} as a usage error, before it waits or records anything (T2209)`, async () => {
      const { kit, steps } = harness();
      const result = await kit.run(['queue', '--session', 'alpha', '--what', 'build api', flag, value, '--', 'npm', 'run', 'build'], { steps });
      assert.equal(result.code, EXIT.usage);
      assert.match(result.stderr.join('\n'), message);
      assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
    });
  }
});

describe('teamrig queue --small', () => {
  it('shares the host instead of taking the lock, holds its share, which says what the step asks, while it runs and records it as shared (T2210)', async () => {
    const { kit, steps } = harness();
    let whileRunning: unknown[] = [];
    steps.ends(0, 5 * MINUTE).whileRunning(async () => {
      whileRunning = [kit.files.get(LOCK), JSON.parse(kit.files.get(`${SHARED}/id-1.json`) ?? '{}')];
    });
    const result = await kit.run(SPECS, { steps });
    const lines = [`2030-01-08 10:00:04 UTC sharing the host: 2048 MB held for it (${ROOMY_FREE_MB} MB free, 0 other small steps)`, '2030-01-08 10:00:04 UTC running: specs (killed after 10m)', 'DONE exit 0'];
    assert.deepEqual(result, { code: 0, stdout: lines, stderr: [] });
    const request = { kind: 'test', class: 'Improvements', classPct: 15, needMb: 2048, heavy: false, exclusive: false, maxRunMinutes: 10 };
    const share = { id: 'id-1', pid: 4242, session: 'alpha', purpose: 'small: specs', kit: KIT_VERSION, acquiredAt: '2030-01-08T10:00:04.000Z', expiresAt: '2030-01-08T12:30:04.000Z', reserveMb: 2048, request };
    assert.deepEqual(whileRunning, [undefined, share], 'a step whose label names no task asks at the default class, with no priority');
    assert.equal(kit.files.get(`${SHARED}/id-1.json`), undefined, 'the share is released');
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'specs', kind: 'test', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, shared: true, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:05:04.000Z', exitCode: 0 }]);
  });

  it('kills it after delivery.queue.smallMaxRunMinutes, or a shorter --max-minutes', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { smallMaxRunMinutes: 12 } } });
    assert.equal((await kit.run(SPECS, { steps })).stdout[1], '2030-01-08 10:00:04 UTC running: specs (killed after 12m)');
    const shorter = ['queue', '--session', 'alpha', '--what', 'specs', '--small', '--max-minutes', '5', '--', 'npm', 'test'];
    assert.equal((await kit.run(shorter, { steps })).stdout[1], '2030-01-08 10:00:08 UTC running: specs (killed after 5m)');
    assert.deepEqual(steps.ran.map((request) => request.timeoutMs), [12 * MINUTE, 5 * MINUTE]);
  });

  it('refuses a --max-minutes past delivery.queue.smallMaxRunMinutes before sharing the host', async () => {
    const { kit, steps } = harness();
    const longer = ['queue', '--session', 'alpha', '--what', 'specs', '--small', '--max-minutes', '11', '--', 'npm', 'test'];
    const result = await kit.run(longer, { steps });
    assert.equal(result.code, 64);
    assert.match(result.stderr.join('\n'), /--max-minutes with --small is a whole number from 1 to 10 \(delivery\.queue\.smallMaxRunMinutes\): a longer step runs without --small/);
    assert.deepEqual([steps.ran, kit.files.get(`${SHARED}/id-1.json`), kit.files.get(LOCK)], [[], undefined, undefined]);
  });

  it('holds for it the most its latest 20 runs under the same session and label held, with a quarter more', async () => {
    const { kit, steps } = harness();
    const runs = [ranBefore('alpha', 'specs', 9000), ...Array.from({ length: 19 }, () => ranBefore('alpha', 'specs', 1000)), ranBefore('alpha', 'specs', 1900)];
    await kit.files.append(LEDGER, `${[...runs, ranBefore('bravo', 'specs', 9000), ranBefore('alpha', 'lint', 9000)].join('\n')}\n`);
    steps.ends(0, MINUTE);
    const { stdout } = await kit.run(SPECS, { steps });
    assert.equal(stdout[0], `2030-01-08 10:00:04 UTC sharing the host: 2375 MB held for it (${ROOMY_FREE_MB} MB free, 0 other small steps)`);
  });

  it('runs on an 8 GB host: holds a seventh of its RAM when that is under smallReserveMb, past a floor of an eighth (T5676)', async () => {
    const { kit, steps } = harness();
    const memory = new FakeHostMemory(3038);
    memory.total = 7168;
    steps.ends(0, MINUTE);
    const result = await kit.run(SPECS, { steps, memory });
    assert.equal(result.code, 0);
    assert.equal(result.stdout[0], '2030-01-08 10:00:04 UTC sharing the host: 1024 MB held for it (3038 MB free, 0 other small steps)', '896 kept free + 1024 = 1920 of the 3038 MB free');
  });

  it('holds a learned need in full on a small host: only the default reserve scales (T5676)', async () => {
    const { kit, steps } = harness();
    await kit.files.append(LEDGER, `${ranBefore('alpha', 'specs', 1900)}\n`);
    const memory = new FakeHostMemory(6000);
    memory.total = 7168;
    steps.ends(0, MINUTE);
    const { stdout } = await kit.run(SPECS, { steps, memory });
    assert.equal(stdout[0], '2030-01-08 10:00:04 UTC sharing the host: 2375 MB held for it (6000 MB free, 0 other small steps)');
  });

  it('joins a small step sharing the host while the memory allows it', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { smallReserveMb: 1000, memoryFloorMb: 4000 } } });
    await kit.files.append(`${SHARED}/other.json`, sharedBy());
    steps.ends(0, MINUTE);
    const { stdout } = await kit.run(SPECS, { steps, sessionProcesses: otherRuns() });
    assert.equal(stdout[0], `2030-01-08 10:00:04 UTC sharing the host: 1000 MB held for it (${ROOMY_FREE_MB} MB free, 1 other small step)`);
  });

  it('shares the host under pipeline admission beside its session\'s 2 heavy steps, its cap holding no small step (T3286)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { admission: 'pipeline' } } });
    await kit.files.append(`${SHARED}/a1.json`, ownHeavyShare('a1', 'heavy: build'));
    await kit.files.append(`${SHARED}/a2.json`, ownHeavyShare('a2', 'heavy: build web'));
    steps.ends(0, MINUTE);
    const { stdout } = await kit.run(SPECS, { steps, sessionProcesses: otherRuns() });
    assert.equal(stdout[0], `2030-01-08 10:00:04 UTC sharing the host: 2048 MB held for it (${ROOMY_FREE_MB} MB free, 0 other small steps, 2 heavy steps)`);
  });

  it('shares the host beside its session\'s 2 running steps with delivery.queue.admission serial (T2210)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { admission: 'serial' } } });
    await kit.files.append(`${SHARED}/a1.json`, ownShare('a1', 'heavy: lint'));
    await kit.files.append(`${SHARED}/a2.json`, ownShare('a2', 'heavy: build'));
    steps.ends(0, MINUTE);
    const { stdout } = await kit.run(SPECS, { steps, sessionProcesses: otherRuns() });
    assert.equal(stdout[0], `2030-01-08 10:00:04 UTC sharing the host: 2048 MB held for it (${ROOMY_FREE_MB} MB free, 2 other small steps)`);
  });

  it('waits while the small steps sharing the host hold the memory it needs, past delivery.queue.waitMinutes while one runs, then refuses a wait after the last one ended, recording its refusal (T7777)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.append(`${SHARED}/other.json`, sharedBy('2030-01-08T10:05:00.000Z'));
    const result = await kit.run(SPECS, { steps, memory: new FakeHostMemory(6000), sessionProcesses: otherRuns() });
    const held = '1 small step: po (heavy: specs) since 2030-01-08 09:50 UTC; host memory: 6000 MB free, 2048 MB held for it, 6144 MB needed (4096 kept free for the host + 2048 for this step)';
    const short = 'host memory: 6000 MB free, 6144 MB needed (4096 kept free for the host + 2048 for this step)';
    assert.deepEqual(result, { code: 2, stdout: [`2030-01-08 10:00:00 UTC waiting to share the host: ${held}`, `2030-01-08 10:05:00 UTC waiting to share the host: ${short}`, `REFUSED host memory still short: ${short}`], stderr: [] });
    const refusal = { ...memoryRefused(SPECS_STEP, 6000, 'waiting to share the host', short), endedAt: '2030-01-08T10:06:00.000Z', waits: { memory: 6 * MINUTE } };
    assert.deepEqual([steps.ran, ledgerOf(kit), kit.files.get(`${SHARED}/id-1.json`)], [[], [refusal], undefined]);
  });

  it('keeps a lone small step waiting while free memory is under the floor plus its own MB, then refuses (T2192)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    const result = await kit.run(SPECS, { steps, memory: new FakeHostMemory(6000) });
    const short = 'host memory: 6000 MB free, 6144 MB needed (4096 kept free for the host + 2048 for this step)';
    assert.deepEqual(result, { code: 2, stdout: [`2030-01-08 10:00:00 UTC waiting to share the host: ${short}`, `REFUSED host memory still short: ${short}`], stderr: [] });
    assert.deepEqual([steps.ran, ledgerOf(kit), await kit.files.list(SHARED)], [[], [memoryRefused(SPECS_STEP, 6000, 'waiting to share the host', short)], []]);
  });

  it('keeps a heavy step waiting while free memory is under the floor plus delivery.queue.heavyReserveMb, then refuses (T2192)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    const result = await kit.run(BUILD, { steps, memory: new FakeHostMemory(5000) });
    const short = 'host memory: 5000 MB free, 6144 MB needed (4096 kept free for the host + 2048 for this step)';
    assert.deepEqual(result, { code: 2, stdout: [`2030-01-08 10:00:00 UTC waiting for the host lock: ${short}`, `REFUSED host memory still short: ${short}`], stderr: [] });
    assert.deepEqual([steps.ran, ledgerOf(kit), kit.files.get(LOCK)], [[], [memoryRefused(BUILD_STEP, 5000, 'waiting for the host lock', short)], undefined]);
  });

  it('names the programs holding the most memory when it refuses after its wait on host memory, printed and recorded (T2209)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    const result = await kit.run(BUILD, { steps, memory: new FakeHostMemory(5000).holds(BUSY_HOLDERS) });
    const short = 'host memory: 5000 MB free, 6144 MB needed (4096 kept free for the host + 2048 for this step)';
    const reason = `host memory still short: ${short}; ${BUSY_HOLDERS_TEXT}`;
    assert.deepEqual(result.stdout, [`2030-01-08 10:00:00 UTC waiting for the host lock: ${short}`, `REFUSED ${reason}`]);
    assert.deepEqual(ledgerOf(kit), [{ ...memoryRefused(BUILD_STEP, 5000, 'waiting for the host lock', short), reason }]);
  });

  it('records on its start record how long a heavy step waited for host memory, and the free memory when it queued (T2209)', async () => {
    const { kit, steps } = harness();
    steps.ends(0, MINUTE);
    const memory = new FakeHostMemory(ROOMY_FREE_MB).readsFree(5000, 5000, 5000);
    assert.equal((await kit.run(BUILD, { steps, memory })).code, 0);
    const [start] = ledgerOf(kit);
    const short = 3 * FIRST_IN_LINE_POLL_MS + CPU_READ_GAP_MS;
    assert.deepEqual(start, { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', waits: { memory: short }, queueFreeMb: 5000, startIdleCpuPct: 100, cwd: APP, startedAt: new Date(Date.parse('2030-01-08T10:00:00Z') + short).toISOString(), endedAt: null, exitCode: null }, 'it waits two short looks of the first in line, then its last look, memory and CPU, before it takes the lock');
  });

  it('holds for a heavy step its latest runs\' peak with a quarter more when that passes delivery.queue.heavyReserveMb (T2192)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.append(LEDGER, `${[ranBefore('alpha', 'build api', 2000), ranBefore('alpha', 'build api', 6000), ranBefore('bravo', 'build api', 9000)].join('\n')}\n`);
    const result = await kit.run(BUILD, { steps, memory: new FakeHostMemory(10_000) });
    const short = 'host memory: 10000 MB free, 11596 MB needed (4096 kept free for the host + 7500 for this step, learned from 2 runs)';
    assert.deepEqual(result, { code: 2, stdout: [`2030-01-08 10:00:00 UTC waiting for the host lock: ${short}`, `REFUSED host memory still short: ${short}`], stderr: [] });
  });

  it('holds for a heavy step the median of what the host lost during its runs when that passes their peak (T2209)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.append(LEDGER, `${[ranBefore('alpha', 'build api', 1000, { startFreeMb: 12_000, lowFreeMb: 4000 }), ranBefore('alpha', 'build api', 1200, { startFreeMb: 12_000, lowFreeMb: 6000 })].join('\n')}\n`);
    const result = await kit.run(BUILD, { steps, memory: new FakeHostMemory(10_000) });
    const short = 'host memory: 10000 MB free, 11096 MB needed (4096 kept free for the host + 7000 for this step, learned from 2 runs)';
    assert.deepEqual(result.stdout, [`2030-01-08 10:00:00 UTC waiting for the host lock: ${short}`, `REFUSED host memory still short: ${short}`]);
  });

  it('falls back to its session\'s runs of the same kind when none has its label, and names the kind (T2209)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.append(LEDGER, `${ranBefore('alpha', 'T8 build', 6000, { kind: 'build' })}\n`);
    const result = await kit.run(BUILD, { steps, memory: new FakeHostMemory(10_000) });
    const short = 'host memory: 10000 MB free, 11596 MB needed (4096 kept free for the host + 7500 for this step, learned from 1 build run)';
    assert.deepEqual(result.stdout, [`2030-01-08 10:00:00 UTC waiting for the host lock: ${short}`, `REFUSED host memory still short: ${short}`]);
  });

  it('holds for a step the MB it declares with --memory-mb when more than it learned (T2209)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    const declared = ['queue', '--session', 'alpha', '--what', 'build api', '--memory-mb', '9000', '--', 'npm', 'run', 'build'];
    const result = await kit.run(declared, { steps, memory: new FakeHostMemory(10_000) });
    const short = 'host memory: 10000 MB free, 13096 MB needed (4096 kept free for the host + 9000 for this step, declared with --memory-mb)';
    assert.deepEqual(result, { code: 2, stdout: [`2030-01-08 10:00:00 UTC waiting for the host lock: ${short}`, `REFUSED host memory still short: ${short}`], stderr: [] });
    assert.deepEqual(steps.ran, []);
  });

  it('holds delivery.queue.heavyReserveMb for a heavy step whose latest runs\' peak with a quarter more is less (T2192)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.append(LEDGER, `${ranBefore('alpha', 'build api', 1200)}\n`);
    const result = await kit.run(BUILD, { steps, memory: new FakeHostMemory(5000) });
    const short = 'host memory: 5000 MB free, 6144 MB needed (4096 kept free for the host + 2048 for this step)';
    assert.deepEqual(result.stdout, [`2030-01-08 10:00:00 UTC waiting for the host lock: ${short}`, `REFUSED host memory still short: ${short}`]);
  });

  it('makes a step without it wait for the small steps sharing the host with delivery.queue.admission serial, past delivery.queue.waitMinutes while one runs, then runs it (T7777)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1, admission: 'serial' }, wait: { pollSeconds: 30 } } });
    await kit.files.append(`${SHARED}/other.json`, sharedBy('2030-01-08T10:05:00.000Z'));
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns() });
    const held = '1 small step: po (heavy: specs) since 2030-01-08 09:50 UTC';
    assert.deepEqual(result, { code: 0, stdout: [`2030-01-08 10:00:02 UTC waiting for the host lock: ${held}`, '2030-01-08 10:05:02 UTC running: build api (killed after 45m)', 'DONE exit 0'], stderr: [] });
    assert.equal(kit.files.get(LOCK), undefined);
  });

  it('runs a step without it beside the small steps sharing the host, as a heavy share, under delivery.queue.admission pipeline (T2210)', async () => {
    const { kit, steps } = harness(PIPELINE);
    await kit.files.append(`${SHARED}/other.json`, sharedBy());
    const result = await kit.run(BUILD, { steps, sessionProcesses: otherRuns() });
    const sharing = `2030-01-08 10:00:04 UTC sharing the host as a heavy step: 2048 MB held for it (${ROOMY_FREE_MB} MB free, 0 other heavy steps, 1 small step)`;
    assert.deepEqual(result, { code: 0, stdout: [sharing, '2030-01-08 10:00:04 UTC running: build api (killed after 45m)', 'DONE exit 0'], stderr: [] });
    assert.deepEqual([kit.files.get(LOCK), kit.files.get(`${SHARED}/other.json`)], [undefined, sharedBy()]);
  });
});

describe('teamrig queue --exclusive', () => {
  const EXCLUSIVE = ['queue', '--session', 'alpha', '--what', 'build api', '--exclusive', '--', 'npm', 'run', 'build'];

  it('takes the whole host under delivery.queue.admission pipeline: the lock file, no share, recorded as not shared (T2210)', async () => {
    const { kit, steps } = harness(PIPELINE);
    let whileRunning: unknown[] = [];
    steps.ends(0, 5 * MINUTE).whileRunning(async () => {
      whileRunning = [JSON.parse(kit.files.get(LOCK) ?? '{}'), kit.files.get(`${SHARED}/id-1.json`)];
    });
    const result = await kit.run(EXCLUSIVE, { steps });
    assert.deepEqual(result, { code: 0, stdout: ['2030-01-08 10:00:04 UTC running: build api (killed after 45m)', 'DONE exit 0'], stderr: [] });
    const lock = { id: 'id-1', pid: 4242, session: 'alpha', purpose: 'heavy: build api', kit: KIT_VERSION, acquiredAt: '2030-01-08T10:00:04.000Z', expiresAt: '2030-01-08T12:30:04.000Z' };
    assert.deepEqual(whileRunning, [lock, undefined]);
    assert.equal(kit.files.get(LOCK), undefined, 'the lock is released');
    const start = { type: 'heavy', id: 'id-1', session: 'alpha', what: 'build api', kind: 'build', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, cwd: APP, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:05:04.000Z', exitCode: 0 }]);
  });

  it('asks for the whole host on its ticket and waits for the small steps sharing it to end, past delivery.queue.waitMinutes while one runs, then runs, leaving no lock (T2210, T7777)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.append(`${SHARED}/other.json`, sharedBy('2030-01-08T10:05:00.000Z'));
    const requests: unknown[] = [];
    const sleep = async (ms: number): Promise<void> => {
      requests.push(...(await lineRequests(kit.files, LOCK)));
      await kit.clock.sleep(ms);
    };
    const result = await kit.run(EXCLUSIVE, { steps, sessionProcesses: otherRuns(), sleep });
    const held = '1 small step: po (heavy: specs) since 2030-01-08 09:50 UTC';
    assert.deepEqual(result, { code: 0, stdout: [`2030-01-08 10:00:02 UTC waiting for the host lock: ${held}`, '2030-01-08 10:05:02 UTC running: build api (killed after 45m)', 'DONE exit 0'], stderr: [] });
    assert.deepEqual([steps.ran.length, kit.files.get(LOCK)], [1, undefined]);
    const request = { kind: 'build', class: 'Improvements', classPct: 15, needMb: 2048, heavy: true, exclusive: true, maxRunMinutes: 45 };
    assert.deepEqual([requests.length > 0, requests.filter((seen) => !isDeepStrictEqual(seen, request))], [true, []]);
  });

  it('refuses --exclusive with --small as a usage error, before it waits or records anything (T2210)', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'specs', '--small', '--exclusive', '--', 'npm', 'test'], { steps });
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--exclusive takes the whole host and --small shares it: give one of them/);
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
  });

  for (const kind of ['merge', 'ship', 'deploy']) {
    it(`takes the whole host for a --kind ${kind} step without the flag under pipeline, so its gate never runs beside another heavy step (T7013)`, async () => {
      const { kit, steps } = harness(PIPELINE);
      let whileRunning: (string | undefined)[] = [];
      steps.ends(0, 5 * MINUTE).whileRunning(async () => {
        whileRunning = [kit.files.get(LOCK), kit.files.get(`${SHARED}/id-1.json`)];
      });
      const result = await kit.run(['queue', '--session', 'alpha', '--what', 'land it', '--kind', kind, '--', 'npm', 'run', 'build'], { steps });
      assert.deepEqual(result, { code: 0, stdout: ['2030-01-08 10:00:04 UTC running: land it (killed after 45m)', 'DONE exit 0'], stderr: [] });
      const [lock, share] = whileRunning;
      assert.match(lock ?? '', /"session":"alpha","purpose":"heavy: land it"/, 'the step holds the lock file');
      assert.equal(share, undefined, 'and no share');
    });
  }

  it('takes the whole host for a git push without --exclusive under pipeline, so its pre-push gate never runs beside another heavy step (T7115)', async () => {
    const { kit, steps } = harness(PIPELINE);
    let whileRunning: (string | undefined)[] = [];
    steps.ends(0, 5 * MINUTE).whileRunning(async () => {
      whileRunning = [kit.files.get(LOCK), kit.files.get(`${SHARED}/id-1.json`)];
    });
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'send it', '--', 'git', 'push', '--force-with-lease', 'origin', 'HEAD'], { steps });
    assert.deepEqual(result, { code: 0, stdout: ['2030-01-08 10:00:04 UTC running: send it (killed after 45m)', 'DONE exit 0'], stderr: [] });
    const [lock, share] = whileRunning;
    assert.match(lock ?? '', /"session":"alpha","purpose":"heavy: send it"/, 'the step holds the lock file');
    assert.equal(share, undefined, 'and no share');
  });

  it('keeps a --kind push step with --small a small share, as a push with no heavy hook takes seconds (T7115)', async () => {
    const { kit, steps } = harness(PIPELINE);
    let whileRunning: (string | undefined)[] = [];
    steps.ends(0, MINUTE).whileRunning(async () => {
      whileRunning = [kit.files.get(LOCK), kit.files.get(`${SHARED}/id-1.json`)];
    });
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'send it', '--kind', 'push', '--small', '--', 'npm', 'run', 'build'], { steps });
    assert.equal(result.code, 0);
    const [lock, share] = whileRunning;
    assert.equal(lock, undefined, 'no lock file');
    assert.match(share ?? '', /"session":"alpha"/, 'a share');
  });

  describe('a push of a repository that says its hook is short (delivery.repos.<name>.lightPush, T8511)', () => {
    const PUSH = ['git', 'push', '--force-with-lease', 'origin', 'HEAD'];
    const ELSEWHERE = resolve('/', 'work', 'elsewhere');

    /** PIPELINE with the app repository, its `lightPush` naming the build folder heavy unless `lightPush` is false. */
    function teamWith(lightPush: boolean): Readonly<Record<string, unknown>> {
      const app = { mainCheckout: MAIN_CHECKOUT, ...(lightPush ? { lightPush: { heavyPaths: ['tools/build/**'] } } : {}) };
      return { ...TEAM, delivery: { queue: { admission: 'pipeline' }, repos: { app } } };
    }

    /** Git with APP a worktree of the app repository, and ELSEWHERE one of another. */
    function appGit(): FakeMergeGit {
      const git = new FakeMergeGit();
      git.checkouts.set(APP, { top: APP, branch: 'feat/t1-cli', mainCheckout: MAIN_CHECKOUT, linked: true });
      git.checkouts.set(ELSEWHERE, { top: ELSEWHERE, branch: 'main', mainCheckout: ELSEWHERE, linked: false });
      return git;
    }

    /** What alpha's push held while it ran: the host's lock file, and its share. */
    async function pushed(git: FakeMergeGit, flags: readonly string[] = [], words: readonly string[] = PUSH, lightPush = true): Promise<{ lock: string | undefined; share: string | undefined; result: CliResult }> {
      const { kit, steps } = harness(teamWith(lightPush));
      let lock: string | undefined;
      let share: string | undefined;
      steps.ends(0, MINUTE).whileRunning(async () => {
        lock = kit.files.get(LOCK);
        share = kit.files.get(`${SHARED}/id-1.json`);
      });
      const result = await kit.run(['queue', '--session', 'alpha', '--what', 'send it', ...flags, '--', ...words], { steps, mergeGit: git });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      return { lock, share, result };
    }

    it('shares the host as a small step does, and keeps the run limit of a push', async () => {
      const { lock, share, result } = await pushed(appGit());
      assert.equal(lock, undefined, 'no lock file');
      assert.match(share ?? '', /"session":"alpha","purpose":"small: send it"/);
      assert.match(result.stdout.join('\n'), /running: send it \(killed after 45m\)/);
    });

    it('takes a --max-minutes past the limit of --small', async () => {
      const { share, result } = await pushed(appGit(), ['--max-minutes', '30']);
      assert.match(share ?? '', /"purpose":"small: send it"/);
      assert.match(result.stdout.join('\n'), /running: send it \(killed after 30m\)/);
    });

    for (const [name, change, flags, words, lightPush] of [
      ['one of its heavy paths changes', (git: FakeMergeGit) => { git.paths = ['src/app.ts', 'tools/build/run.ts']; }, [], PUSH, true],
      ['git cannot tell the changed paths', (git: FakeMergeGit) => { git.paths = undefined; }, [], PUSH, true],
      ['git finds no common commit with the default branch', (git: FakeMergeGit) => { git.mergeBaseIs = undefined; }, [], PUSH, true],
      ['-C names another repository', () => undefined, [], ['git', '-C', ELSEWHERE, 'push'], true],
      ['the line is a push it does not read', () => undefined, [], ['git', 'push', '--all'], true],
      ['--exclusive is given', () => undefined, ['--exclusive'], PUSH, true],
      ['the repository does not set the key', () => undefined, [], PUSH, false],
    ] as const) {
      it(`takes the whole host when ${name}`, async () => {
        const git = appGit();
        change(git);
        const { lock, share } = await pushed(git, flags, words, lightPush);
        assert.match(lock ?? '', /"session":"alpha","purpose":"heavy: send it"/, 'the step holds the lock file');
        assert.equal(share, undefined, 'and no share');
      });
    }
  });

  it('refuses a --kind merge step with --small as a usage error, before it waits or records anything (T7013)', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'land it', '--kind', 'merge', '--small', '--', 'npm', 'run', 'build'], { steps });
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /a --kind merge step moves a main branch, so it takes the whole host and --small shares it/);
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
  });
});

describe('teamrig queue --light (T7350)', () => {
  const LIGHT = ['queue', '--session', 'alpha', '--what', 'land it', '--kind', 'merge', '--light', '--', 'node', 'ship.ts', 'merge'];
  const AWAY = `${LOCK}.away/id-1.json`;

  it('runs at once while another step holds the whole host, holding nothing but its away record, which goes when it ends', async () => {
    const { kit, steps } = harness(PIPELINE);
    await kit.files.write(LOCK, heldBy());
    let whileRunning: unknown[] = [];
    steps.ends(0, 5 * MINUTE).whileRunning(async () => {
      const away: unknown = JSON.parse(kit.files.get(AWAY) ?? '{}');
      whileRunning = [kit.files.get(LOCK), isRecord(away) ? [away['session'], away['purpose'], away['pid'], away['whole'], away['heavy']] : away];
    });
    const result = await kit.run(LIGHT, { steps, sessionProcesses: otherRuns() });
    assert.deepEqual(result, {
      code: 0,
      stdout: [`2030-01-08 10:00:02 UTC ${LIGHT_TEXT}`, '2030-01-08 10:00:02 UTC running: land it (killed after 45m)', 'DONE exit 0'],
      stderr: [],
    });
    assert.deepEqual(whileRunning, [heldBy(), ['alpha', 'light: land it', 4242, true, true]], "the other step keeps the lock, and this one holds only its away record");
    assert.deepEqual([kit.files.get(AWAY), kit.files.get(LOCK)], [undefined, heldBy()], 'its away record goes as it ends');
  });

  for (const other of ['small', 'exclusive', 'pre-push']) {
    it(`refuses --light with --${other} as a usage error, before it waits or records anything`, async () => {
      const { kit, steps } = harness();
      const result = await kit.run(['queue', '--session', 'alpha', '--what', 'specs', '--light', `--${other}`, '--', 'npm', 'test'], { steps });
      assert.equal(result.code, EXIT.usage);
      assert.match(result.stderr.join('\n'), new RegExp(`--light runs holding nothing until its command steps back, and --${other} sizes what it holds`));
      assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER)], [[], undefined, undefined]);
    });
  }
});

describe('teamrig queue on a full host (T8427)', () => {
  const LAND = ['node', 'ship.ts', 'merge'];
  const light = (...words: readonly string[]): string[] => ['queue', '--session', 'alpha', '--what', 'land it', '--kind', 'merge', '--light', '--', ...words];

  /** A host whose CPU is full for a minute: then `during` runs, and it is idle. */
  class FullForAMinute extends FakeCpuCounters {
    private readonly until: number;
    private readonly during: () => Promise<void>;
    private held = true;

    constructor(kit: CliHarness, during: () => Promise<void> = async () => undefined) {
      super(kit.clock, 100);
      this.until = kit.clock.now() + MINUTE;
      this.during = during;
    }

    override times(): ReturnType<FakeCpuCounters['times']> {
      if (this.held && this.until <= this.nowMs()) {
        this.held = false;
        this.busy(0);
        void this.during();
      }
      return super.times();
    }
  }

  it('holds a light step until the host has room, saying why, then runs it', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(light(...LAND), { steps: steps.ends(0, MINUTE), cpu: new FullForAMinute(kit) });
    assert.equal(result.stdout[0], '2030-01-08 10:00:02 UTC waiting to start: host CPU 100% busy; nothing new starts over 95% (host.cpuMaxPct)');
    assert.deepEqual([result.code, steps.ran.length], [0, 1]);
  });

  it('refuses a light step once a freeze began while the CPU held it, before it runs', async () => {
    const { kit, steps } = harness();
    const freeze = (): Promise<void> => kit.files.write(PIPELINE_FREEZES, pipelineFreezes({ from: '2030-01-08T10:00:30.000Z' }));
    const result = await kit.run(light(...LAND), { steps, cpu: new FullForAMinute(kit, freeze) });
    assert.deepEqual([result.code, steps.ran], [EXIT.refused, []]);
    assert.deepEqual(await kit.files.list(`${LOCK}.away`), [], 'it leaves no record behind');
  });

  it("refuses a parked light step whose line a session's Bash guard refuses once the CPU let it go, though it passed before", async () => {
    const { kit, steps } = harness();
    const guard = (): Promise<void> => kit.files.write(CONFIG_PATH, JSON.stringify({ ...TEAM, pushGuard: { protectedBranches: ['main', 'feat'] } }));
    const argv = ['queue', '--detached-run', DETACHED_ID, '--session', 'alpha', '--what', 'push feat', '--light', '--', 'git', 'push', '--force', 'origin', 'feat'];
    const result = await kit.run(argv, { steps, cpu: new FullForAMinute(kit, guard) });
    assert.match(result.stdout.join('\n'), /waiting to start: host CPU 100% busy/);
    assert.match(result.stdout.at(-1) ?? '', /^REFUSED a teamrig guard refused its line: /);
    assert.deepEqual([result.code, steps.ran], [EXIT.refused, []]);
  });

  it('holds no command that brings a busy host down: withdraw, a freeze, an approval, an inbox line, a register change', async () => {
    const kit = new CliHarness(TEAM);
    const cpu = new FakeCpuCounters(kit.clock, 100);
    await kit.run(['add', '--title', 'Land it', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha'], { cpu });
    const commands = [
      ['set', 'T1', '--status', 'waiting', '--waits', 'approval:lead', '--note', 'head c0ffee1', '--session', 'alpha'],
      ['approve', 'T1', '--note', 'tests green', '--session', 'lead'],
      ['pipeline', 'freeze', '--session', 'lead', '--to', '12:00', '--reason', 'the host is full'],
      ['withdraw', '--session', 'alpha', '--all'],
      ['inbox', 'add', '--session', 'alpha', '--to', 'lead', '--text', 'the host is full'],
    ];
    for (const argv of commands) {
      const result = await kit.run(argv, { cpu });
      assert.doesNotMatch([...result.stdout, ...result.stderr].join('\n'), /cpuMaxPct|usage/, argv.join(' '));
      assert.equal(result.code, EXIT.ok, `${argv.join(' ')}: ${[...result.stdout, ...result.stderr].join(' | ')}`);
    }
    assert.deepEqual([cpu.reads, kit.clock.sleeps], [0, []]);
  });

  it("holds no audit, no release of a freeze and no agent's own stop", async () => {
    const kit = new CliHarness({ ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' } });
    const cpu = new FakeCpuCounters(kit.clock, 100);
    await kit.run(['add', '--title', 'Grant a read', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha'], { cpu });
    await kit.run(['pipeline', 'freeze', '--session', 'lead', '--to', '12:00', '--reason', 'the host is full'], { cpu });
    const commands = [
      ['audit', 'T1', '--verdict', 'Pass: read only, no secret', '--session', 'bravo'],
      ['pipeline', 'unfreeze', '--session', 'lead'],
      ['hook', 'stop'],
      ['close', 'alpha', '--session', 'lead'],
    ];
    for (const argv of commands) {
      const result = await kit.run(argv, { cpu, stdin: JSON.stringify({ session_id: 'tab-alpha', cwd: APP }) });
      assert.doesNotMatch([...result.stdout, ...result.stderr].join('\n'), /cpuMaxPct|usage/, argv.join(' '));
    }
    assert.deepEqual([cpu.reads, kit.clock.sleeps], [0, []]);
  });
});

describe('teamrig queue --pre-push', () => {
  const PRE_PUSH = ['queue', '--session', 'alpha', '--what', 'pre-push checks', '--pre-push', '--', 'npm', 'test'];
  const PASSES = join(GIT_DIR, 'teamrig', 'pre-push');
  const DECLINED = 'REFUSED push declined: its checks waited 3m for the host lock, long enough for its connection to close;';

  it('records the pass of checks run on a clean tree, which the next push of the tree reuses without the lock', async () => {
    const { kit, steps } = harness();
    const trees = new FakeTrees(cleanTree());
    steps.ends(0, MINUTE);
    const ran = [heavyShared('2030-01-08 10:00:04 UTC'), '2030-01-08 10:00:04 UTC running: pre-push checks (killed after 45m)', 'DONE exit 0'];
    assert.deepEqual(await kit.run(PRE_PUSH, { steps, trees }), { code: 0, stdout: ran, stderr: [] });
    assert.equal((await kit.files.list(PASSES)).length, 1);
    await kit.files.write(LOCK, heldBy());
    assert.deepEqual(await kit.run(PRE_PUSH, { steps, trees, sessionProcesses: otherRuns() }), {
      code: 0,
      stdout: ['2030-01-08 10:01:04 UTC pre-push checks passed on this tree (c0ffee1) at 2030-01-08 10:01 UTC: not run again', 'DONE exit 0'],
      stderr: [],
    });
    assert.deepEqual([steps.ran.length, ledgerOf(kit).length, kit.files.get(LOCK)], [1, 2, heldBy()], 'nothing ran or was recorded, and the lock stayed with its holder');
    assert.deepEqual(trees.looks, [APP, APP, APP], 'the tree before and after the checks, then before the next push');
  });

  it('reuses a pass from the queue cutoff on, since it runs nothing', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '09:30' } } });
    await recordPass(kit.files, cleanTree(), 'npm test', 'pre-push checks', Date.parse('2030-01-08T09:00:00Z'));
    const result = await kit.run(PRE_PUSH, { steps, trees: new FakeTrees(cleanTree()) });
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran], [0, 'DONE exit 0', []]);
  });

  it('runs checks with another command line again on the same tree', async () => {
    const { kit, steps } = harness();
    await recordPass(kit.files, cleanTree(), 'npm test', 'pre-push checks', Date.parse('2030-01-08T09:00:00Z'));
    const result = await kit.run([...PRE_PUSH.slice(0, -1), 'run', 'lint'], { steps, trees: new FakeTrees(cleanTree()) });
    assert.deepEqual([result.code, steps.ran.map((request) => request.command)], [0, ['npm run lint']]);
  });

  it('declines the push when its checks waited over a minute for the lock, and records their pass for the next push, with delivery.queue.admission serial', async () => {
    const { kit, steps } = harness(SERIAL);
    const trees = new FakeTrees(cleanTree());
    steps.ends(0, MINUTE);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:03:00.000Z'));
    const result = await kit.run(PRE_PUSH, { steps, trees, sessionProcesses: otherRuns() });
    assert.deepEqual(result, {
      code: 2,
      stdout: [
        '2030-01-08 10:00:00 UTC waiting for the host lock: po (heavy: build) since 2030-01-08 09:50 UTC',
        '2030-01-08 10:03:04 UTC running: pre-push checks (killed after 45m)',
        'DONE exit 0',
        `${DECLINED} push again: it reuses this pass`,
      ],
      stderr: [],
    });
    assert.equal(kit.files.get(LOCK), undefined, 'the lock is released');
    const again = await kit.run(PRE_PUSH, { steps, trees });
    assert.deepEqual([again.code, again.stdout.at(-1), steps.ran.length], [0, 'DONE exit 0', 1]);
  });

  it("lets the push go after a wait of a minute, the memory and CPU gates' reads counted in it", async () => {
    const { kit, steps } = harness();
    // The lock frees at 10:00:56 and each gate's reads take 2 s more: the push's connection is open through all of it.
    await kit.files.write(LOCK, heldBy('2030-01-08T10:00:56.000Z'));
    const result = await kit.run(PRE_PUSH, { steps, trees: new FakeTrees(cleanTree()), sessionProcesses: otherRuns() });
    assert.deepEqual([result.code, result.stdout.at(-1)], [0, 'DONE exit 0']);
  });

  for (const { label, trees, during, reason } of [
    { label: 'a tree with uncommitted changes', trees: new FakeTrees({ kind: 'changed' }), during: undefined, reason: 'the tree has uncommitted changes' },
    { label: 'a folder with no git commit', trees: new FakeTrees(), during: undefined, reason: 'this folder has no git commit to record it for' },
    { label: 'a tree that changed while the checks ran', trees: new FakeTrees(cleanTree()), during: cleanTree('ffff0000'), reason: 'the tree changed while they ran' },
  ]) {
    it(`records no pass for ${label}, and says so when it declines the push`, async () => {
      const { kit, steps } = harness();
      steps.whileRunning(async () => {
        trees.state = during ?? trees.state;
      });
      await kit.files.write(LOCK, heldBy('2030-01-08T10:03:00.000Z'));
      const result = await kit.run(PRE_PUSH, { steps, trees, sessionProcesses: otherRuns() });
      assert.deepEqual([result.code, result.stdout.at(-1)], [2, `${DECLINED} no pass was recorded, as ${reason}: commit, then push again`]);
      assert.deepEqual(await kit.files.list(PASSES), []);
    });
  }

  it('records no pass for checks that failed, which run again on the next push', async () => {
    const { kit, steps } = harness();
    const trees = new FakeTrees(cleanTree());
    steps.ends(1);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:03:00.000Z'));
    const result = await kit.run(PRE_PUSH, { steps, trees, sessionProcesses: otherRuns() });
    assert.deepEqual([result.code, result.stdout.at(-1)], [1, 'FAILED exit 1']);
    assert.deepEqual(await kit.files.list(PASSES), []);
    await kit.run(PRE_PUSH, { steps, trees });
    assert.equal(steps.ran.length, 2);
  });

  it("records the pass of checks run under a parent's lock", async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const result = await kit.run(PRE_PUSH, { steps, trees: new FakeTrees(cleanTree()), sessionProcesses: otherRuns(), env: { TEAMRIG_HOST_LOCK: 'other' } });
    assert.deepEqual([result.code, (await kit.files.list(PASSES)).length], [0, 1]);
  });

  it('reads no tree and records no pass without --pre-push', async () => {
    const { kit, steps } = harness();
    const trees = new FakeTrees(cleanTree());
    assert.equal((await kit.run(BUILD, { steps, trees })).code, 0);
    assert.deepEqual([trees.looks, await kit.files.list(PASSES)], [[], []]);
  });
});

/** The id `--detach` gives a run started at the harness clock's 10:00:00 UTC by the CLI's pid. */
const DETACHED_ID = '20300108-100000-4242';
const DETACHED_LOG = join(TEAM_HOME, 'state', 'deploys', 'detached', `${DETACHED_ID}.log`);
const DETACHED_RECORD = join(TEAM_HOME, 'state', 'deploys', 'detached', `${DETACHED_ID}.run.json`);
const ALPHA_INBOX = join(TEAM_HOME, 'state', 'inbox', 'alpha.md');
const ASKS = join(TEAM_HOME, 'state', 'wake-asks');
const DETACH_BUILD = ['queue', '--what', 'build api', '--max-minutes', '90', '--exclusive', '--detach', '--', 'npm', 'run', 'build'];
const DETACHED_BUILD = ['queue', '--detached-run', DETACHED_ID, '--session', 'alpha', '--what', 'build api', '--', 'npm', 'run', 'build'];
const DETACHED_DIR = join(TEAM_HOME, 'state', 'deploys', 'detached');
const DISPATCHER = ['/opt/teamrig/dist/cli/main.js', 'queue', '--dispatch'];

/** The id of a step parked after another run (`queue --after-run`, T7656). */
const FOLLOWER_ID = '20300108-100500-4343';

/** alpha's push parked to run after run `after`. */
function followerOf(after: string): ParkedStep {
  const argv = ['queue', '--detached-run', FOLLOWER_ID, '--session', 'alpha', '--what', 'push api', '--', 'git', 'push'];
  return { v: PARKED_AFTER_FORMAT, id: FOLLOWER_ID, team: 'app', session: 'alpha', what: 'push api', log: join(DETACHED_DIR, `${FOLLOWER_ID}.log`), argv, cwd: APP, env: {}, parkedAt: '2030-01-08T10:05:00.000Z', after };
}

/** A build of `session` parked as run `id`, waiting for no run. */
function buildOf(id: string, session: string): ParkedStep {
  return { v: PARKED_FORMAT, id, team: 'app', session, what: 'build api', log: join(DETACHED_DIR, `${id}.log`), argv: ['queue', '--detached-run', id], cwd: APP, env: {}, parkedAt: '2030-01-08T09:50:00.000Z' };
}

/** The parked step `id` (T4093), read back as the dispatcher would. */
function parkedOf(kit: CliHarness, id: string): ParkedStep | undefined {
  const text = kit.files.get(join(parkedDirOf(DETACHED_DIR), `${id}${PARKED_SUFFIX}`));
  return text === undefined ? undefined : parseParked(text);
}

/** The texts of the lines in alpha's inbox, without their stamps and senders. */
async function alphaLines(kit: CliHarness): Promise<string[]> {
  return ((await kit.files.read(ALPHA_INBOX)) ?? '').split('\n').flatMap((line) => {
    const text = /^- .+? alpha: (.*)$/.exec(line)?.[1];
    return text === undefined ? [] : [text];
  });
}

/** The texts of the wake asks waiting for alpha, each with its sender. */
async function alphaWakes(kit: CliHarness): Promise<string[]> {
  return (await new WakeAsks(kit.files, ASKS).read('alpha')).flatMap(({ ask }) => (ask === undefined ? [] : [`${ask.from}: ${ask.text}`]));
}

describe('teamrig queue --detach (T2227)', () => {
  it('parks the step as a queue --detached-run, its session resolved and its output in its log, starts the dispatcher and prints QUEUED at once (T4093)', async () => {
    const { kit, steps } = harness();
    const processes = new FakeProcesses();
    const result = await kit.run(DETACH_BUILD, { steps, processes, env: { TEAMRIG_SESSION: 'alpha', PATH: '/usr/bin', PROBE: 'yes', GH_TOKEN: 'secret-token' } });
    assert.deepEqual(result, {
      code: 0,
      stdout: [`QUEUED ${DETACHED_ID}: build api runs detached; log ${DETACHED_LOG}; alpha's inbox gets a line when it starts and when it ends`],
      stderr: [],
    });
    const parked = parkedOf(kit, DETACHED_ID);
    const argv = ['queue', '--detached-run', DETACHED_ID, '--session', 'alpha', '--what', 'build api', '--max-minutes', '90', '--exclusive', '--', 'npm', 'run', 'build'];
    assert.deepEqual(
      [parked?.argv, parked?.cwd, parked?.log, parked?.session, parked?.team, parked?.env],
      [argv, APP, DETACHED_LOG, 'alpha', 'app', { TEAMRIG_SESSION: 'alpha', PATH: '/usr/bin' }],
      'only allow-listed variables reach the disk: no credential, no variable of a name the list does not know',
    );
    assert.equal(parked?.env['TEAMRIG_HOME'], undefined, "the kit home is never parked: the dispatcher's own home stands for the step");
    const [hidden] = processes.hidden;
    assert.deepEqual([processes.hidden.length, hidden?.command, hidden?.args, hidden?.log, hidden?.env['GH_TOKEN']], [1, '/usr/bin/node', DISPATCHER, join(DETACHED_DIR, 'dispatcher.log'), 'secret-token'], 'the dispatcher gets them in memory');
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER), await alphaLines(kit)], [[], undefined, undefined, []], 'the caller waits for nothing and runs nothing');
  });

  it("runs the parked step under --dispatch, sampling the host lock's line into the team's delivery folder (T4266)", async () => {
    const { kit, steps } = harness();
    assert.equal((await kit.run(DETACH_BUILD, { steps, processes: new FakeProcesses(), env: { TEAMRIG_SESSION: 'alpha' } })).code, 0);
    assert.equal((await kit.run(['queue', '--dispatch'], { steps })).code, 0);
    const lines = (kit.files.get(join(TEAM_HOME, 'state', 'deploys', 'line-samples.jsonl')) ?? '').split('\n').filter((line) => line !== '');
    const samples = lines.map((line): unknown => JSON.parse(line)).filter(isLineSample);
    assert.deepEqual([steps.ran.length, samples.length > 0, samples.length], [1, true, lines.length], 'the step ran, and every stored line is a sample');
    // The step's own waits move the fake clock, so the run can span minutes: the contract is the pace, not a count.
    const gaps = samples.slice(1).map((sample, index) => Date.parse(sample.at) - Date.parse(samples[index]?.at ?? sample.at));
    assert.ok(gaps.every((gap) => gap >= LINE_SAMPLE_EVERY_MS), `samples sit at least a minute apart, got gaps ${gaps.join(', ')} ms`);
  });

  it("takes an adopted step's old ticket out of the host lock's line under --dispatch, though the older dispatcher runs on (T7971)", async () => {
    const { kit, steps } = harness();
    const older = { pid: 5100, version: '0.1.0', script: '/kit/versions/0.1.0/dist/cli/main.js' };
    const since = '2030-01-08T09:50:00.000Z';
    const waiting = { ...buildOf(DETACHED_ID, 'alpha'), argv: DETACHED_BUILD };
    const running = buildOf(FOLLOWER_ID, 'po');
    for (const step of [waiting, running]) {
      await writeClaim(kit.files, claimsDirOf(DETACHED_DIR), { v: CLAIM_FORMAT, ...older, claimedAt: since, step });
      const { id, team, session, what, log } = step;
      const record = { v: RUN_RECORD_FORMAT, command: 'queue', id, team, session, what, log, pid: older.pid, startedAt: since } as const;
      await kit.files.write(runRecordPathOf(DETACHED_DIR, id), formatRunRecord(step === running ? { ...record, runningAt: since } : record));
    }
    const ticket = join(`${LOCK}.queue`, `${String(Date.parse(since)).padStart(15, '0')}-old.json`);
    const request = { kind: 'build', class: 'Improvements', classPct: 0, needMb: 0, heavy: true, exclusive: false, run: DETACHED_ID };
    await kit.files.write(ticket, JSON.stringify({ id: 'old', pid: older.pid, session: 'alpha', purpose: 'heavy: build api', kit: older.version, arrivedAt: since, expiresAt: '2030-01-08T12:20:00.000Z', stopsOnWithdraw: true, request }));
    const sessionProcesses = new FakeSessionProcesses().add({ pid: older.pid, parentPid: 1, name: 'node', commandLine: `node ${older.script} queue --dispatch` });
    const seen: unknown[] = [];
    steps.whileRunning(async () => {
      seen.push([kit.files.get(ticket), sessionProcesses.alive(older.pid)]);
    });
    assert.equal((await kit.run(['queue', '--dispatch'], { steps, sessionProcesses })).code, 0);
    assert.deepEqual(seen, [[undefined, true]], 'the step ran once, its old ticket gone while the older dispatcher still lives');
  });

  it('runs a parked line holding || and ( ) on Windows exactly as written, as an attached step runs it (T4359)', async () => {
    const line = 'cd /d C:\\work && npm run build && (git diff --cached --quiet || git commit -s -q -F msg.txt)';
    const detach = ['queue', '--what', 'commit build', '--max-minutes', '90', '--detach', '--', line];
    const { kit, steps } = harness();
    assert.equal((await kit.run(detach, { steps, processes: new FakeProcesses(), env: { TEAMRIG_SESSION: 'alpha' }, platform: 'win32' })).code, 0);
    assert.deepEqual(parkedOf(kit, DETACHED_ID)?.argv.slice(-2), ['--', line], 'the line is parked as one word');
    assert.equal((await kit.run(['queue', '--dispatch'], { steps, platform: 'win32' })).code, 0);
    assert.deepEqual(
      steps.ran.map((request) => request.command),
      [line],
      'the shell gets the line itself, never a re-quoted copy whose ( ) and || cmd reads apart',
    );
  });

  it("parks the session variables a host lets a step keep and every host's mark of an agent's run, and no credential a host names", async () => {
    const { kit, steps } = harness();
    const host = hostNaming({ marks: ['AGENT_RUN'], identity: ['AGENT_SESSION'] }, {}, { session: ['AGENT_SOCKET', 'AGENT_TAB'], parked: ['AGENT_TAB', 'GH_TOKEN'], login: [] });
    const env = {
      TEAMRIG_SESSION: 'alpha',
      PATH: '/usr/bin',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_MESSAGING_TOKEN: 'secret-token',
      AGENT_RUN: '1',
      AGENT_TAB: 't-1',
      AGENT_SOCKET: '/run/agent',
      GH_TOKEN: 'secret-token',
    };
    assert.equal((await kit.run(DETACH_BUILD, { steps, processes: new FakeProcesses(), env, host })).code, 0);
    assert.deepEqual(parkedOf(kit, DETACHED_ID)?.env, {
      TEAMRIG_SESSION: 'alpha',
      PATH: '/usr/bin',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      AGENT_RUN: '1',
      AGENT_TAB: 't-1',
    });
  });

  it('records its step under its host lock ticket id, naming its run, so one id joins the lock, the ledger and the run (T3364)', async () => {
    const { kit, steps } = harness();
    const held: string[][] = [];
    steps.ends(0, MINUTE).whileRunning(async () => {
      held.push(await kit.files.list(SHARED));
    });
    assert.equal((await kit.run(DETACHED_BUILD, { steps })).code, 0);
    const ids = ledgerOf(kit).map((record) => (isRecord(record) ? [record['id'], record['run']] : []));
    assert.deepEqual([held, ids], [
      [['id-1.json']],
      [
        ['id-1', DETACHED_ID],
        ['id-1', DETACHED_ID],
      ],
    ]);
  });

  it('refuses under a pipeline freeze on its kind, starting nothing', async () => {
    const { kit, steps } = harness();
    await kit.files.write(PIPELINE_FREEZES, pipelineFreezes({ from: '2030-01-08T09:00:00.000Z' }));
    const processes = new FakeProcesses();
    const result = await kit.run(DETACH_BUILD, { steps, processes, env: { TEAMRIG_SESSION: 'alpha' } });
    assert.deepEqual(result, { code: 2, stdout: [`REFUSED ${FROZEN}`], stderr: [] });
    assert.deepEqual([processes.hidden, steps.ran], [[], []]);
  });

  it('refuses from the queue cutoff on, starting nothing', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '09:30' } } });
    const processes = new FakeProcesses();
    const result = await kit.run(DETACH_BUILD, { steps, processes, env: { TEAMRIG_SESSION: 'alpha' } });
    assert.deepEqual(result, { code: 2, stdout: ['REFUSED queue cutoff 09:30-00:00 UTC (now 10:00 UTC)'], stderr: [] });
    assert.deepEqual([processes.hidden, steps.ran], [[], []]);
  });

  for (const [label, outcome, why] of [
    ['could not start it', { kind: 'failed', error: 'spawn EPERM' }, 'spawn EPERM'],
    ['finds no Node.js', { kind: 'missing' }, '/usr/bin/node was not found'],
  ] as const) {
    it(`refuses, saying why, when it ${label}`, async () => {
      const { kit, steps } = harness();
      const processes = new FakeProcesses().onStart('/usr/bin/node', outcome);
      const result = await kit.run(DETACH_BUILD, { steps, processes, env: { TEAMRIG_SESSION: 'alpha' } });
      assert.deepEqual(result, { code: 2, stdout: [`REFUSED build api did not start detached: ${why}`], stderr: [] });
      assert.deepEqual([steps.ran, parkedOf(kit, DETACHED_ID)], [[], undefined], 'no step is left parked with no dispatcher');
    });
  }

  for (const [label, argv, message] of [
    ['--pre-push, whose push waits for its result', ['queue', '--session', 'alpha', '--what', 'checks', '--pre-push', '--detach', '--', 'npm', 'test'], /--detach returns before the step runs and --pre-push decides a push/],
    ['--detached-run, which only --detach sets', ['queue', '--session', 'alpha', '--what', 'checks', '--detached-run', DETACHED_ID, '--detach', '--', 'npm', 'test'], /--detached-run is set by --detach: give only --detach/],
    ['a --detached-run id --detach did not make', ['queue', '--session', 'alpha', '--what', 'checks', '--detached-run', 'mine', '--', 'npm', 'test'], /--detached-run is set by --detach: run the step with --detach/],
  ] as const) {
    it(`prints the usage for ${label}, starting nothing`, async () => {
      const { kit, steps } = harness();
      const processes = new FakeProcesses();
      const result = await kit.run(argv, { steps, processes });
      assert.equal(result.code, EXIT.usage);
      assert.match(result.stderr.join('\n'), message);
      assert.deepEqual([processes.hidden, steps.ran], [[], []]);
    });
  }

  it("prints the usage under a live parent lock, whose step waits for this one's result", async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const processes = new FakeProcesses();
    const result = await kit.run(['queue', '--what', 'pre-commit checks', '--detach', '--', 'npm', 'test'], { steps, processes, sessionProcesses: otherRuns(), env: { TEAMRIG_HOST_LOCK: 'other' } });
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--detach under a live host lock/);
    assert.deepEqual([processes.hidden, steps.ran, kit.files.get(LOCK)], [[], [], heldBy()]);
  });
});

describe('teamrig queue --detached-run (T2227)', () => {
  it('runs the step --detach started without watching a shell, telling its session when it starts and, waking it, when it ends', async () => {
    const { kit, steps } = harness();
    const processes = new FakeProcesses();
    assert.equal((await kit.run(DETACH_BUILD, { steps, processes, env: { TEAMRIG_SESSION: 'alpha' } })).code, 0);
    const hiddenArgs = parkedOf(kit, DETACHED_ID)?.argv ?? [];
    const starters = new FakeStarterWatch();
    steps.ends(0, MINUTE).whileRunning(async () => starters.end());
    const result = await kit.run(hiddenArgs, { steps, starters });
    assert.deepEqual(result, { code: 0, stdout: [`# folder: ${APP}\n# git: none, it ran outside a git repository`, `2030-01-08 10:00:00 UTC detached run ${DETACHED_ID}: runs inside the queue dispatcher (pid 4242), which every session's steps share: do not stop that process; to drop this step while it waits: teamrig withdraw --session alpha --what ${DETACHED_ID}`, '2030-01-08 10:00:04 UTC running: build api (killed after 1h30m)', 'DONE exit 0'], stderr: [] });
    assert.deepEqual([steps.ran[0]?.stop?.aborted, starters.openWatches], [false, 0], 'the shell that ran --detach ended long ago: it stops nothing');
    assert.deepEqual(await alphaLines(kit), [`queue ${DETACHED_ID} started: build api; log ${DETACHED_LOG}`, `queue ${DETACHED_ID} ended: build api: DONE exit 0; log ${DETACHED_LOG}`]);
    assert.deepEqual(await alphaWakes(kit), [`alpha: queue ${DETACHED_ID} ended: build api: DONE exit 0; log ${DETACHED_LOG}`], 'only the end wakes it');
    assert.equal(ledgerOf(kit).length, 2, "its start and end are recorded as any step's");
  });

  it('is dropped while it waits by the withdraw its log names, which stops no other step (T7088)', async () => {
    const { kit, steps } = harness();
    await kit.files.write(LOCK, heldBy());
    const listed: (readonly string[])[] = [];
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      if (listed.length === 0) {
        listed.push((await kit.run(['withdraw', '--session', 'alpha'], { sessionProcesses: bothRun() })).stdout);
        listed.push((await kit.run(['withdraw', '--session', 'alpha', '--what', DETACHED_ID], { sessionProcesses: bothRun() })).stdout);
      }
    };
    const result = await kit.run(DETACHED_BUILD, { steps, sleep, sessionProcesses: bothRun() });
    assert.ok(result.stdout.some((line) => line.endsWith(`teamrig withdraw --session alpha --what ${DETACHED_ID}`)), result.stdout.join('\n'));
    assert.equal(listed[0]?.[0], `WAITING heavy: build api, waiting since 2030-01-08 10:00 UTC (detached run ${DETACHED_ID})`);
    assert.deepEqual(listed[1], ['WITHDRAWN heavy: build api, waiting since 2030-01-08 10:00 UTC: it stops at its next look']);
    assert.deepEqual([result.code, steps.ran, kit.files.get(LOCK)], [EXIT.refused, [], heldBy()]);
  });

  it('starts its log with the tree it was started on, says one that changed while it waited, and records the tree it ran on (#708)', async () => {
    const { kit, steps } = harness();
    const trees = new FakeTrees();
    const clean: RunTree = { kind: 'git', top: '/work', head: 'c0ffee12345', dirty: false };
    const looks: RunTree[] = [clean, { ...clean, dirty: true }];
    trees.ranIn = (dir) => {
      trees.ranLooks.push(dir);
      return looks.shift() ?? clean;
    };
    const result = await kit.run(DETACHED_BUILD, { steps: steps.ends(0), trees });
    const changed = '2030-01-08 10:00:04 UTC the tree changed while it waited; it runs on /work at c0ffee12345, with uncommitted changes';
    assert.equal(result.stdout[0], `# folder: ${APP}\n# git: /work at c0ffee12345, clean`);
    assert.deepEqual(result.stdout.slice(-3), [changed, '2030-01-08 10:00:04 UTC running: build api (killed after 45m)', 'DONE exit 0']);
    assert.deepEqual(trees.ranLooks, [APP, APP], 'once as it starts, once as its step starts');
    const start = parseQueuedStep(ledgerOf(kit)[0]);
    assert.deepEqual([start?.cwd, start?.gitTop, start?.head, start?.dirty], [APP, '/work', 'c0ffee12345', true]);
  });

  it("names and records the folder a one-word line's leading cd moves to, not the one it was queued from (T5550)", async () => {
    const { kit, steps } = harness();
    const trees = new FakeTrees();
    trees.ran = { kind: 'git', top: '/wt', head: 'c0ffee12345', dirty: false };
    const moving = [...DETACHED_BUILD.slice(0, DETACHED_BUILD.indexOf('--') + 1), 'cd /wt && npm run build'];
    const result = await kit.run(moving, { steps: steps.ends(0), trees, platform: 'linux' });
    assert.equal(result.stdout[0], '# folder: /wt\n# git: /wt at c0ffee12345, clean');
    assert.deepEqual(trees.ranLooks, ['/wt', '/wt'], 'the start and the step both read the tree moved to');
    const start = parseQueuedStep(ledgerOf(kit)[0]);
    assert.deepEqual([start?.cwd, start?.gitTop], ['/wt', '/wt']);
  });

  it('names its run on its ticket, for a reader of the line to find its log where one dispatcher runs many steps (T3364)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1, admission: 'pipeline' }, wait: { pollSeconds: 30 } } });
    const runs: unknown[] = [];
    const sleep = async (ms: number): Promise<void> => {
      for (const request of await lineRequests(kit.files, LOCK)) {
        runs.push(isRecord(request) ? request['run'] : undefined);
      }
      await kit.clock.sleep(ms);
    };
    const result = await kit.run(DETACHED_BUILD, { steps, memory: new FakeHostMemory(5000), sleep });
    assert.equal(result.code, 2, 'host memory stays short past the wait');
    assert.deepEqual([runs.length > 0, runs.filter((run) => run !== DETACHED_ID)], [true, []]);
  });

  it("says nothing more of an unchanged tree, and a step that runs in the caller's shell prints no header", async () => {
    const { kit, steps } = harness();
    const trees = new FakeTrees();
    trees.ran = { kind: 'git', top: '/work', head: 'c0ffee12345', dirty: false };
    const detached = await kit.run(DETACHED_BUILD, { steps: steps.ends(0), trees });
    assert.equal(detached.stdout.filter((line) => line.includes('tree changed')).length, 0);
    const shell = await kit.run(BUILD, { steps: steps.ends(0), trees });
    assert.ok(!shell.stdout.some((line) => line.startsWith('# ')));
    assert.equal(parseQueuedStep(ledgerOf(kit).at(-1))?.head, 'c0ffee12345', "a step in the caller's shell records its tree too");
  });

  it('keeps its end record before its run record goes, for a step queued after it to read (T7656)', async () => {
    const { kit, steps } = harness();
    assert.equal((await kit.run(DETACHED_BUILD, { steps: steps.ends(0) })).code, 0);
    assert.deepEqual([await readRunEnd(kit.files, DETACHED_DIR, DETACHED_ID), kit.files.get(DETACHED_RECORD)], [
      { v: RUN_END_FORMAT, id: DETACHED_ID, session: 'alpha', last: 'DONE exit 0', endedAt: '2030-01-08T10:00:04.000Z' },
      undefined,
    ]);
  });

  it('runs its step as before when it still holds its claim (--claimed), and lets the claim go (T7748)', async () => {
    const { kit, steps } = harness();
    const claim = claimPathOf(claimsDirOf(DETACHED_DIR), DETACHED_ID, 4242);
    await kit.files.write(claim, '{}\n');
    const result = await kit.run([...DETACHED_BUILD.slice(0, 3), '--claimed', ...DETACHED_BUILD.slice(3)], { steps: steps.ends(0) });
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran.length, kit.files.get(claim)], [0, 'DONE exit 0', 1, undefined]);
    assert.equal(ledgerOf(kit).length, 2);
  });

  it('runs nothing and reports nothing once a newer dispatcher adopted its step, whose run record its adopter keeps (T7748)', async () => {
    const { kit, steps } = harness();
    const result = await kit.run([...DETACHED_BUILD.slice(0, 3), '--claimed', ...DETACHED_BUILD.slice(3)], { steps: steps.ends(0) });
    assert.notEqual(result.code, 0);
    assert.match([...result.stdout, ...result.stderr].join('\n'), /its step was adopted by a newer dispatcher, which runs it under the same id/);
    assert.deepEqual([steps.ran, ledgerOf(kit), await alphaLines(kit), await alphaWakes(kit), await readRunEnd(kit.files, DETACHED_DIR, DETACHED_ID)], [[], [], [], [], undefined]);
    assert.notEqual(kit.files.get(DETACHED_RECORD), undefined, 'the record names the run its adopter runs');
  });

  it('wakes no one when it passes and a step queued after it runs next, naming that step (T7656)', async () => {
    const { kit, steps } = harness();
    await park(kit.files, parkedDirOf(DETACHED_DIR), followerOf(DETACHED_ID));
    assert.equal((await kit.run(DETACHED_BUILD, { steps: steps.ends(0) })).code, 0);
    const ended = `queue ${DETACHED_ID} ended: build api: DONE exit 0; next: ${FOLLOWER_ID} runs now; log ${DETACHED_LOG}`;
    assert.deepEqual([(await alphaLines(kit)).at(-1), await alphaWakes(kit)], [ended, []]);
  });

  it('wakes its session when it fails, saying the step queued after it will not run (T7656)', async () => {
    const { kit, steps } = harness();
    await park(kit.files, parkedDirOf(DETACHED_DIR), followerOf(DETACHED_ID));
    assert.equal((await kit.run(DETACHED_BUILD, { steps: steps.ends(3) })).code, 1);
    assert.deepEqual(await alphaWakes(kit), [`alpha: queue ${DETACHED_ID} ended: build api: FAILED exit 3; ${FOLLOWER_ID}, queued after it, will not run; log ${DETACHED_LOG}`]);
  });

  it('wakes its session as before when the step after it follows another run', async () => {
    const { kit, steps } = harness();
    await park(kit.files, parkedDirOf(DETACHED_DIR), followerOf('20300108-095000-1111'));
    assert.equal((await kit.run(DETACHED_BUILD, { steps: steps.ends(0) })).code, 0);
    assert.deepEqual(await alphaWakes(kit), [`alpha: queue ${DETACHED_ID} ended: build api: DONE exit 0; log ${DETACHED_LOG}`]);
  });

  it('queues a step after a run of its session, parked to wait for it, and refuses a run no folder knows or of another session (T7656)', async () => {
    const { kit, steps } = harness();
    const before = '20300108-095000-1111';
    const push = ['queue', '--what', 'push api', '--after-run', before, '--detach', '--', 'git', 'push'];
    const env = { TEAMRIG_SESSION: 'alpha' };
    const unknown = await kit.run(push, { steps, env });
    await park(kit.files, parkedDirOf(DETACHED_DIR), buildOf(before, 'beta'));
    const others = await kit.run(push, { steps, env });
    await park(kit.files, parkedDirOf(DETACHED_DIR), buildOf(before, 'alpha'));
    const queued = await kit.run(push, { steps, env, processes: new FakeProcesses() });
    assert.deepEqual(
      [unknown.code, others.code, queued.code, queued.stdout],
      [EXIT.usage, EXIT.usage, EXIT.ok, [`QUEUED ${DETACHED_ID}: push api runs detached once ${before} passes; log ${DETACHED_LOG}; alpha's inbox gets a line when it starts and when it ends`]],
    );
    assert.match(unknown.stderr.join('\n'), /--after-run 20300108-095000-1111: no detached run has that id/);
    assert.match(others.stderr.join('\n'), /that run is beta's/);
    const parked = parkedOf(kit, DETACHED_ID);
    assert.deepEqual([parked?.v, parked?.after, parked?.argv.includes('--after-run')], [PARKED_AFTER_FORMAT, before, true]);
  });

  it('does not run a step queued after a run that failed or left no end, keeping its own NOT RUN end and waking no one (T7656)', async () => {
    for (const last of ['FAILED exit 3', undefined]) {
      const { kit, steps } = harness();
      const before = '20300108-095000-1111';
      if (last !== undefined) {
        await keepRunEnd(kit.files, DETACHED_DIR, { v: RUN_END_FORMAT, id: before, session: 'alpha', last, endedAt: '2030-01-08T09:55:00.000Z' });
      }
      const result = await kit.run([...DETACHED_BUILD.slice(0, -4), '--after-run', before, '--', 'npm', 'run', 'build'], { steps });
      const why = last === undefined ? `${before} ended with no end recorded` : `${before} ended ${last}`;
      assert.deepEqual([result.code, steps.ran.length, await alphaWakes(kit), await alphaLines(kit)], [EXIT.failed, 0, [], [`queue ${DETACHED_ID} not run: build api: ${why}; log ${DETACHED_LOG}`]]);
      assert.equal((await readRunEnd(kit.files, DETACHED_DIR, DETACHED_ID))?.last, `NOT RUN: ${why}`, 'a step queued after this one drops too');
    }
  });

  it('runs a step queued after a run that passed (T7656)', async () => {
    const { kit, steps } = harness();
    const before = '20300108-095000-1111';
    await keepRunEnd(kit.files, DETACHED_DIR, { v: RUN_END_FORMAT, id: before, session: 'alpha', last: 'DONE exit 0', endedAt: '2030-01-08T09:55:00.000Z' });
    const result = await kit.run([...DETACHED_BUILD.slice(0, -4), '--after-run', before, '--', 'npm', 'run', 'build'], { steps: steps.ends(0) });
    assert.deepEqual([result.code, result.stdout.at(-1)], [EXIT.ok, 'DONE exit 0']);
  });

  it('tells its session of a failed step with its exit code', async () => {
    const { kit, steps } = harness();
    const result = await kit.run(DETACHED_BUILD, { steps: steps.ends(3) });
    assert.deepEqual([result.code, result.stdout.at(-1)], [1, 'FAILED exit 3']);
    assert.deepEqual(await alphaWakes(kit), [`alpha: queue ${DETACHED_ID} ended: build api: FAILED exit 3; log ${DETACHED_LOG}`]);
  });

  it('tells its session, waking it, when its step is refused after its wait, with no start line', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.write(...waiterAhead(LOCK));
    const result = await kit.run(DETACHED_BUILD, { steps, sessionProcesses: otherRuns() });
    const refusal = 'REFUSED host lock still held by po (heavy: build), next in line, waiting since 2030-01-08 09:50 UTC';
    assert.deepEqual([result.code, result.stdout.at(-1)], [2, refusal]);
    const ended = `queue ${DETACHED_ID} ended: build api: ${refusal}; log ${DETACHED_LOG}`;
    assert.deepEqual([await alphaLines(kit), await alphaWakes(kit), steps.ran], [[ended], [`alpha: ${ended}`], []]);
    assert.equal(kit.files.get(DETACHED_RECORD), undefined, 'a refused run ends its record too');
  });

  /** Runs alpha's detached build behind a waiting step, withdrawing it with `teamrig withdraw` at its first wait. */
  async function withdrawnBuild(kit: CliHarness, steps: FakeSteps, argv: readonly string[] = DETACHED_BUILD): Promise<CliResult> {
    await kit.files.write(...waiterAhead(LOCK));
    let withdrew: CliResult | undefined;
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      withdrew ??= await kit.run(['withdraw', '--all'], { env: { TEAMRIG_SESSION: 'alpha' }, sessionProcesses: bothRun() });
    };
    const result = await kit.run(argv, { steps, sessionProcesses: bothRun(), sleep });
    assert.match(withdrew?.stdout.join('\n') ?? '', /^WITHDRAWN heavy: build api/);
    return result;
  }

  const WITHDRAWN_LAST = "REFUSED withdrawn from the host lock's line (teamrig withdraw): build api did not run";

  it('tells its session, waking no one, when its session withdrew it from the line (T7861)', async () => {
    const { kit, steps } = harness();
    const result = await withdrawnBuild(kit, steps);
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran], [EXIT.refused, WITHDRAWN_LAST, []]);
    assert.deepEqual([await alphaLines(kit), await alphaWakes(kit)], [[`queue ${DETACHED_ID} ended: build api: ${WITHDRAWN_LAST}; log ${DETACHED_LOG}`], []]);
    assert.equal((await readRunEnd(kit.files, DETACHED_DIR, DETACHED_ID))?.last, WITHDRAWN_LAST, 'a step queued after it drops too');
    assert.equal(kit.files.get(DETACHED_RECORD), undefined, 'a withdrawn run ends its record too');
  });

  it('wakes its session when a withdrawn step has one queued after it, naming the step that will not run (T7861)', async () => {
    const { kit, steps } = harness();
    await park(kit.files, parkedDirOf(DETACHED_DIR), followerOf(DETACHED_ID));
    await withdrawnBuild(kit, steps);
    assert.deepEqual(await alphaWakes(kit), [`alpha: queue ${DETACHED_ID} ended: build api: ${WITHDRAWN_LAST}; ${FOLLOWER_ID}, queued after it, will not run; log ${DETACHED_LOG}`]);
  });

  it('wakes no one for a withdrawn quiet step, even with one queued after it, which its line names (T7861)', async () => {
    const { kit, steps } = harness();
    await park(kit.files, parkedDirOf(DETACHED_DIR), followerOf(DETACHED_ID));
    await withdrawnBuild(kit, steps, [...DETACHED_BUILD.slice(0, -4), '--quiet', '--', 'npm', 'run', 'build']);
    assert.deepEqual([await alphaLines(kit), await alphaWakes(kit)], [[`queue ${DETACHED_ID} ended: build api: ${WITHDRAWN_LAST}; ${FOLLOWER_ID}, queued after it, will not run; log ${DETACHED_LOG}`], []]);
  });

  for (const [label, words] of [
    ['as words', ['git', 'push', '--force', 'origin', 'main']],
    ['as one line its shell reads', ['git push --force origin main']],
  ] as const) {
    it(`refuses a parked line a session's Bash guard refuses, ${label}, before it waits, recording why and waking its session (T4265)`, async () => {
      const { kit, steps } = harness();
      const result = await kit.run(['queue', '--detached-run', DETACHED_ID, '--session', 'alpha', '--what', 'push main', '--', ...words], { steps });
      const last = result.stdout.at(-1) ?? '';
      assert.equal(result.code, EXIT.refused);
      assert.match(last, /^REFUSED a teamrig guard refused its line: Force-pushing, mirroring or deleting a protected branch \(main, master\) is refused/);
      assert.deepEqual([steps.ran, kit.files.get(LOCK)], [[], undefined], 'it neither ran nor took a share of the host');
      const [record, ...more] = ledgerOf(kit);
      assert.ok(isRecord(record));
      assert.deepEqual([more, record['outcome'], record['what'], record['session'], record['reason']], [[], 'refused', 'push main', 'alpha', last.slice('REFUSED '.length)]);
      assert.deepEqual(await alphaWakes(kit), [`alpha: queue ${DETACHED_ID} ended: push main: ${last}; log ${DETACHED_LOG}`]);
    });
  }

  it("binds its guard check to no session, so the lead's push to main that a parked file names is refused (T4265)", async () => {
    const { kit, steps } = harness({ ...TEAM, pushGuard: { pushToProtected: 'lead' } });
    const argv = ['queue', '--detached-run', DETACHED_ID, '--session', 'lead', '--what', 'push main', '--', 'git', 'push', 'origin', 'main'];
    const result = await kit.run(argv, { steps, env: { TEAMRIG_SESSION: 'lead' } });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.at(-1) ?? '', /^REFUSED a teamrig guard refused its line: .*this tab is not bound to a session of the team/);
    assert.deepEqual(steps.ran, []);
  });

  it('keeps its run record from its start, marked running with its ledger step once its step runs, and removes it before its end line (T2742, T2942)', async () => {
    const { kit, steps } = harness();
    const seen: unknown[] = [];
    steps.ends(0, MINUTE).whileRunning(async () => {
      seen.push(JSON.parse(kit.files.get(DETACHED_RECORD) ?? 'null'));
    });
    assert.equal((await kit.run(DETACHED_BUILD, { steps })).code, 0);
    const step = { ledger: LEDGER, start: ledgerOf(kit)[0] };
    assert.deepEqual(seen, [{ v: 3, command: 'queue', id: DETACHED_ID, team: 'app', session: 'alpha', what: 'build api', log: DETACHED_LOG, pid: 4242, startedAt: '2030-01-08T10:00:00.000Z', runningAt: '2030-01-08T10:00:04.000Z', step }]);
    assert.equal(kit.files.get(DETACHED_RECORD), undefined);
    assert.equal((await kit.run(['start'], { env: { TEAMRIG_SESSION: 'bravo' } })).code, 0);
    assert.equal((await alphaWakes(kit)).length, 1, 'a sweep after its own end tells nothing more');
  });

  it('runs on when its record cannot be written, saying so in its log', async () => {
    const { kit, steps } = harness();
    const files = new FaultyFiles(kit.files).fail('write', DETACHED_RECORD, systemError('EACCES', 'EACCES: permission denied'));
    const result = await kit.run(DETACHED_BUILD, { steps: steps.ends(0), files });
    const unwritten = (at: string): string => `2030-01-08 ${at} UTC its run record was not written, so a death of this run goes untold: EACCES: permission denied`;
    assert.deepEqual([result.code, result.stdout.filter((line) => line.includes('run record'))], [0, [unwritten('10:00:00'), unwritten('10:00:04'), unwritten('10:00:04')]], 'at its start, when its step runs and when its ledger step opens (T2942)');
  });
});

describe('teamrig queue --detach --quiet', () => {
  const ENV = { TEAMRIG_SESSION: 'alpha' };
  const BEFORE = '20300108-095000-1111';
  const DETACH_QUIET = ['queue', '--what', 'build api', '--detach', '--quiet', '--', 'npm', 'run', 'build'];
  const QUIET_BUILD = [...DETACHED_BUILD.slice(0, -4), '--quiet', '--', 'npm', 'run', 'build'];

  /** What alpha has of a run: its inbox lines and its wakes. */
  async function heard(kit: CliHarness): Promise<{ lines: string[]; wakes: string[] }> {
    return { lines: await alphaLines(kit), wakes: await alphaWakes(kit) };
  }

  /** The end record of run `BEFORE`, which failed, quiet or loud. */
  async function failedBefore(kit: CliHarness, quiet: boolean): Promise<void> {
    const end = { v: quiet ? 2 : 1, id: BEFORE, session: 'alpha', last: 'FAILED exit 3', endedAt: '2030-01-08T09:55:00.000Z', ...(quiet ? { quiet } : {}) };
    await kit.files.write(runEndPathOf(DETACHED_DIR, BEFORE), JSON.stringify(end));
  }

  it('parks the step in the format an older teamrig leaves alone, starts the dispatcher and prints nothing', async () => {
    const { kit, steps } = harness();
    const processes = new FakeProcesses();
    assert.deepEqual(await kit.run(DETACH_QUIET, { steps, processes, env: ENV }), { code: 0, stdout: [], stderr: [] });
    const parked: unknown = JSON.parse(kit.files.get(join(parkedDirOf(DETACHED_DIR), `${DETACHED_ID}${PARKED_SUFFIX}`)) ?? 'null');
    assert.ok(isRecord(parked));
    assert.deepEqual([parked['v'], parked['quiet'], parked['argv'], parked['after']], [3, true, QUIET_BUILD, undefined]);
    assert.deepEqual([processes.hidden.length, steps.ran], [1, []]);
  });

  it('parks a quiet step queued after a run in that same format', async () => {
    const { kit, steps } = harness();
    await park(kit.files, parkedDirOf(DETACHED_DIR), buildOf(BEFORE, 'alpha'));
    const result = await kit.run(['queue', '--what', 'push api', '--after-run', BEFORE, '--detach', '--quiet', '--', 'git', 'push'], { steps, processes: new FakeProcesses(), env: ENV });
    assert.deepEqual(result, { code: 0, stdout: [], stderr: [] });
    assert.deepEqual([parkedOf(kit, DETACHED_ID)?.v, parkedOf(kit, DETACHED_ID)?.after], [3, BEFORE]);
  });

  it('is a usage error without --detach, as the shell that waits for the step prints its end', async () => {
    const { kit, steps } = harness();
    const result = await kit.run([...BUILD.slice(0, -4), '--quiet', '--', 'npm', 'run', 'build'], { steps });
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--quiet .*give it with --detach/);
    assert.deepEqual(steps.ran, []);
  });

  it('leaves nothing in the inbox when the parked step runs and passes, its record and its log kept as any run', async () => {
    const { kit, steps } = harness();
    assert.equal((await kit.run(DETACH_QUIET, { steps, processes: new FakeProcesses(), env: ENV })).code, 0);
    const records: unknown[] = [];
    steps.ends(0, MINUTE).whileRunning(async () => {
      records.push(JSON.parse(kit.files.get(DETACHED_RECORD) ?? 'null'));
    });
    assert.equal((await kit.run(['queue', '--dispatch'], { steps })).code, 0);
    assert.deepEqual([steps.ran.length, await heard(kit)], [1, { lines: [], wakes: [] }]);
    const [record] = records;
    assert.ok(isRecord(record));
    assert.deepEqual([record['v'], record['quiet'], typeof record['runningAt'], isRecord(record['step'])], [4, true, 'string', true]);
    assert.match(kit.files.get(DETACHED_LOG) ?? '', /DONE exit 0\n$/);
    const end = await readRunEnd(kit.files, DETACHED_DIR, DETACHED_ID);
    assert.deepEqual([kit.files.get(DETACHED_RECORD), end?.v, end?.last], [undefined, 2, 'DONE exit 0']);
  });

  for (const [label, end, last] of [
    ['fails', { kind: 'exited', code: 3 }, 'FAILED exit 3'],
    ['is killed at its limit', { kind: 'timedOut' }, 'TIMED OUT killed, recorded as exit 124'],
  ] as const) {
    it(`leaves one line and no wake when its step ${label}`, async () => {
      const { kit, steps } = harness();
      assert.equal((await kit.run(QUIET_BUILD, { steps: steps.ends(end) })).code, 1);
      assert.deepEqual(await heard(kit), { lines: [`queue ${DETACHED_ID} ended: build api: ${last}; log ${DETACHED_LOG}`], wakes: [] });
    });
  }

  it('leaves one line and no wake when a guard refuses its line', async () => {
    const { kit, steps } = harness();
    const result = await kit.run([...QUIET_BUILD.slice(0, -3), 'git', 'push', '--force', 'origin', 'main'], { steps });
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual([steps.ran, await heard(kit)], [[], { lines: [`queue ${DETACHED_ID} ended: build api: ${result.stdout.at(-1)}; log ${DETACHED_LOG}`], wakes: [] }]);
  });

  for (const [label, withdrawn, refusal] of [
    ['wait for the lock is refused', false, /^REFUSED host lock still held/],
    ['step is withdrawn', true, /^REFUSED withdrawn from the host lock's line/],
  ] as const) {
    it(`leaves one line and no wake when its ${label}`, async () => {
      const { kit, steps } = harness({ ...TEAM, delivery: { queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
      const [ahead, ticket] = waiterAhead(LOCK);
      await kit.files.write(ahead, ticket);
      const queue = `${LOCK}.queue`;
      const sleep = async (ms: number): Promise<void> => {
        await kit.clock.sleep(ms);
        const own = withdrawn ? (await kit.files.list(queue)).map((name) => join(queue, name)).filter((path) => path !== ahead) : [];
        for (const path of own) {
          await kit.files.remove(path);
        }
      };
      const result = await kit.run(QUIET_BUILD, { steps, sessionProcesses: otherRuns(), sleep });
      const last = result.stdout.at(-1) ?? '';
      assert.match(last, refusal);
      assert.deepEqual([steps.ran, await heard(kit)], [[], { lines: [`queue ${DETACHED_ID} ended: build api: ${last}; log ${DETACHED_LOG}`], wakes: [] }]);
    });
  }

  it('names the step after it that will not run when it fails, and leaves nothing when it passes', async () => {
    for (const [code, lines] of [[3, [`queue ${DETACHED_ID} ended: build api: FAILED exit 3; ${FOLLOWER_ID}, queued after it, will not run; log ${DETACHED_LOG}`]], [0, []]] as const) {
      const { kit, steps } = harness();
      await park(kit.files, parkedDirOf(DETACHED_DIR), followerOf(DETACHED_ID));
      await kit.run(QUIET_BUILD, { steps: steps.ends(code) });
      assert.deepEqual(await heard(kit), { lines, wakes: [] });
    }
  });

  it('is named by the loud run before it, whose pass wakes the session once, as the quiet step will wake no one', async () => {
    const { kit, steps } = harness();
    await park(kit.files, parkedDirOf(DETACHED_DIR), { ...followerOf(DETACHED_ID), v: 3, quiet: true });
    assert.equal((await kit.run(DETACHED_BUILD, { steps: steps.ends(0) })).code, 0);
    const ended = `queue ${DETACHED_ID} ended: build api: DONE exit 0; next: ${FOLLOWER_ID} runs now; log ${DETACHED_LOG}`;
    const { lines, wakes } = await heard(kit);
    assert.deepEqual([lines.length, lines.at(-1), wakes], [2, ended, [`alpha: ${ended}`]]);
  });

  it('wakes the session of a loud step not run after a quiet run failed, once; a quiet step, or one after a loud run, wakes no one', async () => {
    const text = `queue ${DETACHED_ID} not run: build api: ${BEFORE} ended FAILED exit 3; log ${DETACHED_LOG}`;
    for (const [quietBefore, quiet, wakes] of [[true, false, [`alpha: ${text}`]], [false, false, []], [true, true, []], [false, true, []]] as const) {
      const { kit, steps } = harness();
      await failedBefore(kit, quietBefore);
      const argv = [...DETACHED_BUILD.slice(0, -4), '--after-run', BEFORE, ...(quiet ? ['--quiet'] : []), '--', 'npm', 'run', 'build'];
      assert.equal((await kit.run(argv, { steps })).code, EXIT.failed);
      assert.deepEqual([steps.ran, await heard(kit)], [[], { lines: [text], wakes }], `after a ${quietBefore ? 'quiet' : 'loud'} run, itself ${quiet ? 'quiet' : 'loud'}`);
    }
  });
});

describe('teamrig queue hands a waiting step over when its shell ended under a live tab (T2304)', () => {
  const HANDED_ID = '20300108-100002-4242';
  const HANDED_LOG = join(TEAM_HOME, 'state', 'deploys', 'detached', `${HANDED_ID}.log`);
  const ARRIVED = String(Date.parse('2030-01-08T10:00:00.000Z'));
  const HANDED = `queue ${HANDED_ID} kept build api's place in line: its launching shell ended (bash.exe 4100) while it waited, so it runs on detached; do not run it again; log ${HANDED_LOG}; teamrig withdraw --session alpha --what "build api" stops it`;
  const GIT_STARTER = { pid: 4200, parentPid: SHELL.pid, name: 'git.exe', commandLine: 'git commit' };
  const STOPPED = "STOPPED before the host lock was free: nothing ran; re-run the same command in the background with no human's OK, unless you or the human stopped it on purpose";

  /** Runs `argv` with the lock held until `ending` ends one of `starters` at the first look again. */
  async function waitUntilEnded(argv: readonly string[], starters: FakeStarterWatch, ending: typeof SHELL, extra: { readonly processes?: FakeProcesses; readonly trees?: FakeTrees } = {}): Promise<{ kit: CliHarness; steps: FakeSteps; processes: FakeProcesses; result: CliResult }> {
    const { kit, steps } = harness({ ...TEAM, delivery: { wait: { pollSeconds: 30 } } });
    await kit.files.write(LOCK, heldBy());
    const processes = extra.processes ?? new FakeProcesses();
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      starters.end(ending);
    };
    const result = await kit.run(argv, { steps, starters, sleep, processes, sessionProcesses: otherRuns(), ...(extra.trees === undefined ? {} : { trees: extra.trees }) });
    return { kit, steps, processes, result };
  }

  it("hands the step over to a detached run joining at its first arrival, tells and wakes its session, and records no refusal, as Claude Code's reaper ended the shell alone", async () => {
    const starters = new FakeStarterWatch();
    const { kit, steps, processes, result } = await waitUntilEnded(BUILD, starters, SHELL);
    assert.deepEqual(result, {
      code: 0,
      stdout: [
        '2030-01-08 10:00:00 UTC waiting for the host lock: po (heavy: build) since 2030-01-08 09:50 UTC',
        `QUEUED ${HANDED_ID}: build api runs detached; log ${HANDED_LOG}; alpha's inbox gets a line when it starts and when it ends`,
        `2030-01-08 10:00:02 UTC its launching shell ended (bash.exe 4100) while it waited: detached run ${HANDED_ID} keeps its place in line`,
      ],
      stderr: [],
    });
    const args = ['queue', '--detached-run', HANDED_ID, '--session', 'alpha', '--arrived-at', ARRIVED, '--what', 'build api', '--', 'npm', 'run', 'build'];
    const parked = parkedOf(kit, HANDED_ID);
    assert.deepEqual([parked?.argv, parked?.log, processes.hidden[0]?.args, steps.ran, kit.files.get(LOCK), ledgerOf(kit), starters.openWatches], [args, HANDED_LOG, DISPATCHER, [], heldBy(), [], 0]);
    assert.deepEqual([await alphaLines(kit), await alphaWakes(kit)], [[HANDED], [`alpha: ${HANDED}`]]);

    const seen: string[] = [];
    const recorded: unknown[] = [];
    const look = async (ms: number): Promise<void> => {
      seen.push(...(await kit.files.list(`${LOCK}.queue`)));
      recorded.push(parseRunRecord(kit.files.get(join(TEAM_HOME, 'state', 'deploys', 'detached', `${HANDED_ID}.run.json`)) ?? '')?.startedAt);
      await kit.clock.sleep(ms);
      await kit.files.remove(LOCK);
    };
    const hiddenArgs = parked?.argv ?? [];
    const ran = await kit.run(hiddenArgs, { steps: steps.ends(0, MINUTE), sleep: look, sessionProcesses: otherRuns() });
    assert.deepEqual([ran.code, steps.ran.length, new Set(seen).size], [0, 1, 1], 'one ticket, however many looks the wait took');
    assert.ok(seen[0]?.startsWith(`${ARRIVED.padStart(15, '0')}-`), `the detached run's ticket is named by the first arrival: ${seen[0] ?? 'none'}`);
    assert.equal(recorded[0], '2030-01-08T10:00:00.000Z', 'its run record keeps that arrival for the next adopter (T7971)');
  });

  for (const [label, starters, ending, argv, trees] of [
    ['its tab ended: Claude Code is gone, so no one wants the result', new FakeStarterWatch(), CLAUDE, BUILD, undefined],
    ["a git hook's step: its git command took the shell's end as the hook's", new FakeStarterWatch([GIT_STARTER, SHELL, CLAUDE]), SHELL, BUILD, undefined],
    ["a pre-push hook's checks: their push is gone", new FakeStarterWatch(), SHELL, ['queue', '--session', 'alpha', '--what', 'build api', '--pre-push', '--', 'npm', 'run', 'build'], new FakeTrees(cleanTree())],
  ] as const) {
    it(`stops, handing nothing over, when ${label}`, async () => {
      const { kit, processes, result } = await waitUntilEnded(argv, starters, ending, trees === undefined ? {} : { trees });
      assert.deepEqual([result.code, result.stdout.at(-1), processes.hidden, await alphaLines(kit)], [1, STOPPED, [], []]);
      assert.equal(ledgerOf(kit).length, 1, 'its stopped refusal');
    });
  }

  it('holds the run taking a step over through the queue cutoff in the place the step had, and runs it after midnight UTC (T2896)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '09:30' } } });
    const handed = ['queue', '--detached-run', HANDED_ID, '--session', 'alpha', '--arrived-at', ARRIVED, '--what', 'build api', '--', 'npm', 'run', 'build'];
    const result = await kit.run(handed, { steps: steps.ends(0, MINUTE) });
    assert.deepEqual([result.code, result.stdout.slice(-4)], [0, ['2030-01-08 10:00:00 UTC waiting for the host lock: the queue cutoff 09:30-00:00 UTC, held in its place until 00:00 UTC', heavyShared('2030-01-09 00:00:04 UTC'), '2030-01-09 00:00:04 UTC running: build api (killed after 45m)', 'DONE exit 0']]);
  });

  it('holds a detached run parked before the cutoff in line through it too, as its --detach call let it in line (T2896)', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { schedule: { queueCutoffUtc: '09:30' } } });
    const parked = ['queue', '--detached-run', HANDED_ID, '--session', 'alpha', '--what', 'build api', '--', 'npm', 'run', 'build'];
    const result = await kit.run(parked, { steps: steps.ends(0, MINUTE) });
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran.length], [0, 'DONE exit 0', 1]);
    assert.ok(result.stdout.includes('2030-01-08 10:00:00 UTC waiting for the host lock: the queue cutoff 09:30-00:00 UTC, held in its place until 00:00 UTC'), result.stdout.join('\n'));
  });

  it('stops, recording why, when its detached run did not start', async () => {
    const processes = new FakeProcesses().onStart('/usr/bin/node', { kind: 'failed', error: 'spawn EPERM' });
    const { kit, result } = await waitUntilEnded(BUILD, new FakeStarterWatch(), SHELL, { processes });
    assert.deepEqual([result.code, result.stdout.at(-1), await alphaLines(kit)], [1, STOPPED, []]);
    const refusal = buildRefused('2030-01-08T10:00:02.000Z', 2_000, 'stopped', 'its launching shell ended (bash.exe 4100) while it waited; its detached run did not start: build api did not start detached: spawn EPERM');
    assert.deepEqual(ledgerOf(kit), [refusal]);
  });

  for (const [label, argv, message] of [
    ['--arrived-at by hand', ['queue', '--session', 'alpha', '--what', 'checks', '--arrived-at', ARRIVED, '--', 'npm', 'test'], /--arrived-at is set by teamrig on a detached run, to keep a waiting step its place in line/],
    ['--arrived-at past now', ['queue', '--detached-run', HANDED_ID, '--session', 'alpha', '--what', 'checks', '--arrived-at', String(Date.parse('2030-01-09T00:00:00.000Z')), '--', 'npm', 'test'], /--arrived-at takes the epoch milliseconds the step joined the line, at most now/],
    ['--arrived-at that is no time', ['queue', '--detached-run', HANDED_ID, '--session', 'alpha', '--what', 'checks', '--arrived-at', '1e12', '--', 'npm', 'test'], /--arrived-at takes the epoch milliseconds/],
    ['--claimed by hand (T7748)', ['queue', '--session', 'alpha', '--what', 'checks', '--claimed', '--', 'npm', 'test'], /--claimed is set by the dispatcher on a detached run/],
  ] as const) {
    it(`prints the usage for ${label}, running nothing`, async () => {
      const { kit, steps } = harness();
      const result = await kit.run(argv, { steps });
      assert.equal(result.code, EXIT.usage);
      assert.match(result.stderr.join('\n'), message);
      assert.deepEqual(steps.ran, []);
    });
  }
});

const SHIP_TOOL = '/repo/ship/tools/ship/ship.ts';
/** A team whose repo app names the ship tool its clean checkout /repo/ship holds, queued one step at a time. */
const SHIPPING = { ...TEAM, delivery: { queue: { admission: 'serial' }, repos: { app: { mainCheckout: MAIN_CHECKOUT, shipTool: SHIP_TOOL } } } };
/** A ship without --merge: a test step, as it moves no main branch (T3414). */
const SHIP_STEP = ['queue', '--session', 'alpha', '--what', 'ship T1', '--kind', 'test', '--', 'node', SHIP_TOOL, '/repo/app/.claude/worktrees/t1-cli', '/tasks/T1/plan.json'];
const MOVE = 'run git -C /repo/ship fetch -q origin && git -C /repo/ship checkout -q --detach origin/main, then queue the step again';
const STALE = `the ship tool ${SHIP_TOOL} is not origin/main's current code in a checkout with no change: ${MOVE}`;

/** The ship tool's checkout at main's current code, `base`, as of the last fetch. */
function shipGit(): FakeMergeGit {
  const git = new FakeMergeGit();
  const checkout = { top: '/repo/ship', branch: undefined, mainCheckout: MAIN_CHECKOUT, linked: true };
  git.checkouts.set('/repo/ship', checkout);
  git.checkouts.set('/repo/ship/tools/ship', checkout);
  git.heads.set('/repo/ship', 'base');
  git.tracking.set('origin/main', 'base');
  return git;
}

describe("teamrig queue runs a configured ship tool only from main's current code (T3223)", () => {
  it("runs a ship step whose tool's checkout is clean at main's current code", async () => {
    const { kit, steps } = harness(SHIPPING);
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: shipGit() });
    assert.deepEqual([result.code, steps.ran.length], [EXIT.ok, 1]);
  });

  it('refuses at once, running nothing and starting no detached run, a ship tool at an older main or with a change', async () => {
    const older = shipGit();
    older.heads.set('/repo/ship', 'old');
    older.ancestry.add('old>base');
    const changed = shipGit();
    changed.status.set('/repo/ship', [' M tools/ship/ship.ts']);
    for (const [name, git] of Object.entries({ older, changed })) {
      const { kit, steps } = harness(SHIPPING);
      assert.deepEqual(await kit.run(SHIP_STEP, { steps, mergeGit: git }), { code: EXIT.refused, stdout: [`REFUSED ${STALE}`], stderr: [] }, name);
      const processes = new FakeProcesses();
      const detached = await kit.run([...SHIP_STEP.slice(0, 7), '--detach', ...SHIP_STEP.slice(7)], { steps, mergeGit: git, processes });
      assert.deepEqual([detached.code, detached.stdout, processes.hidden, steps.ran, ledgerOf(kit)], [EXIT.refused, [`REFUSED ${STALE}`], [], [], []], `${name}, detached`);
    }
  });

  const BEFORE_SHIP = '20300108-095000-1111';
  const PARKED_SHIP = ['queue', '--detached-run', DETACHED_ID, ...SHIP_STEP.slice(1)];
  const parkedShips = [
    ['adopted by a new dispatcher', [...PARKED_SHIP.slice(0, 3), '--arrived-at', String(Date.parse('2030-01-08T09:55:00.000Z')), ...PARKED_SHIP.slice(3)]],
    ['chained after another run', [...PARKED_SHIP.slice(0, 3), '--after-run', BEFORE_SHIP, ...PARKED_SHIP.slice(3)]],
  ] as const;

  /** Runs a parked ship step whose tool is at an older main, waiting for po's lock; `moved` is git's log at each wait. */
  async function runParkedShip(argv: readonly string[], git: FakeMergeGit): Promise<{ result: CliResult; steps: FakeSteps; moved: string[][] }> {
    const { kit, steps } = harness(SHIPPING);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    await keepRunEnd(kit.files, DETACHED_DIR, { v: RUN_END_FORMAT, id: BEFORE_SHIP, session: 'alpha', last: 'DONE exit 0', endedAt: '2030-01-08T09:55:00.000Z' });
    git.heads.set('/repo/ship', 'old');
    git.ancestry.add('old>base');
    const moved: string[][] = [];
    const sleep = async (ms: number): Promise<void> => {
      moved.push([...git.log]);
      await kit.clock.sleep(ms);
    };
    const result = await kit.run(argv, { steps: steps.ends(0), mergeGit: git, sleep, sessionProcesses: otherRuns() });
    return { result, steps, moved };
  }

  for (const [label, argv] of parkedShips) {
    it(`catches a clean ship tool at an older main up at the turn of a step ${label}, moving nothing while it waits (T8324)`, async () => {
      const git = shipGit();
      const { result, steps, moved } = await runParkedShip(argv, git);
      assert.deepEqual([result.code, result.stdout.at(-1), steps.ran.length], [EXIT.ok, 'DONE exit 0', 1], result.stdout.join('\n'));
      assert.deepEqual([moved.length > 0, moved.flat()], [true, []], 'it waited, and its checkout stayed where it was');
      assert.deepEqual(git.log, ['fetch /repo/ship origin', 'detachAt /repo/ship origin/main']);
    });

    it(`refuses before it waits a step ${label} whose ship tool has a change, moving nothing (T8324)`, async () => {
      const git = shipGit();
      git.status.set('/repo/ship', [' M tools/ship/ship.ts']);
      const { result, steps, moved } = await runParkedShip(argv, git);
      assert.deepEqual([result.code, result.stdout.at(-1), steps.ran, moved, git.log], [EXIT.refused, `REFUSED ${STALE}`, [], [], []]);
    });
  }

  it('names the git version, not a stale tool, when a git older than teamrig needs cannot read the tool\'s checkout (#1472, #1566)', async () => {
    const NO_CHECKOUT = STALE.replaceAll('-C /repo/ship ', '-C /repo/ship/tools/ship ');
    const OLD_GIT = `the ship tool check reads ${SHIP_TOOL}'s checkout with git rev-parse --path-format=absolute, and this host runs git 2.30.2, older than teamrig needs (2.36.0 or later): upgrade git, then queue the step again`;
    const cases = [['2.30.2', OLD_GIT], ['1.9', OLD_GIT.replace('2.30.2', '1.9')], ['2.35.9', OLD_GIT.replace('2.30.2', '2.35.9')], ['2.36.0', NO_CHECKOUT], [undefined, NO_CHECKOUT]] as const;
    for (const [version, refusal] of cases) {
      const git = shipGit();
      git.checkouts.delete('/repo/ship/tools/ship');
      git.versionIs = version;
      const { kit, steps } = harness(SHIPPING);
      assert.deepEqual(await kit.run(SHIP_STEP, { steps, mergeGit: git }), { code: EXIT.refused, stdout: [`REFUSED ${refusal}`], stderr: [] }, String(version));
    }
  });

  it("moves back to main's current code and runs a ship step whose tool moved to another commit while it waited, recording a refusal when git cannot move it (T4280)", async () => {
    for (const stuck of [false, true]) {
      const { kit, steps } = harness(SHIPPING);
      await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
      const git = shipGit();
      git.detachAtFails = stuck ? 'your local changes would be overwritten' : undefined;
      const sleep = async (ms: number): Promise<void> => {
        git.heads.set('/repo/ship', 'old');
        await kit.clock.sleep(ms);
      };
      const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
      const outcomes = ledgerOf(kit).map((record) => (typeof record === 'object' && record !== null && 'outcome' in record ? record.outcome : undefined));
      const failed = `the ship tool ${SHIP_TOOL} is behind origin's main at base, and moving its checkout /repo/ship there failed: your local changes would be overwritten: ${MOVE}`;
      const want = stuck ? [EXIT.refused, `REFUSED ${failed}`, 0, 'old', ['refused']] : [EXIT.ok, result.stdout.at(-1), 1, 'base', outcomes];
      assert.deepEqual([result.code, result.stdout.at(-1), steps.ran.length, git.heads.get('/repo/ship'), outcomes], want, `stuck ${String(stuck)}`);
    }
  });

  const UNANSWERED = 'git rev-parse in /repo/ship did not answer: ended with 0xC0000142, as a process that died starting does';

  /** A sleep on the harness clock that records each wait of the ship tool check. */
  function rereads(kit: CliHarness): { sleep: (ms: number) => Promise<void>; slept: number[] } {
    const slept: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      if (ms === SHIP_TOOL_REREAD_MS) {
        slept.push(ms);
      }
      await kit.clock.sleep(ms);
    };
    return { sleep, slept };
  }

  it("runs a ship step whose tool's checkout git did not answer, reading it again until git answers (T3368)", async () => {
    const { kit, steps } = harness(SHIPPING);
    const git = shipGit();
    git.unanswered.push(UNANSWERED, UNANSWERED);
    const { sleep, slept } = rereads(kit);
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep });
    assert.deepEqual([result.code, steps.ran.length, slept, git.unanswered], [EXIT.ok, 1, [SHIP_TOOL_REREAD_MS], []]);
  });

  it('refuses, naming the read git did not answer and never as a changed tool, when git keeps not answering (T3368)', async () => {
    const unread = `could not read the checkout of the ship tool ${SHIP_TOOL}, so the step did not run: ${UNANSWERED}, at each of ${SHIP_TOOL_READS} reads 15 s apart; git gave no answer, which says nothing of the tool, so queue the step again once git answers on this host`;
    for (const detach of [false, true]) {
      const { kit, steps } = harness(SHIPPING);
      const git = shipGit();
      git.unanswered.push(...Array.from({ length: 10 }, () => UNANSWERED));
      const { sleep, slept } = rereads(kit);
      const processes = new FakeProcesses();
      const argv = detach ? [...SHIP_STEP.slice(0, 7), '--detach', ...SHIP_STEP.slice(7)] : SHIP_STEP;
      const result = await kit.run(argv, { steps, mergeGit: git, sleep, processes });
      assert.deepEqual([result.code, result.stdout.at(-1), steps.ran, processes.hidden, slept.length], [EXIT.refused, `REFUSED ${unread}`, [], [], SHIP_TOOL_READS - 1], `detach ${String(detach)}`);
    }
  });

  it("moves to main's current code, then runs, a tool git did not answer for at its queueing that is not main's current code at its start (T3368, T4280)", async () => {
    const { kit, steps } = harness(SHIPPING);
    const git = shipGit();
    git.unanswered.push(UNANSWERED);
    git.heads.set('/repo/ship', 'old');
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: git });
    assert.deepEqual([result.code, steps.ran.length, git.log], [EXIT.ok, 1, ['fetch /repo/ship origin', 'detachAt /repo/ship origin/main']]);
  });

  /**
   * A step that waits for po's lock, and whose reads of the tool's checkout git does not answer `unanswered` times once
   * it waits; records what the host lock file held at each wait to read again.
   */
  async function unansweredUnderLock(unanswered: number): Promise<{ result: CliResult; steps: FakeSteps; heldAtReread: (string | undefined)[]; lockAfter: string | undefined }> {
    const { kit, steps } = harness(SHIPPING);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    const git = shipGit();
    const heldAtReread: (string | undefined)[] = [];
    let waited = false;
    const sleep = async (ms: number): Promise<void> => {
      if (ms === SHIP_TOOL_REREAD_MS) {
        heldAtReread.push(await kit.files.read(LOCK));
      } else if (!waited) {
        waited = true;
        git.unanswered.push(...Array.from({ length: unanswered }, () => UNANSWERED));
      }
      await kit.clock.sleep(ms);
    };
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
    return { result, steps, heldAtReread, lockAfter: await kit.files.read(LOCK) };
  }

  it("lets the host lock go while it waits to read again a tool's checkout git did not answer under it, then runs (T4663)", async () => {
    const { result, steps, heldAtReread } = await unansweredUnderLock(1);
    const letGo = result.stdout.filter((line) => line.includes('the host lock is let go, and the step reads it again in 15 s in its place in line'));
    assert.deepEqual([result.code, steps.ran.length, heldAtReread, letGo.length], [EXIT.ok, 1, [undefined], 1]);
  });

  it('refuses, holding no lock, a step whose reads under the lock git never answers, having let the lock go at each wait (T4663)', async () => {
    const { result, steps, heldAtReread, lockAfter } = await unansweredUnderLock(10);
    const unread = `could not read the checkout of the ship tool ${SHIP_TOOL}, so the step did not run: ${UNANSWERED}, at each of ${SHIP_TOOL_READS} reads 15 s apart; git gave no answer, which says nothing of the tool, so queue the step again once git answers on this host`;
    const free = Array.from({ length: SHIP_TOOL_READS - 1 }, () => undefined);
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran, heldAtReread, lockAfter], [EXIT.refused, `REFUSED ${unread}`, [], free, undefined]);
  });

  it('runs a ship step whose tool moved on to the newest main while it waited', async () => {
    const { kit, steps } = harness(SHIPPING);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    const git = shipGit();
    const sleep = async (ms: number): Promise<void> => {
      git.heads.set('/repo/ship', 'next');
      git.tracking.set('origin/main', 'next');
      git.origin.set('main', 'next');
      await kit.clock.sleep(ms);
    };
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
    assert.deepEqual([result.code, steps.ran.length], [EXIT.ok, 1]);
  });
});

describe('teamrig queue runs a ship tool only under a kind that fits it (T3414)', () => {
  const REVIEW = SHIP_STEP.slice(9);
  const queued = (kind: string, tool: readonly string[]): string[] => ['queue', '--session', 'alpha', '--what', 'ship T1', '--kind', kind, '--', 'node', SHIP_TOOL, ...tool];

  it('refuses at once, running nothing, a ship without --merge under a kind that takes the ship slot', async () => {
    for (const kind of ['ship', 'merge', 'deploy']) {
      const { kit, steps } = harness(SHIPPING);
      const result = await kit.run(queued(kind, REVIEW), { steps, mergeGit: shipGit() });
      const reason = `a ship tool run without --merge moves no main branch, so it takes no ship slot: queue it with --kind test, not --kind ${kind}`;
      assert.deepEqual([result.code, result.stdout, steps.ran], [EXIT.refused, [`REFUSED ${reason}`], []], kind);
    }
  });

  it('refuses at once a merge, in either form, under a kind that takes no ship slot', async () => {
    for (const tool of [[...REVIEW, '--merge'], ['merge', REVIEW[0] ?? '']]) {
      const { kit, steps } = harness(SHIPPING);
      const result = await kit.run(queued('test', tool), { steps, mergeGit: shipGit() });
      const reason = 'a ship tool run that merges moves main, so it holds the ship slot: queue it with --kind ship or --kind merge, not --kind test';
      assert.deepEqual([result.code, result.stdout, steps.ran], [EXIT.refused, [`REFUSED ${reason}`], []], tool.join(' '));
    }
  });

  it('runs a merge under --kind ship or merge', async () => {
    for (const kind of ['ship', 'merge']) {
      const { kit, steps } = harness(SHIPPING);
      const result = await kit.run(queued(kind, [...REVIEW, '--merge']), { steps, mergeGit: shipGit() });
      assert.deepEqual([result.code, steps.ran.length], [EXIT.ok, 1], kind);
    }
  });
});

describe("teamrig queue refuses a waiting ship only when the code its tool runs changed, not when main moved on (T3419)", () => {
  /**
   * The ship tool's checkout pinned at main `base`, moved while the step waits to `b1`, a later main, with main gone on
   * to `b2`; at both the tool imports repos.ts and src/core/home.ts, reads repos.json, and names src/cli/main.ts in its
   * roots file, and `base..b1` differ in `changed`.
   */
  function movedTwice(kit: CliHarness, changed: readonly string[], to = 'b1'): { git: FakeMergeGit; sleep: (ms: number) => Promise<void> } {
    const git = shipGit();
    for (const commit of ['base', to, 'b2']) {
      git.files.set(`${commit}:tools/ship/ship.ts`, "import { profiles } from './repos.ts';\nimport { teamHome } from '../../src/core/home.ts';\n");
      git.files.set(`${commit}:tools/ship/ship.roots.json`, '{"roots": ["src/cli/main.ts"]}');
      git.files.set(`${commit}:tools/ship/repos.ts`, "import { join } from 'node:path';\nexport const PROFILES_PATH = new URL('./repos.json', import.meta.url);\n");
      git.files.set(`${commit}:tools/ship/repos.json`, '{}');
      git.files.set(`${commit}:src/core/home.ts`, "export const teamHome = '';\n");
      git.files.set(`${commit}:src/cli/main.ts`, "export {};\n");
    }
    git.ancestry.add(`${to}>b2`);
    git.ancestry.add(`base>${to}`);
    git.diffs.set(`base..${to}`, changed);
    const sleep = async (ms: number): Promise<void> => {
      git.heads.set('/repo/ship', to);
      git.tracking.set('origin/main', 'b2');
      git.origin.set('main', 'b2');
      await kit.clock.sleep(ms);
    };
    return { git, sleep };
  }

  /** The git steps that move the tool's checkout to main's current code (T4280). */
  const CAUGHT_UP = ['fetch /repo/ship origin', 'detachAt /repo/ship origin/main'];

  it("runs a ship whose checkout moved to a later main, main moving on again, when none of the tool's code changed, moving nothing", async () => {
    const { kit, steps } = harness(SHIPPING);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    const { git, sleep } = movedTwice(kit, ['src/app.ts', 'docs/commands.md']);
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
    assert.deepEqual([result.code, steps.ran.length, git.log], [EXIT.ok, 1, []]);
  });

  it('moves it to main\'s current code and runs it when a file the tool runs changed: an import, a src file, a data file, a root (T4280)', async () => {
    for (const changed of [['tools/ship/repos.ts'], ['src/core/home.ts', 'src/app.ts'], ['tools/ship/repos.json'], ['src/cli/main.ts'], ['tools/ship/ship.roots.json']]) {
      const { kit, steps } = harness(SHIPPING);
      await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
      const { git, sleep } = movedTwice(kit, changed);
      const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
      assert.deepEqual([result.code, steps.ran.length, git.log, git.heads.get('/repo/ship')], [EXIT.ok, 1, CAUGHT_UP, 'b2'], changed.join());
    }
  });

  it("runs it where it is when only a CLI command the ship never runs changed, and moves it first when a command it runs did (#1686, T4280)", async () => {
    /** A CLI whose command table loads each command when it runs, the ship running only step-aside. */
    const withCommandTable = (git: FakeMergeGit): void => {
      for (const commit of ['base', 'b1']) {
        git.files.set(`${commit}:tools/ship/ship.roots.json`, '{"roots": ["src/cli/main.ts", "src/cli/commands/step-aside.ts"], "staticOnly": ["src/cli/run.ts"]}');
        git.files.set(`${commit}:src/cli/main.ts`, "import './run.ts';\n");
        git.files.set(`${commit}:src/cli/run.ts`, "export const table = { 'step-away': () => import('./commands/step-aside.ts'), queue: () => import('./commands/queue.ts') };\n");
        git.files.set(`${commit}:src/cli/commands/step-aside.ts`, "export {};\n");
        git.files.set(`${commit}:src/cli/commands/queue.ts`, "export {};\n");
      }
    };
    for (const [changed, moved] of [[['src/cli/commands/queue.ts'], false], [['src/cli/commands/step-aside.ts'], true]] as const) {
      const { kit, steps } = harness(SHIPPING);
      await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
      const { git, sleep } = movedTwice(kit, changed);
      withCommandTable(git);
      const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
      assert.deepEqual([result.code, steps.ran.length, git.log], [EXIT.ok, 1, moved ? CAUGHT_UP : []], changed.join());
    }
  });

  it("moves it to main's current code and runs it when the commit it moved to is off main's history, a file the tool runs is not there, or it is before its pin (T4280)", async () => {
    const off = (git: FakeMergeGit): void => void git.ancestry.delete('b1>b2');
    const missing = (git: FakeMergeGit): void => void git.files.delete('b1:src/core/home.ts');
    for (const [name, spoil, to] of [['off', off, 'b1'], ['missing', missing, 'b1'], ['before its pin', (git: FakeMergeGit): void => {
      git.ancestry.delete('base>b0');
      git.ancestry.add('b0>base');
    }, 'b0']] as const) {
      const { kit, steps } = harness(SHIPPING);
      await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
      const { git, sleep } = movedTwice(kit, ['src/app.ts'], to);
      spoil(git);
      const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
      assert.deepEqual([result.code, steps.ran.length, git.log, git.heads.get('/repo/ship')], [EXIT.ok, 1, CAUGHT_UP, 'b2'], name);
    }
  });

  it('refuses it, moving nothing, when the checkout it moved to has a change', async () => {
    const { kit, steps } = harness(SHIPPING);
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    const { git, sleep: moving } = movedTwice(kit, ['src/app.ts']);
    const sleep = async (ms: number): Promise<void> => {
      git.status.set('/repo/ship', [' M tools/ship/repos.ts']);
      await moving(ms);
    };
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
    const moved = `the ship tool ${SHIP_TOOL} changed from base while the step waited and is not origin/main's current code in a checkout with no change: ${MOVE}`;
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran, git.log], [EXIT.refused, `REFUSED ${moved}`, [], []]);
  });
});

describe("teamrig queue checks a waiting ship's tool against the remote's own head at its start, not the local ref alone (#1466)", () => {
  /**
   * The ship tool's checkout pinned and still at `base`, the local origin/main at `base`, and origin itself gone on to
   * `b2` with `base..b2` differing in `changed`; the tool imports repos.ts at both.
   */
  function remoteAhead(kit: CliHarness, changed: readonly string[]): { git: FakeMergeGit; sleep: (ms: number) => Promise<void> } {
    const git = shipGit();
    for (const commit of ['base', 'b2']) {
      git.files.set(`${commit}:tools/ship/ship.ts`, "import { profiles } from './repos.ts';\n");
      git.files.set(`${commit}:tools/ship/repos.ts`, 'export const profiles = {};\n');
    }
    git.ancestry.add('base>b2');
    git.diffs.set('base..b2', changed);
    const sleep = async (ms: number): Promise<void> => {
      git.origin.set('main', 'b2');
      await kit.clock.sleep(ms);
    };
    return { git, sleep };
  }

  async function started(git: FakeMergeGit, sleep: (ms: number) => Promise<void>, kit: CliHarness, steps: FakeSteps): Promise<readonly unknown[]> {
    await kit.files.write(LOCK, heldBy('2030-01-08T10:40:00.000Z'));
    const result = await kit.run(SHIP_STEP, { steps, mergeGit: git, sleep, sessionProcesses: otherRuns() });
    return [result.code, result.stdout.at(-1)];
  }

  it('runs it when the local ref is behind the remote head and none of the code the tool runs changed between them', async () => {
    const { kit, steps } = harness(SHIPPING);
    const { git, sleep } = remoteAhead(kit, ['src/app.ts']);
    assert.deepEqual([...(await started(git, sleep, kit, steps)).slice(0, 1), steps.ran.length], [EXIT.ok, 1]);
  });

  it("moves a clean checkout to the remote's head and runs it when main moved the tool's code while it waited, when that head is not fetched yet, or when the local ref is off its history (T4280)", async () => {
    const changed = (): void => undefined;
    const unfetched = (git: FakeMergeGit): void => void git.absent.add('b2');
    const off = (git: FakeMergeGit): void => void git.ancestry.delete('base>b2');
    for (const [name, spoil, files] of [['changed', changed, ['tools/ship/repos.ts', 'src/app.ts']], ['unfetched', unfetched, ['src/app.ts']], ['off', off, ['src/app.ts']]] as const) {
      const { kit, steps } = harness(SHIPPING);
      const { git, sleep } = remoteAhead(kit, files);
      spoil(git);
      assert.deepEqual([...(await started(git, sleep, kit, steps)).slice(0, 1), steps.ran.length, git.heads.get('/repo/ship'), git.log], [EXIT.ok, 1, 'b2', ['fetch /repo/ship origin', 'detachAt /repo/ship origin/main']], name);
    }
  });

  it('refuses it, moving nothing, when the checkout has a change, and names the step that failed when the move does (T4280)', async () => {
    const failed = (reason: string): string => `the ship tool ${SHIP_TOOL} is behind origin's main at b2, and moving its checkout /repo/ship there failed: ${reason}: ${MOVE}`;
    const cases: readonly (readonly [string, (git: FakeMergeGit) => void, string, readonly string[]])[] = [
      ['dirty', (git) => void git.status.set('/repo/ship', [' M tools/ship/repos.ts']), `the ship tool ${SHIP_TOOL} changed from base while the step waited and is not origin/main's current code in a checkout with no change: ${MOVE}`, []],
      ['unfetched', (git) => void (git.fetchFails = 'could not read from the remote'), failed('could not read from the remote'), ['fetch /repo/ship origin']],
      ['stuck', (git) => void (git.detachAtFails = 'your local changes would be overwritten'), failed('your local changes would be overwritten'), ['fetch /repo/ship origin', 'detachAt /repo/ship origin/main']],
    ];
    for (const [name, spoil, refusal, log] of cases) {
      const { kit, steps } = harness(SHIPPING);
      const { git, sleep } = remoteAhead(kit, ['tools/ship/repos.ts']);
      const moving = async (ms: number): Promise<void> => {
        spoil(git);
        await sleep(ms);
      };
      assert.deepEqual([...(await started(git, moving, kit, steps)), steps.ran, git.log, git.heads.get('/repo/ship')], [EXIT.refused, `REFUSED ${refusal}`, [], log, 'base'], name);
    }
  });

  it('refuses it, naming the read, when the remote keeps giving no head, and reads it again first', async () => {
    const { kit, steps } = harness(SHIPPING);
    const git = shipGit();
    const sleep = async (ms: number): Promise<void> => {
      git.origin.delete('main');
      await kit.clock.sleep(ms);
    };
    const unread = `could not read the checkout of the ship tool ${SHIP_TOOL}, so the step did not run: git ls-remote origin main in /repo/ship gave no head, at each of ${SHIP_TOOL_READS} reads 15 s apart; git gave no answer, which says nothing of the tool, so queue the step again once git answers on this host`;
    assert.deepEqual([...(await started(git, sleep, kit, steps)), steps.ran], [EXIT.refused, `REFUSED ${unread}`, []]);
  });
});

describe("teamrig queue gives a ship step the task its worktree's branch names (T3286)", () => {
  const WORKTREE = '/repo/app/.claude/worktrees/t1-cli';
  const PLAN = '/tasks/T1/plan.json';

  /** The ship tool's checkout at main's current code, with the worktree on `branch` (undefined: a detached HEAD). */
  function worktreeGit(branch: string | undefined): FakeMergeGit {
    const git = shipGit();
    git.checkouts.set(WORKTREE, { top: WORKTREE, branch, mainCheckout: MAIN_CHECKOUT, linked: true });
    return git;
  }

  /** The task each of the ledger's records names, in order. */
  function tasksOf(kit: CliHarness): unknown[] {
    return ledgerOf(kit).map((record) => (typeof record === 'object' && record !== null && 'task' in record ? record.task : undefined));
  }

  for (const [label, flags, tool, branch, task] of [
    ['a ship whose line names no task', ['--kind', 'test'], [WORKTREE, PLAN], 'feat/t1-cli', 'T1'],
    ['a merge in the merge form', ['--kind', 'merge'], ['merge', WORKTREE, '--approved', 'abc1234'], 'feat/t1-cli', 'T1'],
    ['a ship whose --task names another, which wins', ['--kind', 'test', '--task', 'T9'], [WORKTREE, PLAN], 'feat/t1-cli', 'T9'],
    ['a worktree on no task branch, with none', ['--kind', 'test'], [WORKTREE, PLAN], 'release-notes', undefined],
    ['a worktree on a detached HEAD, with none', ['--kind', 'test'], [WORKTREE, PLAN], undefined, undefined],
  ] as const) {
    it(`records on its start and end records the task of ${label}`, async () => {
      const { kit, steps } = harness(SHIPPING);
      const result = await kit.run(['queue', '--session', 'alpha', '--what', 'teamrig ship', ...flags, '--', 'node', SHIP_TOOL, ...tool], { steps, mergeGit: worktreeGit(branch) });
      assert.deepEqual([result.code, tasksOf(kit)], [EXIT.ok, [task, task]]);
    });
  }

  /**
   * The repository a step queued with `args` records, its folder APP read through `git`: on its share when it shares
   * the host, else on its line ticket, read while it drains another step's small share before it takes the whole host
   * (a ship-slot kind, T7013), as its lock file names no request.
   */
  async function heldRepo(team: Readonly<Record<string, unknown>>, args: readonly string[], git: FakeMergeGit, platform: NodeJS.Platform = 'linux'): Promise<unknown> {
    const { kit, steps } = harness(team);
    const other = `${SHARED}/other.json`;
    await kit.files.append(other, sharedBy());
    let held: unknown = 'no request';
    const sleep = async (ms: number): Promise<void> => {
      const [request] = await lineRequests(kit.files, LOCK);
      held = isRecord(request) ? request['repo'] : 'no request';
      await kit.files.remove(other);
      await kit.clock.sleep(ms);
    };
    steps.ends(0, MINUTE).whileRunning(async () => {
      const share: unknown = JSON.parse(kit.files.get(`${SHARED}/id-1.json`) ?? 'null');
      if (isRecord(share)) {
        const request = share['request'];
        held = isRecord(request) ? request['repo'] : 'no request';
      }
    });
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'step', ...args], { steps, mergeGit: git, platform, sessionProcesses: otherRuns(), sleep });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    return held;
  }

  /** APP a worktree of the app repository, whose main checkout holds run.ts, and /repo/other another repository. */
  function appGit(inRepo = true): FakeMergeGit {
    const git = new FakeMergeGit();
    if (inRepo) {
      git.checkouts.set(APP, { top: APP, branch: 'feat/t1-cli', mainCheckout: MAIN_CHECKOUT, linked: true });
      git.checkouts.set(MAIN_CHECKOUT, { top: MAIN_CHECKOUT, branch: 'main', mainCheckout: MAIN_CHECKOUT, linked: false });
    }
    git.checkouts.set('/repo/other', { top: '/repo/other', branch: 'main', mainCheckout: '/repo/other', linked: false });
    return git;
  }

  it("records on a ship's share the repository its folder is in, and none for a build or a ship outside a repository (#1711)", async () => {
    const team = { ...TEAM, delivery: { queue: { maxHeavyParallel: 3 } } };
    const repoOf = (kind: string, inRepo: boolean): Promise<unknown> => heldRepo(team, ['--kind', kind, '--', 'node', '/repo/app/run.ts'], appGit(inRepo));
    assert.equal(await repoOf('ship', true), `${MAIN_CHECKOUT}/.git`, 'a worktree names its main checkout, so every worktree of it shares the slot');
    assert.equal(await repoOf('build', true), undefined);
    assert.equal(await repoOf('ship', false), undefined);
  });

  it('records none, holding every slot, for a ship whose words may move another repository than its folder (#1711)', async () => {
    const team = { ...TEAM, delivery: { queue: { maxHeavyParallel: 3 } } };
    for (const words of [
      ['git', '-C', '/repo/other', 'push'],
      ['git', '-C/repo/other', 'push'],
      ['gh', 'pr', 'merge', '7', '-R', 'acme/other'],
      ['gh', 'pr', 'merge', '7', '--repo=acme/other'],
      ['git', '--git-dir=/repo/other/.git', 'push'],
      ['env', 'GIT_DIR=/repo/other/.git', 'git', 'push'],
      ['bash', '-c', 'cd /repo/other && git push'],
      ['node', '/repo/other/deploy.ts'],
      ['node', '/nowhere/deploy.ts'],
      ['/repo/other/deploy.sh'],
      ['/repo/other/deploy.sh', 'main'],
      // One word runs as a whole shell line, whose words are not read.
      ['git -C /repo/other push'],
      ['cd /repo/other && git push'],
      ['$OTHER/deploy.sh'],
      ['git push'],
    ]) {
      assert.equal(await heldRepo(team, ['--kind', 'ship', '--', ...words], appGit()), undefined, words.join(' '));
    }
    assert.equal(await heldRepo(team, ['--kind', 'ship', '--', 'git', 'push', 'origin', 'HEAD'], appGit()), `${MAIN_CHECKOUT}/.git`, 'words naming no place');
    assert.equal(await heldRepo(team, ['--kind', 'ship', '--', '/usr/bin/git', 'push', 'origin', 'HEAD'], appGit()), `${MAIN_CHECKOUT}/.git`, 'a program in no repository');
    assert.equal(await heldRepo(team, ['--kind', 'ship', '--', '/repo/app/deploy.sh'], appGit()), `${MAIN_CHECKOUT}/.git`, "a program of the folder's own repository");
  });

  it("records for a ship tool's merge the repository of the worktree it merges, not of the folder it was queued in (#1711)", async () => {
    const git = shipGit();
    const worktree = '/repo/b/.claude/worktrees/t1-cli';
    git.checkouts.set(APP, { top: APP, branch: 'main', mainCheckout: '/repo/a', linked: true });
    git.checkouts.set(worktree, { top: worktree, branch: 'feat/t1-cli', mainCheckout: '/repo/b', linked: true });
    const team = { ...SHIPPING, delivery: { ...SHIPPING.delivery, queue: { maxHeavyParallel: 3 } } };
    assert.equal(await heldRepo(team, ['--kind', 'ship', '--', 'node', SHIP_TOOL, 'merge', worktree], git), '/repo/b/.git');
    assert.equal(await heldRepo(team, ['--kind', 'ship', '--', 'node', SHIP_TOOL, worktree, '/tasks/T1/plan.json', '--merge'], git), '/repo/b/.git');
    assert.equal(await heldRepo(team, ['--kind', 'ship', '--', 'node', SHIP_TOOL, '/repo/none', '--merge'], git), undefined, 'a worktree in no repository');
  });

  it('records one repository for two spellings of its git folder where the filesystem ignores case, two where it does not (T4593)', async () => {
    const git = shipGit();
    const upper = '/repo/b/.claude/worktrees/t1-cli';
    const lower = '/repo/b/.claude/worktrees/t2-cli';
    git.checkouts.set(APP, { top: APP, branch: 'main', mainCheckout: '/repo/a', linked: true });
    git.checkouts.set(upper, { top: upper, branch: 'feat/t1-cli', mainCheckout: '/Repo/B', linked: true });
    git.checkouts.set(lower, { top: lower, branch: 'feat/t2-cli', mainCheckout: '/repo/b', linked: true });
    const team = { ...SHIPPING, delivery: { ...SHIPPING.delivery, queue: { maxHeavyParallel: 3 } } };
    const repoOn = async (platform: NodeJS.Platform): Promise<readonly unknown[]> => [
      await heldRepo(team, ['--kind', 'ship', '--', 'node', SHIP_TOOL, 'merge', upper], git, platform),
      await heldRepo(team, ['--kind', 'ship', '--', 'node', SHIP_TOOL, 'merge', lower], git, platform),
    ];
    const [first, second] = await repoOn('win32');
    assert.equal(first, pathKey('/repo/b/.git', 'win32'));
    assert.equal(second, first, 'one slot for both spellings');
    assert.deepEqual(await repoOn('linux'), ['/Repo/B/.git', '/repo/b/.git']);
  });

  it('names no task for a step that runs no ship tool, whatever the branch of a folder it names', async () => {
    const { kit, steps } = harness(SHIPPING);
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'checks', '--', 'node', '/repo/other/run.ts', WORKTREE, PLAN], { steps, mergeGit: worktreeGit('feat/t1-cli') });
    assert.deepEqual([result.code, tasksOf(kit)], [EXIT.ok, [undefined, undefined]]);
  });
});

describe('teamrig queue: a step waits on the tasks it follows, outside the line (T3461)', () => {
  const LEAD_INBOX = join(TEAM_HOME, 'state', 'inbox', 'lead.md');

  /** Adds alpha's tasks T1 and T2, T2 planned after T1, both open. */
  async function followingTasks(kit: CliHarness): Promise<void> {
    for (const argv of [
      ['add', '--title', 'First change', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'],
      ['add', '--title', 'Second change', '--description', 'what and why', '--priority', 'p2', '--after', 'T1', '--session', 'alpha'],
    ]) {
      const added = await kit.run(argv);
      assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    }
  }

  /** A sleep that passes the time and, from the `landsAfter`-th sleep on, has T1's merge step pass in the ledger. */
  function landing(kit: CliHarness, landsAfter: number): { sleep: (ms: number) => Promise<void>; slept: number[] } {
    const slept: number[] = [];
    return {
      slept,
      sleep: async (ms) => {
        slept.push(ms);
        await kit.clock.sleep(ms);
        if (slept.length === landsAfter) {
          const endedAt = new Date(kit.clock.now()).toISOString();
          await kit.files.append(LEDGER, `${JSON.stringify({ type: 'heavy', id: 'merge-t1', session: 'alpha', what: 'T1 merge', kind: 'merge', task: 'T1', startedAt: endedAt, endedAt, exitCode: 0 })}\n`);
        }
      },
    };
  }

  it("holds a merge back until the task its own task follows has merged, then runs it", async () => {
    const { kit, steps } = harness();
    await followingTasks(kit);
    const { sleep } = landing(kit, 2);
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'T2 merge', '--kind', 'merge', '--task', 'T2', '--', 'npm', 'run', 'merge'], { steps, sleep });
    assert.deepEqual([result.code, steps.ran.length, result.stderr], [EXIT.ok, 1, []]);
    assert.deepEqual(result.stdout, [
      '2030-01-08 10:00:00 UTC waiting on T1 (open) to land, not yet in line',
      '2030-01-08 10:01:04 UTC running: T2 merge (killed after 45m)',
      'DONE exit 0',
    ]);
  });

  it('runs at once with --after none, and refuses a task --after names that the register does not hold', async () => {
    const { kit, steps } = harness();
    await followingTasks(kit);
    const none = await kit.run(['queue', '--session', 'alpha', '--what', 'T2 merge', '--kind', 'merge', '--task', 'T2', '--after', 'none', '--', 'npm', 'run', 'merge'], { steps });
    const unknown = await kit.run(['queue', '--session', 'alpha', '--what', 'build api', '--after', 'T9', '--', 'npm', 'run', 'build'], { steps });
    assert.deepEqual([none.code, unknown.code, steps.ran.length], [EXIT.ok, EXIT.refused, 1]);
    assert.deepEqual(none.stdout, ['2030-01-08 10:00:04 UTC running: T2 merge (killed after 45m)', 'DONE exit 0']);
    assert.deepEqual([unknown.stdout, unknown.stderr], [['REFUSED build api follows T9: T9 is no task of team app'], []]);
  });

  it('tells the lead once when it has waited delivery.queue.afterAlertMinutes, and waits on', async () => {
    const { kit, steps } = harness({ ...TEAM, delivery: { queue: { afterAlertMinutes: 2 } } });
    await followingTasks(kit);
    const { sleep } = landing(kit, 20);
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'build api', '--after', 'T1', '--', 'npm', 'run', 'build'], { steps, sleep });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const alerts = ((await kit.files.read(LEAD_INBOX)) ?? '').split('\n').filter((line) => line.includes('has waited'));
    assert.deepEqual(alerts, [
      `- 2030-01-08 10:02 alpha: alpha's queued build api has waited 2m on the tasks it follows (waiting on T1 (open) to land, not yet in line); it waits on, holding no place in line; teamrig withdraw --session alpha --what "build api" stops it`,
    ]);
    assert.equal(steps.ran.length, 1, 'it ran once T1 merged');
  });
});
