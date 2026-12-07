import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PIPE_DRAIN_MS, stepOutputOf } from './step-output.ts';

describe('stepOutputOf', () => {
  let dir = '';

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'teamrig-step-output-'));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('hands a step with no log this process’s own output, with nothing to close or follow', async () => {
    assert.equal(stepOutputOf('win32', undefined).stdio, 'inherit');
    const output = stepOutputOf('linux', undefined);
    assert.equal(output.stdio, 'inherit');
    output.spawned();
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await output.follow(child);
    await new Promise((resolve) => child.once('close', resolve));
  });

  it('pipes a logged step’s output on Windows, never an append-only handle git’s sh cannot write to (T6688)', () => {
    assert.deepEqual(stepOutputOf('win32', join(dir, 'win.log')).stdio, ['ignore', 'pipe', 'pipe']);
  });

  it('appends a piped step’s output and errors to its log, after what it holds, before it reports the end', async () => {
    const log = join(dir, 'piped.log');
    await writeFile(log, 'before\n');
    const output = stepOutputOf('win32', log);
    const child = spawn(process.execPath, ['-e', "console.log('out'); console.error('err')"], { stdio: output.stdio });
    output.spawned();
    await output.follow(child);
    const lines = (await readFile(log, 'utf8')).split(/\r?\n/).filter((line) => line !== '');
    assert.deepEqual([lines[0], [...lines.slice(1)].sort()], ['before', ['err', 'out']]);
  });

  it('ends a piped log once when the program fails to start', async () => {
    const log = join(dir, 'no-start.log');
    const output = stepOutputOf('win32', log);
    const child = spawn(join(dir, 'no-such-program'), [], { stdio: output.stdio });
    child.on('error', () => undefined);
    output.spawned();
    await output.follow(child);
    assert.equal(await readFile(log, 'utf8'), '');
  });

  it('loses only the output, never the end, when the log cannot be written', async () => {
    const output = stepOutputOf('win32', join(dir, 'missing-folder', 'step.log'));
    const child = spawn(process.execPath, ['-e', "console.log('out')"], { stdio: output.stdio });
    output.spawned();
    await output.follow(child);
  });

  it('stops following a program the step left running once the drain time after its end passes', async () => {
    const output = stepOutputOf('win32', join(dir, 'leftover.log'));
    // The shell hands the leftover the step's own pipes: cmd's start /b on Windows, a background job on POSIX.
    const idle = `"${process.execPath}" -e "setTimeout(() => undefined, 10000)"`;
    const command = process.platform === 'win32' ? `start /b "" ${idle}` : `${idle} &`;
    const child = spawn(command, { shell: true, stdio: output.stdio });
    output.spawned();
    const startedAt = Date.now();
    await output.follow(child);
    assert.ok(Date.now() - startedAt < PIPE_DRAIN_MS + 5_000, `followed for ${Date.now() - startedAt} ms`);
  });

  it('hands a logged step on POSIX an append handle on the log, closed here once the child has it', () => {
    const output = stepOutputOf('linux', join(dir, 'posix.log'));
    const [input, out, err] = Array.isArray(output.stdio) ? output.stdio : [];
    assert.equal(input, 'ignore');
    assert.equal(typeof out, 'number');
    assert.equal(err, out);
    output.spawned();
  });
});
