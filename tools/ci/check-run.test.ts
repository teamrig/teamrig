import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_QUEUE } from '../../src/config/defaults.ts';
import { CpuGate } from '../../src/delivery/cpu.ts';
import { FakeClock } from '../../src/testing/fake-clock.ts';
import { FakeHostCpu } from '../../src/testing/fake-host-cpu.ts';
import { type CheckLimits, type CheckRun, checkTreeKill, machineLimits, runProgram, runSpecs } from './check-run.ts';
import { checkEnv, spawnChecks, writeTextFile } from './local-gate.ts';

const NEVER_ENDS = 'setInterval(() => undefined, 1000);';

/** The machine's limits with short ones for silence, on a host that is never busy. */
function limits(idle: Partial<CheckLimits>): CheckLimits {
  return { ...machineLimits(), cpu: new CpuGate(new FakeHostCpu(80), new FakeClock().sleep, DEFAULT_QUEUE), ...idle };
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
        require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid)); process.stdout.write('begun'); ${NEVER_ENDS}`;
      const result = await spawnChecks(root, checkEnv(process.env), limits({ checkIdleMs: 15_000 }))({ name: 'n', argv: ['node', '-e', parent] });
      assert.deepEqual([result.status, result.stopped, result.output], [null, 'printed nothing for 15 s', 'begun']);
      assert.equal(await ended(Number(readFileSync(pidFile, 'utf8'))), true, 'nothing it started runs on');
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

describe('runProgram', () => {
  it('ends a program that prints past the output cap, as it would never fall silent', async () => {
    const args = ['-e', "setInterval(() => process.stdout.write('x'.repeat(1000)), 5)"];
    const result = await runProgram({ program: process.execPath, args, cwd: tmpdir(), env: process.env, idleMs: 60_000 }, limits({ maxOutputBytes: 5000 }));
    assert.deepEqual([result.status, result.stopped], [null, 'printed more than 5000 bytes']);
    assert.ok(result.output.length > 5000);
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
    await checkTreeKill('linux', async () => [])({ pid: 4321, kill: (signal) => signals.push(signal) > 0 });
    assert.deepEqual(signals, ['SIGKILL']);
  });

  it('leaves a child that never started alone', async () => {
    await checkTreeKill('linux', () => assert.fail('nothing to list'))({ kill: () => assert.fail('nothing to end') });
  });
});
