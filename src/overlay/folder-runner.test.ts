import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { nodeFolderRunner } from './folder-runner.ts';

describe('nodeFolderRunner', () => {
  let folder = '';
  before(async () => {
    folder = await realpath(await mkdtemp(join(tmpdir(), 'folder-runner-')));
  });
  after(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('runs the program in the folder with the environment given, reading its exit code and both streams', async () => {
    const script = "process.stdout.write(process.cwd() + '|' + process.env.FOLDER_RUN_PROBE); process.stderr.write('err'); process.exit(4)";
    const result = await nodeFolderRunner()({ program: process.execPath, args: ['-e', script], cwd: folder, env: { ...process.env, FOLDER_RUN_PROBE: 'set' } });
    assert.deepEqual(result.end, { kind: 'exited', code: 4 });
    assert.equal(await realpath(result.stdout.split('|')[0] ?? ''), folder);
    assert.equal(result.stdout.split('|')[1], 'set');
    assert.equal(result.stderr, 'err');
  });

  it('passes each argument whole, never through a shell', async () => {
    const result = await nodeFolderRunner()({ program: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', 'a b & c'], cwd: folder, env: process.env });
    assert.equal(result.stdout, 'a b & c');
  });

  it('keeps only the tail of a long output', async () => {
    const script = "for (let i = 0; i < 200; i++) process.stderr.write('line ' + i + '\\n')";
    const result = await nodeFolderRunner(60_000, 64)({ program: process.execPath, args: ['-e', script], cwd: folder, env: process.env });
    assert.ok(result.stderr.length <= 64);
    assert.match(result.stderr, /line 199\n$/);
  });

  it('rejects when the program cannot start', async () => {
    await assert.rejects(nodeFolderRunner()({ program: join(folder, 'not-there'), args: [], cwd: folder, env: process.env }));
  });

  it('stops a program past its time limit and reads its end as the signal', async () => {
    const result = await nodeFolderRunner(200)({ program: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: folder, env: process.env });
    assert.equal(result.end.kind, 'signal');
  });

  it('leaves nothing holding the process open once a program could not start', () => {
    const runner = pathToFileURL(join(import.meta.dirname, 'folder-runner.ts')).href;
    const script = `const { nodeFolderRunner } = await import(${JSON.stringify(runner)});
await nodeFolderRunner()({ program: ${JSON.stringify(join(folder, 'not-there'))}, args: [], cwd: ${JSON.stringify(folder)}, env: {} }).catch(() => {});`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 20_000, windowsHide: true });
    assert.equal(child.signal, null, 'the process was still open at 20 s');
    assert.equal(child.status, 0);
  });
});
