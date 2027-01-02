import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_QUEUE } from '../../src/config/defaults.ts';
import { CpuGate } from '../../src/delivery/cpu.ts';
import type { TreeKill } from '../../src/delivery/tree-kill.ts';
import { FakeClock } from '../../src/testing/fake-clock.ts';
import { FakeHostCpu } from '../../src/testing/fake-host-cpu.ts';
import { type CheckLimits, type CheckRun, checkTreeKill, machineLimits, runProgram, runSpecs } from './check-run.ts';
import { checkEnv, spawnChecks, writeTextFile } from './local-gate.ts';

const NEVER_ENDS = 'setInterval(() => undefined, 1000);';

/** The machine's limits with short ones for silence, on a host that is never busy. */
function limits(idle: Partial<CheckLimits>): CheckLimits {
  return { ...machineLimits(), cpu: new CpuGate(new FakeHostCpu(80), new FakeClock().sleep, DEFAULT_QUEUE), ...idle };
}

/** This machine's kill, recording the start time each run hands it. */
function recordedKill(): { readonly kill: TreeKill; readonly starts: readonly number[] } {
  const kill = checkTreeKill(process.platform);
  const starts: number[] = [];
  return {
    kill: (held, startedMs) => {
      starts.push(startedMs);
      return kill(held, startedMs);
    },
    starts,
  };
}

/** Exactly one kill, handed a time from this run and not after the program's own first moment. */
function assertStartedBefore(starts: readonly number[], calledMs: number, programMs: number): void {
  assert.equal(starts.length, 1);
  assert.ok(starts.every((ms) => ms >= calledMs && ms <= programMs), `${starts.join()} is not between ${calledMs} and ${programMs}`);
}

async function withRoot(body: (root: string) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'teamrig-check-run-')));
  try {
    await body(root);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits up to 10 s for the process to be gone: a killed one can stay listed for a moment. */
async function ended(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 100 && isRunning(pid); tries += 1) await sleep(100);
  return !isRunning(pid);
}

describe('a check that never ends (T8191)', () => {
  it('is ended at its limit with the process it started, and says how long it printed nothing', async () => {
    await withRoot(async (root) => {
      const pidFile = join(root, 'pid');
      const parent = `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(NEVER_ENDS)}], { stdio: 'inherit' });
        require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, child.pid + ' ' + Date.now()); process.stdout.write('begun'); ${NEVER_ENDS}`;
      const { kill, starts } = recordedKill();
      const calledMs = Date.now();
      const result = await spawnChecks(root, checkEnv(process.env), limits({ checkIdleMs: 15_000, kill }))({ name: 'n', argv: ['node', '-e', parent] });
      assert.deepEqual([result.status, result.stopped, result.output], [null, 'printed nothing for 15 s', 'begun']);
      const [pid = 0, programMs = 0] = readFileSync(pidFile, 'utf8').split(' ').map(Number);
      assert.equal(await ended(pid), true, 'nothing it started runs on');
      assertStartedBefore(starts, calledMs, programMs);
    });
  });

  it('is named when it is one spec file of several, while the others finish', async () => {
    await withRoot(async (root) => {
      writeTextFile(join(root, 'good.test.mjs'), '');
      writeTextFile(join(root, 'hung.test.mjs'), NEVER_ENDS);
      const run = spawnChecks(root, checkEnv(process.env), limits({ specIdleMs: 15_000 }));
      const result = await run({ name: 'specs', argv: ['node', '--test'], specs: ['hung.test.mjs', 'good.test.mjs'] });
      assert.deepEqual([result.status, result.stopped], [null, 'hung.test.mjs printed nothing for 15 s']);
      assert.match(result.output, /^hung\.test\.mjs:\n/);
      assert.doesNotMatch(result.output, /good\.test\.mjs/);
    });
  });
});

describe('a spec file of synchronous tests (T8296)', () => {
  const HEAD = `import { it, mock } from 'node:test';
    const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);`;

  it('passes though it runs past the limit, as each finished test counts, while one stuck in a test is ended and named', async () => {
    await withRoot(async (root) => {
      writeTextFile(join(root, 'slow.test.mjs'), `${HEAD} for (let n = 1; n <= 12; n += 1) it('case ' + n, () => { block(1000); });`);
      writeTextFile(join(root, 'stuck.test.mjs'), `${HEAD} it('ends', () => {}); it('never ends', () => { block(Infinity); });`);
      const run = spawnChecks(root, checkEnv(process.env), limits({ specIdleMs: 10_000 }));
      const result = await run({ name: 'specs', argv: ['node', '--test'], specs: ['slow.test.mjs', 'stuck.test.mjs'] });
      assert.deepEqual([result.status, result.stopped], [null, 'stuck.test.mjs printed nothing for 10 s']);
    });
  });

  it('goes on when a test ends with its timers still mocked', async () => {
    await withRoot(async (root) => {
      const mocked = "it('mocks', () => { mock.timers.enable({ apis: ['setImmediate', 'setTimeout'] }); }); it('goes on', () => {});";
      writeTextFile(join(root, 'mocked.test.mjs'), `${HEAD} ${mocked}`);
      const run = spawnChecks(root, checkEnv(process.env), limits({ specIdleMs: 15_000 }));
      const result = await run({ name: 'specs', argv: ['node', '--test'], specs: ['mocked.test.mjs'] });
      assert.deepEqual([result.status, result.output], [0, '']);
    });
  });
});

describe('runProgram', () => {
  it('ends a program that prints past the output cap, as it would never fall silent', async () => {
    const args = ['-e', "process.stdout.write(Date.now() + ' '); setInterval(() => process.stdout.write('x'.repeat(1000)), 5)"];
    const { kill, starts } = recordedKill();
    const calledMs = Date.now();
    const request = { program: process.execPath, args, cwd: tmpdir(), env: process.env, idleMs: 60_000 };
    const result = await runProgram(request, limits({ maxOutputBytes: 5000, kill }));
    assert.deepEqual([result.status, result.stopped], [null, 'printed more than 5000 bytes']);
    assert.ok(result.output.length > 5000);
    assertStartedBefore(starts, calledMs, Number(result.output.split(' ')[0]));
  });
});

describe('runSpecs', () => {
  const ok: CheckRun = { status: 0, output: 'fine\n', ms: 1 };

  it('passes with no output when every file passes, never running more than its lanes at once', async () => {
    let running = 0;
    let most = 0;
    const seen: string[] = [];
    const result = await runSpecs(['a', 'b', 'c', 'd', 'e'], async (file) => {
      seen.push(file);
      running += 1;
      most = Math.max(most, running);
      await sleep(1);
      running -= 1;
      return ok;
    }, 2);
    assert.deepEqual([result.status, result.output, result.stopped, seen, most], [0, '', undefined, ['a', 'b', 'c', 'd', 'e'], 2]);
  });

  it("gives the first failing file's code and each failing file's output, in the files' order", async () => {
    const results: Readonly<Record<string, CheckRun>> = { a: ok, b: { status: 3, output: 'b broke\n', ms: 1 }, c: { status: 1, output: 'c broke\n', ms: 1 } };
    const result = await runSpecs(['a', 'b', 'c'], async (file) => results[file] ?? ok, 3);
    assert.deepEqual([result.status, result.output, result.stopped], [3, 'b:\nb broke\nc:\nc broke\n', undefined]);
  });
});

describe('checkTreeKill on POSIX', () => {
  it('ends the held child alone when the processes cannot be listed', async () => {
    const signals: string[] = [];
    await checkTreeKill('linux', async () => [])({ pid: 4321, kill: (signal) => signals.push(signal) > 0 }, 0);
    assert.deepEqual(signals, ['SIGKILL']);
  });

  it('leaves a child that never started alone', async () => {
    await checkTreeKill('linux', () => assert.fail('nothing to list'))({ kill: () => assert.fail('nothing to end') }, 0);
  });
});
