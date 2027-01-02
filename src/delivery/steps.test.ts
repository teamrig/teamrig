import { after, before, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { STEP_PRIORITY } from '../core/priority.ts';
import { exitCodeOf, nodeStepRunner, startLimit, stepLaunchOf, STOPPED_EXIT, TIMED_OUT_EXIT } from './steps.ts';
import { nodeTreeKill, type TreeKill } from './tree-kill.ts';
import { endingOf, livenessOf, parseWrittenProcess, WRITE_PROCESS_SCRIPT, type WrittenProcess } from '../testing/process-liveness.ts';

/** How long a spec's idle step or child waits before it ends by itself: a kill that missed it holds the run at most this long (T4233). */
const IDLE_MS = 30_000;

/**
 * The real tree kill, held until `started` exists, so the spec kills a grandchild that runs, not a step whose shell
 * had yet to start it under load (T645). Waits at most 10 s; settles once the kill is done.
 */
function killOnceStarted(started: string, kill: TreeKill): TreeKill {
  return async (held, startedMs) => {
    for (let tries = 0; tries < 200 && !existsSync(started); tries += 1) {
      await wait(50);
    }
    await kill(held, startedMs);
  };
}

/** Whether a process the spec started still runs, told apart from a later process Windows gave its id (T990). */
const runs = livenessOf(process.platform);

/** Whether `written` ends within `ms`: a tree kill returns before the last process in it has ended. */
async function endsWithin(written: WrittenProcess, ms: number): Promise<boolean> {
  for (let waited = 0; waited < ms && (await runs(written)); waited += 50) {
    await wait(50);
  }
  return !(await runs(written));
}

describe('exitCodeOf', () => {
  it('records a step’s own exit code, 124 for one killed at its limit, 129 for one its stop killed and 1 for one a signal stopped', () => {
    assert.equal(exitCodeOf({ kind: 'exited', code: 3 }), 3);
    assert.equal(exitCodeOf({ kind: 'timedOut' }), TIMED_OUT_EXIT);
    assert.equal(exitCodeOf({ kind: 'stopped' }), STOPPED_EXIT);
    assert.equal(exitCodeOf({ kind: 'signal', signal: 'SIGTERM' }), 1);
  });
});

describe('stepLaunchOf', () => {
  it('runs the command line in cmd.exe on Windows, lowered once it has started', () => {
    assert.deepEqual(stepLaunchOf('win32', 'npm test', 0), { file: 'npm test', args: [], shell: true, lowerAfter: true });
  });

  it('starts /bin/sh under nice on POSIX, so the step runs lowered from its first instruction', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      assert.deepEqual(stepLaunchOf(platform, 'npm test', 0), {
        file: 'nice',
        args: ['-n', String(STEP_PRIORITY), '/bin/sh', '-c', 'npm test'],
        shell: false,
        lowerAfter: false,
      });
    }
  });

  it('adds only what brings the step to below normal, and nothing to a process already running lower', () => {
    assert.deepEqual(stepLaunchOf('linux', 'x', 4).args.slice(0, 2), ['-n', String(STEP_PRIORITY - 4)]);
    assert.deepEqual(stepLaunchOf('linux', 'x', STEP_PRIORITY + 5).args.slice(0, 2), ['-n', '0']);
  });

  for (const cpu of ['normal', 'inherited'] as const) {
    it(`starts a step whose CPU priority is ${cpu} in the same shell, lowered on no system (T7966)`, () => {
      assert.deepEqual(stepLaunchOf('win32', 'npm test', 0, cpu), { file: 'npm test', args: [], shell: true, lowerAfter: false });
      for (const platform of ['linux', 'darwin'] as const) {
        assert.deepEqual(stepLaunchOf(platform, 'npm test', 0, cpu), { file: '/bin/sh', args: ['-c', 'npm test'], shell: false, lowerAfter: false });
      }
    });
  }
});

describe('startLimit', () => {
  const MINUTE = 60_000;
  /** Lets the limit's read of the away time settle: setImmediate is not one of the mocked timers. */
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  /** Ticks the mocked clock by `ms`, then lets the limit's check run. */
  async function tick(t: TestContext, ms: number): Promise<void> {
    t.mock.timers.tick(ms);
    await settle();
  }

  it('moves the limit on by the time the step spent away, read again each time the moved limit falls due (T4218)', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    let away = 10 * MINUTE;
    let fired = 0;
    startLimit(45 * MINUTE, async () => away, () => (fired += 1));
    await tick(t, 45 * MINUTE);
    assert.equal(fired, 0, '10 minutes away: 10 more');
    away = 15 * MINUTE;
    await tick(t, 10 * MINUTE);
    assert.equal(fired, 0, 'still away: 15 minutes now, 5 more');
    await tick(t, 5 * MINUTE - 1);
    assert.equal(fired, 0);
    await tick(t, 1);
    assert.equal(fired, 1);
  });

  it('ends the step at its plain limit with no away time, or one that cannot be read', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const fired: string[] = [];
    startLimit(45 * MINUTE, undefined, () => fired.push('none'));
    startLimit(45 * MINUTE, () => Promise.reject(new Error('unreadable')), () => fired.push('unreadable'));
    await tick(t, 45 * MINUTE - 1);
    assert.deepEqual(fired, []);
    await tick(t, 1);
    assert.deepEqual(fired, ['none', 'unreadable']);
  });

  it('never ends a step that ended first, even while it reads the away time', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    let fired = 0;
    startLimit(45 * MINUTE, async () => 0, () => (fired += 1)).stop();
    let read: (ms: number) => void = () => undefined;
    const reading = startLimit(45 * MINUTE, () => new Promise<number>((resolve) => (read = resolve)), () => (fired += 1));
    await tick(t, 45 * MINUTE);
    reading.stop();
    read(0);
    await tick(t, 60 * MINUTE);
    assert.equal(fired, 0);
  });
});

describe('nodeStepRunner', () => {
  let dir = '';
  const runner = nodeStepRunner(process.platform);
  /** The `started` files of `idleStep`s: a step whose kill missed it, started late say, is ended here (T4233). */
  const idlers: string[] = [];
  const ending = endingOf(process.platform);

  before(async () => {
    // The folder's real path: macOS's temp folder sits under /var, a link to /private/var, and a step's
    // process.cwd() names the real one.
    dir = await realpath(await mkdtemp(join(tmpdir(), 'teamrig-steps-')));
  });

  after(async () => {
    for (const started of idlers) {
      const written = existsSync(started) ? parseWrittenProcess(await readFile(started, 'utf8')) : undefined;
      if (written !== undefined) {
        await ending(written);
      }
    }
    // Windows frees an ended step's hold on its folder (its working directory) a moment after the
    // process ends, so under load the first rmdir can meet EBUSY; rm retries those.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('runs the command line in the shell and returns its exit code', async () => {
    const end = await runner.run({ command: 'node -e "process.exit(3)"', cwd: dir, env: process.env, timeoutMs: 30_000 });
    assert.deepEqual(end, { kind: 'exited', code: 3 });
  });

  it("tells the id of the step's own process once it has started, the root of the tree that runs its program (T4291)", async () => {
    const told: number[] = [];
    const out = join(dir, 'ids.txt');
    const command = `node -e "require('fs').writeFileSync(process.argv[1], process.pid + ',' + process.ppid)" "${out}"`;
    const end = await runner.run({ command, cwd: dir, env: process.env, timeoutMs: 30_000 }, (pid) => told.push(pid));
    assert.deepEqual(end, { kind: 'exited', code: 0 });
    const [program, parent] = (await readFile(out, 'utf8')).split(',').map(Number);
    assert.equal(told.length, 1);
    assert.ok(told[0] === program || told[0] === parent, `told ${told[0]}: the program ${program} or the shell ${parent} that runs it`);
  });

  it('runs in the folder and environment it is given', async () => {
    const script = 'process.exit(process.cwd() === process.argv[2] && process.env.HEAVY_PROBE === "yes" ? 0 : 5)';
    await writeFile(join(dir, 'probe.cjs'), script);
    const end = await runner.run({ command: `node probe.cjs "${dir}"`, cwd: dir, env: { ...process.env, HEAVY_PROBE: 'yes' }, timeoutMs: 30_000 });
    assert.deepEqual(end, { kind: 'exited', code: 0 });
  });

  it('appends its output and errors to its log when given one, after what the log already holds', async () => {
    const log = join(dir, 'step.log');
    await writeFile(log, 'before\n');
    const end = await runner.run({ command: 'node -e "console.log(\'out\'); console.error(\'err\')"', cwd: dir, env: process.env, timeoutMs: 30_000, log });
    const lines = (await readFile(log, 'utf8')).split(/\r?\n/).filter((line) => line !== '');
    assert.deepEqual([end, lines[0], [...lines.slice(1)].sort()], [{ kind: 'exited', code: 0 }, 'before', ['err', 'out']]);
  });

  it('lets a git hook, run by git’s own sh, write to its log: a detached merge’s pre-push hook died at its first echo (T6688)', async () => {
    const repo = join(dir, 'hook-repo');
    const git = (...args: string[]): void => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    await mkdir(repo);
    git('init', '-q');
    const hook = join(repo, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\necho hook line one\necho hook line two\n');
    await chmod(hook, 0o755);
    const log = join(dir, 'hook.log');
    const commit = 'git -c user.name=spec -c user.email= -c commit.gpgsign=false commit -q --allow-empty -m spec';
    const end = await runner.run({ command: commit, cwd: repo, env: process.env, timeoutMs: 30_000, log });
    assert.deepEqual([end, (await readFile(log, 'utf8')).split(/\r?\n/).filter((line) => line !== '')], [{ kind: 'exited', code: 0 }, ['hook line one', 'hook line two']]);
  });

  it('keeps the lines another writer appends to its log while it runs', async () => {
    const log = join(dir, 'shared.log');
    const go = join(dir, 'shared-go');
    await writeFile(log, '');
    await writeFile(join(dir, 'two-lines.cjs'), `const { existsSync } = require('node:fs'); console.log('step first'); const wait = setInterval(() => { if (existsSync(process.argv[2])) { clearInterval(wait); console.log('step second'); } }, 20);`);
    const running = runner.run({ command: `node two-lines.cjs "${go}"`, cwd: dir, env: process.env, timeoutMs: 30_000, log });
    for (let tries = 0; tries < 500 && !(await readFile(log, 'utf8')).includes('step first'); tries += 1) {
      await wait(20);
    }
    await appendFile(log, 'other writer\n');
    await writeFile(go, '');
    assert.deepEqual(await running, { kind: 'exited', code: 0 });
    assert.deepEqual((await readFile(log, 'utf8')).split(/\r?\n/).filter((line) => line !== ''), ['step first', 'other writer', 'step second']);
  });

  it('reports a logged step soon after it ends, though a program it left running still holds its output', async () => {
    // The holder idles far past the bound, so a loaded host's slow sweep of what the step left (24 s seen, T6774)
    // stays under it, while a runner that waited for the holder's end would still run past it; `after` ends it.
    const holderIdleMs = 120_000;
    const started = join(dir, 'holder-started');
    idlers.push(started);
    await writeFile(join(dir, 'holder.cjs'), `${WRITE_PROCESS_SCRIPT}; setTimeout(() => undefined, ${holderIdleMs});`);
    // cmd's start /b hands the program the step's own output handles; a Node child started by Node would get its own.
    const command = process.platform === 'win32' ? `start /b node holder.cjs "${started}"` : `node holder.cjs "${started}" &`;
    const startedAt = Date.now();
    const end = await runner.run({ command, cwd: dir, env: process.env, timeoutMs: holderIdleMs, log: join(dir, 'holder.log') });
    assert.deepEqual(end, { kind: 'exited', code: 0 });
    assert.ok(Date.now() - startedAt < holderIdleMs / 2, `reported after ${Date.now() - startedAt} ms`);
  });

  /** A step that starts a grandchild, which writes its pid and the time to `started` once it runs, then idles 10 s. */
  async function stepWithGrandchild(started: string): Promise<string> {
    await writeFile(join(dir, 'grandchild.cjs'), `${WRITE_PROCESS_SCRIPT}; setTimeout(() => undefined, 10_000);`);
    await writeFile(join(dir, 'child.cjs'), `require('node:child_process').spawn(process.execPath, [${JSON.stringify(join(dir, 'grandchild.cjs'))}, process.argv[2]], { stdio: 'ignore' }); setTimeout(() => undefined, ${IDLE_MS});`);
    return `node child.cjs "${started}"`;
  }

  /** A step whose node writes its pid and the time to `started` once it runs, then idles; `after` ends it if it runs on. */
  async function idleStep(started: string): Promise<string> {
    idlers.push(started);
    await writeFile(join(dir, 'idle.cjs'), `${WRITE_PROCESS_SCRIPT}; setTimeout(() => undefined, ${IDLE_MS});`);
    return `node idle.cjs "${started}"`;
  }

  it('kills the step with every process it started once its time is up, before it reports the end', async () => {
    const pidFile = join(dir, 'timed-out-grandchild-started');
    const end = await runner.run({ command: await stepWithGrandchild(pidFile), cwd: dir, env: process.env, timeoutMs: 1_000 });
    assert.deepEqual(end, { kind: 'timedOut' });
    const grandchild = async (): Promise<WrittenProcess | undefined> => (existsSync(pidFile) ? parseWrittenProcess(await readFile(pidFile, 'utf8')) : undefined);
    const atEnd = await grandchild();
    // A grandchild still starting when the kill ran would write its id late and run on.
    await wait(1_000);
    const late = await grandchild();
    try {
      assert.equal(atEnd !== undefined && (await runs(atEnd)), false, 'the grandchild had ended when the step was reported');
      assert.equal(late !== undefined && (await runs(late)), false, 'no grandchild runs on after its step');
    } finally {
      if (late !== undefined && (await runs(late))) {
        process.kill(late.pid);
      }
    }
  });

  it('reports a step killed at its limit only once its kill is done', async () => {
    const events: string[] = [];
    const treeKill = nodeTreeKill(process.platform);
    const slowKill: TreeKill = async (held, startedMs) => {
      await treeKill(held, startedMs);
      await wait(200);
      events.push('kill done');
    };
    const started = join(dir, 'slow-kill-step-started');
    // Killed before its shell started node, under load, the step's node ran on with the suite's output held (T4233).
    const end = await nodeStepRunner(process.platform, killOnceStarted(started, slowKill)).run({ command: await idleStep(started), cwd: dir, env: process.env, timeoutMs: 300 });
    events.push('reported');
    assert.deepEqual(end, { kind: 'timedOut' });
    assert.deepEqual(events, ['kill done', 'reported']);
  });

  it('ends what a step left running once it exits by itself, before it reports its end (#1492)', async () => {
    const started = join(dir, 'left-running-started');
    // The step's shell starts an idler in the background, waits until it runs, and exits 0 with it still running.
    await writeFile(join(dir, 'wait-for.cjs'), "const f = process.argv[2]; const t = setInterval(() => { if (require('node:fs').existsSync(f)) { clearInterval(t); process.exit(0); } }, 50); setTimeout(() => process.exit(0), 10_000);");
    const idle = await idleStep(started);
    const background = process.platform === 'win32' ? `start "" /b ${idle}` : idle;
    const end = await runner.run({ command: `${background} & node wait-for.cjs "${started}"`, cwd: dir, env: process.env, timeoutMs: 30_000 });
    assert.deepEqual(end, { kind: 'exited', code: 0 });
    const left = parseWrittenProcess(await readFile(started, 'utf8'));
    assert.ok(left !== undefined, 'the idler wrote its pid and the time');
    assert.equal(await endsWithin(left, 5_000), true, 'the idler was ended with its step');
  });

  it('kills the step with every process it started once its stop aborts, well before its time is up', async () => {
    const started = join(dir, 'stopped-grandchild-started');
    const killing = nodeStepRunner(process.platform, killOnceStarted(started, nodeTreeKill(process.platform)));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 500);
    const end = await killing.run({ command: await stepWithGrandchild(started), cwd: dir, env: process.env, timeoutMs: 60_000, stop: stop.signal });
    assert.deepEqual(end, { kind: 'stopped' });
    const grandchild = parseWrittenProcess(await readFile(started, 'utf8'));
    assert.ok(grandchild !== undefined, 'the grandchild wrote its pid and the time');
    assert.equal(await endsWithin(grandchild, 5_000), true, 'the grandchild was killed with its parent');
  });

  it('kills a step at once whose stop aborted before it started', async () => {
    const treeKill = nodeTreeKill(process.platform);
    const killed: (number | undefined)[] = [];
    const recording = nodeStepRunner(process.platform, (held, startedMs) => {
      killed.push(held.pid);
      return treeKill(held, startedMs);
    });
    const ranItsCourse = join(dir, 'aborted-step-ran-its-course');
    // A clock bound fails under load, where one tree kill can take 20 s (T990): the kill must begin while run starts
    // the step, and the step, killed, never writes the file it writes after 2 minutes.
    const running = recording.run({
      command: `node -e "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], ''), 120000)" "${ranItsCourse}"`,
      cwd: dir,
      env: process.env,
      timeoutMs: 300_000,
      stop: AbortSignal.abort(),
    });
    assert.equal(killed.length, 1, 'the kill began as the step started');
    assert.deepEqual(await running, { kind: 'stopped' });
    assert.equal(existsSync(ranItsCourse), false, 'it never ran its course');
  });

  it('ends as its command did when its stop aborts only after it', async () => {
    const stop = new AbortController();
    const end = await runner.run({ command: 'node -e "process.exit(4)"', cwd: dir, env: process.env, timeoutMs: 30_000, stop: stop.signal });
    stop.abort();
    assert.deepEqual(end, { kind: 'exited', code: 4 });
  });

  // #801: a queued step once returned exit 0 with its log cut short. A step killed partway from outside the queue
  // (an OOM kill, a person's kill) must read as a failed end, never as exited 0, so the queue never prints DONE for it.
  it('ends as failed, never as exited 0, when its process is killed from outside partway', async () => {
    const started = join(dir, 'outside-kill-started');
    await writeFile(join(dir, 'idle.cjs'), `${WRITE_PROCESS_SCRIPT}; setInterval(() => undefined, 1000);`);
    const running = runner.run({ command: `node idle.cjs "${started}"`, cwd: dir, env: process.env, timeoutMs: 30_000 });
    for (let tries = 0; tries < 200 && !existsSync(started); tries += 1) {
      await wait(50);
    }
    const step = parseWrittenProcess(await readFile(started, 'utf8'));
    assert.ok(step !== undefined, 'the step wrote its pid');
    process.kill(step.pid, 'SIGKILL');
    const end = await running;
    assert.notDeepEqual(end, { kind: 'exited', code: 0 });
    assert.notEqual(exitCodeOf(end), 0, `recorded as failed: ${JSON.stringify(end)}`);
  });

  it('rejects when the step cannot start', async () => {
    await assert.rejects(runner.run({ command: 'node -e "0"', cwd: join(dir, 'missing'), env: process.env, timeoutMs: 30_000 }));
  });

  it('lowers the step it started to below-normal priority on Windows, and starts it lowered elsewhere', async () => {
    const lowered: Array<readonly [number, number]> = [];
    const recording = nodeStepRunner(process.platform, nodeTreeKill(process.platform), {
      of: () => constants.priority.PRIORITY_NORMAL,
      set: (pid, priority) => lowered.push([pid, priority]),
    });
    await recording.run({ command: 'node -e "0"', cwd: dir, env: process.env, timeoutMs: 30_000 });
    assert.deepEqual(
      lowered.map(([, priority]) => priority),
      process.platform === 'win32' ? [STEP_PRIORITY] : [],
    );
  });

  for (const [cpu, own, sets] of [
    ['normal', STEP_PRIORITY, [constants.priority.PRIORITY_NORMAL]],
    ['normal', constants.priority.PRIORITY_NORMAL, []],
    ['inherited', STEP_PRIORITY, []],
    ['inherited', constants.priority.PRIORITY_NORMAL, []],
  ] as const) {
    it(`sets the priorities [${sets.join(', ')}] on a step asked to run ${cpu}, started at ${own} (T7966)`, async () => {
      const seen: number[] = [];
      const recording = nodeStepRunner(process.platform, nodeTreeKill(process.platform), { of: () => own, set: (_pid, priority) => seen.push(priority) });
      const end = await recording.run({ command: 'node -e "0"', cwd: dir, env: process.env, timeoutMs: 30_000, cpu });
      assert.deepEqual([end, seen], [{ kind: 'exited', code: 0 }, sets]);
    });
  }

  it('runs the processes its step starts at below-normal priority on this host', async () => {
    const seen = join(dir, 'priority-seen');
    await writeFile(join(dir, 'priority.cjs'), 'require("node:fs").writeFileSync(process.argv[2], String(require("node:os").getPriority()))');
    const end = await runner.run({ command: `node priority.cjs "${seen}"`, cwd: dir, env: process.env, timeoutMs: 30_000 });
    assert.deepEqual(end, { kind: 'exited', code: 0 });
    assert.equal(Number(await readFile(seen, 'utf8')), STEP_PRIORITY);
  });
});
