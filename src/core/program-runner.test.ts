import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn, setInterval as every } from 'node:timers/promises';
import { livenessOf, parseWrittenProcess, WRITE_PROCESS_SCRIPT } from '../testing/process-liveness.ts';
import { ProgramOutputCapError, nodeProgramRunner } from './program-runner.ts';

/** Long enough for a Node start on a loaded host; the stop spec sets its own short limit. */
const LIMIT_MS = 30_000;

/** Settles once the program that writes itself down in `path` has done so and exited. */
async function programExited(path: string): Promise<void> {
  const runs = livenessOf(process.platform);
  for await (const _ of every(20)) {
    const written = parseWrittenProcess(await readFile(path, 'utf8').catch(() => ''));
    if (written !== undefined && !(await runs(written))) {
      return;
    }
  }
}

describe('nodeProgramRunner', () => {
  it('runs a program with no shell and gives its end, stdout and stderr', async () => {
    const result = await nodeProgramRunner(LIMIT_MS)({
      program: process.execPath,
      args: ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 3'],
    });
    assert.deepEqual(result, { end: { kind: 'exited', code: 3 }, stdout: 'out', stderr: 'err' });
  });

  it('runs the program in the environment the request sets, and in its own when it sets none', async () => {
    const print = ['-e', 'process.stdout.write(process.env.TEAMRIG_PROGRAM_PROBE ?? "unset")'];
    const set = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: print, env: { ...process.env, TEAMRIG_PROGRAM_PROBE: 'from the request' } });
    const own = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: print });
    assert.equal(set.stdout, 'from the request');
    assert.equal(own.stdout, 'unset');
  });

  it('runs the program in the folder the request sets, and in its own when it sets none', async () => {
    const print = ['-e', 'process.stdout.write(process.cwd())'];
    const set = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: print, cwd: tmpdir() });
    const own = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: print });
    assert.equal(await realpath(set.stdout), await realpath(tmpdir()));
    assert.equal(own.stdout, process.cwd());
  });

  it('runs a request that sets no environment or folder in the runner defaults, and one that sets them in its own', async () => {
    const print = ['-e', 'process.stdout.write(`${process.env.TEAMRIG_PROGRAM_PROBE ?? "unset"}|${process.cwd()}`)'];
    const defaults = { env: { ...process.env, TEAMRIG_PROGRAM_PROBE: 'from the run' }, cwd: tmpdir() };
    const runner = nodeProgramRunner(LIMIT_MS, Number.POSITIVE_INFINITY, defaults);
    const taken = (await runner({ program: process.execPath, args: print })).stdout.split('|');
    const own = (await runner({ program: process.execPath, args: print, env: { ...process.env, TEAMRIG_PROGRAM_PROBE: 'from the request' }, cwd: process.cwd() })).stdout.split('|');
    assert.equal(taken[0], 'from the run');
    assert.equal(await realpath(taken[1] ?? ''), await realpath(tmpdir()));
    assert.deepEqual(own, ['from the request', process.cwd()]);
  });

  it('writes the request input to the program stdin and closes it', async () => {
    const echo = ['-e', 'let s = ""; process.stdin.on("data", (c) => { s += c; }); process.stdin.on("end", () => process.stdout.write(`[${s}]`))'];
    const result = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: echo, input: '{"id":1}\n' });
    assert.equal(result.stdout, '[{"id":1}\n]');
  });

  it('gives a program no stdin when the request sets no input', async () => {
    const probe = ['-e', 'let s = ""; process.stdin.on("data", (c) => { s += c; }); process.stdin.on("end", () => process.stdout.write(`[${s}]`))'];
    const result = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: probe });
    assert.equal(result.stdout, '[]');
  });

  it('ends a program that exits without reading its input like any other', async () => {
    const result = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: ['-e', 'process.exitCode = 4'], input: 'x'.repeat(1024 * 1024) });
    assert.deepEqual(result.end, { kind: 'exited', code: 4 });
  });

  it('tells the pid of each program it started, and of none that could not start', async () => {
    const pids: number[] = [];
    const runner = nodeProgramRunner(LIMIT_MS, undefined, { started: (pid) => pids.push(pid) });
    const { stdout } = await runner({ program: process.execPath, args: ['-e', 'process.stdout.write(String(process.pid))'] });
    await assert.rejects(runner({ program: 'teamrig-no-such-program', args: [] }), { code: 'ENOENT' });
    assert.deepEqual(pids, [Number(stdout)]);
  });

  it('rejects when the program is not there', async () => {
    await assert.rejects(nodeProgramRunner(LIMIT_MS)({ program: 'teamrig-no-such-program', args: [] }), { code: 'ENOENT' });
  });

  it('stops a program that outlives its time limit, gives the signal and marks the run as cut', async () => {
    const result = await nodeProgramRunner(200)({ program: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] });
    assert.deepEqual(result, { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '', cut: true });
  });

  it('marks no run that ends by itself as cut, stopped by a signal or not', async () => {
    const done = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: ['-e', 'process.stdout.write("all")'] });
    assert.deepEqual(done, { end: { kind: 'exited', code: 0 }, stdout: 'all', stderr: '' });
    const stopped = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: ['-e', 'process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1000)'] });
    assert.equal('cut' in stopped, false);
  });

  it('ends at its time limit a run whose program exited but left a child holding its output open', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'teamrig-program-runner-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const wrote = join(dir, 'program');
    // The program prints its child's pid, writes itself down and exits; the child keeps the inherited stdout for a minute.
    const leave = [
      '-e',
      `const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "inherit", detached: true }); c.unref(); process.stdout.write(String(c.pid)); ${WRITE_PROCESS_SCRIPT}`,
      'program',
      wrote,
    ];
    // The limit passes only once the program has exited, however long a loaded host takes to start it (T7047).
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const run = nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: leave });
    await programExited(wrote);
    // One turn of the event loop, so the runner has read what the program printed.
    await nextTurn();
    const limitAt = Date.now();
    t.mock.timers.tick(LIMIT_MS);
    const result = await run;
    const took = Date.now() - limitAt;
    // Checked before the kill: an empty output would read as pid 0, this process itself.
    assert.match(result.stdout, /^\d+$/u);
    process.kill(Number(result.stdout));
    assert.deepEqual(result.end, { kind: 'exited', code: 0 });
    assert.equal(result.cut, true);
    assert.ok(took < 20_000, `the run ended ${took} ms after its limit`);
  });

  it('stops a program that prints more than its cap, stdout and stderr together, and uses none of it', async () => {
    const flood = ['-e', 'process.stderr.write("e".repeat(2048)); setInterval(() => process.stdout.write("o".repeat(1024)), 5)'];
    await assert.rejects(
      nodeProgramRunner(LIMIT_MS, 4096)({ program: process.execPath, args: flood }),
      new ProgramOutputCapError(process.execPath, 4096),
    );
  });

  it('gives all of an output that fits its cap exactly', async () => {
    const fits = ['-e', 'process.stdout.write("o".repeat(4000)); process.stderr.write("e".repeat(96))'];
    const result = await nodeProgramRunner(LIMIT_MS, 4096)({ program: process.execPath, args: fits });
    assert.deepEqual(result, { end: { kind: 'exited', code: 0 }, stdout: 'o'.repeat(4000), stderr: 'e'.repeat(96) });
  });

  it('reads whole a character that arrives split across two chunks', async () => {
    const split = ['-e', 'const b = Buffer.from("é"); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 200)'];
    const result = await nodeProgramRunner(LIMIT_MS, 4096)({ program: process.execPath, args: split });
    assert.equal(result.stdout, 'é');
  });

  it('gives stdout byte for byte when the request asks for latin1', async () => {
    const all = ['-e', 'process.stdout.write(Buffer.from(Array.from({ length: 256 }, (_, i) => i)))'];
    const result = await nodeProgramRunner(LIMIT_MS)({ program: process.execPath, args: all, stdoutAs: 'latin1' });
    assert.deepEqual([...Buffer.from(result.stdout, 'latin1')], Array.from({ length: 256 }, (_, i) => i));
  });

  it('names the program and the cap in the error of a stopped run', () => {
    assert.equal(new ProgramOutputCapError('gh', 4096).message, 'gh printed more than 4096 bytes, so teamrig stopped it and used none of it');
  });
});
