import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ProgramSearchDeps } from '../open/host-program.ts';
import { FakePathProbe } from '../testing/fake-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { bundledNpmScripts, findNpm } from './npm-program.ts';

const WINDOWS_NODE = 'C:\\Program Files\\nodejs\\node.exe';
const WINDOWS_SCRIPT = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
const LINUX_NODE = '/usr/local/bin/node';
const LINUX_SCRIPT = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';

function deps(platform: NodeJS.Platform, node: string, files: MemoryFiles, probe = new FakePathProbe(), env: Record<string, string> = {}): ProgramSearchDeps {
  return { env, platform, probe, files, node };
}

describe('bundledNpmScripts', () => {
  it('names npm-cli.js in node_modules beside node.exe on Windows, and in lib/node_modules above bin elsewhere', () => {
    assert.deepEqual(bundledNpmScripts(WINDOWS_NODE, 'win32'), [WINDOWS_SCRIPT]);
    assert.deepEqual(bundledNpmScripts(LINUX_NODE, 'linux'), [LINUX_SCRIPT]);
    assert.deepEqual(bundledNpmScripts('/opt/homebrew/bin/node', 'darwin'), ['/opt/homebrew/lib/node_modules/npm/bin/npm-cli.js']);
  });
});

describe('findNpm', () => {
  it('starts the npm script beside node.exe with that node on Windows, never npm.cmd', async () => {
    const found = await findNpm(deps('win32', WINDOWS_NODE, new MemoryFiles({ [WINDOWS_SCRIPT]: '' })));
    assert.deepEqual(found, { kind: 'found', program: { command: WINDOWS_NODE, prefix: [WINDOWS_SCRIPT] } });
  });

  it('starts the npm script of the Node.js install on Linux', async () => {
    const found = await findNpm(deps('linux', LINUX_NODE, new MemoryFiles({ [LINUX_SCRIPT]: '' })));
    assert.deepEqual(found, { kind: 'found', program: { command: LINUX_NODE, prefix: [LINUX_SCRIPT] } });
  });

  it('falls back to npm on PATH when no npm ships beside Node.js', async () => {
    const probe = new FakePathProbe({ files: ['/opt/npm/bin/npm'] });
    const found = await findNpm(deps('linux', LINUX_NODE, new MemoryFiles(), probe, { PATH: '/opt/npm/bin' }));
    assert.equal(found.kind, 'found');
    assert.equal(found.kind === 'found' ? found.program.prefix.length : -1, 0);
  });

  it('answers missing when npm is neither beside Node.js nor on PATH', async () => {
    const found = await findNpm(deps('linux', LINUX_NODE, new MemoryFiles(), new FakePathProbe(), { PATH: '/opt/npm/bin' }));
    assert.deepEqual(found, { kind: 'missing', skipped: [] });
  });
});
