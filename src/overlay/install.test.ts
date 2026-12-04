import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FakeFolderRunner, FOLDER_RUN_OK, type FolderAnswer } from '../testing/fake-folder-runner.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { MemoryKitTree } from '../testing/memory-kit-tree.ts';
import { OVERLAY_PINS, overlayLockText, overlayPackageText } from './delivery-lock.ts';
import type { FolderRun } from './folder-runner.ts';
import { installOverlay, lastLines, LOAD_CHECK_SCRIPT, NPM_CI_ARGS, STAGING_STALE_MS, type OverlayInstallRequest } from './install.ts';
import { installedRecordOf, overlayFolderOf, overlayHomeOf } from './installed.ts';

const KIT = '/kit';
const HOME = overlayHomeOf(KIT);
const FOLDER = overlayFolderOf(KIT);
/** The install's start, as its clock reads it. */
const T0 = 1_800_000_000_000;
const STAGING = join(HOME, `.staging-${T0}-s1`);
const NODE = '/usr/bin/node';
const NPM_CLI = '/usr/lib/node_modules/npm/bin/npm-cli.js';
const ENV = { PATH: '/usr/bin', LANG: 'C.UTF-8' };

/** npm's record of an install of `pins`, as npm ci leaves it. */
function recordOf(pins: readonly { name: string; version: string; integrity: string }[] = OVERLAY_PINS): string {
  const packages: Record<string, unknown> = { '': { name: 'teamrig-overlay' } };
  for (const pin of pins) {
    packages[`node_modules/${pin.name}`] = { version: pin.version, integrity: pin.integrity };
  }
  return JSON.stringify({ name: 'teamrig-overlay', lockfileVersion: 3, packages });
}

function request(platform: NodeJS.Platform = 'linux'): OverlayInstallRequest {
  return { kitHome: KIT, npm: { command: NODE, prefix: [NPM_CLI] }, node: NODE, platform, env: ENV };
}

const isCi = (run: FolderRun): boolean => run.args[1] === 'ci';

/** A machine whose npm ci leaves `record` (null: none) in the folder it runs in, and whose other steps answer `other`. */
function rig(record: string | null = recordOf(), other: FolderAnswer = () => FOLDER_RUN_OK, ci: FolderAnswer = () => FOLDER_RUN_OK) {
  const files = new MemoryFiles();
  const tree = new MemoryKitTree(files);
  const runner = new FakeFolderRunner(async (run) => {
    if (!isCi(run)) return other(run);
    const answer = await ci(run);
    if (!(answer instanceof Error) && answer.end.kind === 'exited' && answer.end.code === 0 && record !== null) {
      await files.write(installedRecordOf(run.cwd), record);
    }
    return answer;
  });
  const clock = { at: T0, now(): number { return this.at; } };
  const ports = { files, tree, runner: runner.run, stagingName: () => 's1', clock };
  return { files, tree, runner, ports, clock };
}

const failedWith = (code: number, stderr: string) => ({ end: { kind: 'exited' as const, code }, stdout: '', stderr });

describe('installOverlay', () => {
  it('runs npm ci with the pinned flags in a staging folder, rebuilds node-pty on Linux, checks the load, then moves it into place', async () => {
    const { files, runner, ports } = rig();
    const report = await installOverlay(ports, request('linux'));
    assert.deepEqual(report, { cleared: [], outcome: { kind: 'installed', folder: FOLDER } });
    assert.deepEqual(
      runner.runs.map((run) => [run.program, run.args, run.cwd]),
      [
        [NODE, [NPM_CLI, ...NPM_CI_ARGS], STAGING],
        [NODE, [NPM_CLI, 'rebuild', 'node-pty'], STAGING],
        [NODE, ['-e', LOAD_CHECK_SCRIPT, STAGING], STAGING],
      ],
    );
    assert.deepEqual(NPM_CI_ARGS, ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund']);
    assert.ok(runner.runs.every((run) => run.env === ENV), 'the environment is passed as it is');
    assert.equal(files.get(join(FOLDER, 'package.json')), overlayPackageText());
    assert.equal(files.get(join(FOLDER, 'package-lock.json')), overlayLockText());
    assert.deepEqual(await files.list(HOME), [FOLDER.slice(HOME.length + 1)]);
  });

  it('runs no build step on Windows or macOS, where node-pty ships prebuilt', async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const { runner, ports } = rig();
      const report = await installOverlay(ports, request(platform));
      assert.equal(report.outcome.kind, 'installed');
      assert.deepEqual(runner.runs.map((run) => run.args[0] === '-e' ? 'load' : run.args[1]), ['ci', 'load']);
    }
  });

  it('runs nothing when the pinned install is there already', async () => {
    const { files, runner, ports } = rig();
    await files.write(installedRecordOf(FOLDER), recordOf());
    const report = await installOverlay(ports, request());
    assert.deepEqual(report.outcome, { kind: 'present', folder: FOLDER });
    assert.equal(runner.runs.length, 0);
  });

  it('removes the staging folders a stopped install left, and no other folder', async () => {
    const { files, ports } = rig();
    const stale = `.staging-${T0 - STAGING_STALE_MS - 1}-crashed`;
    await files.write(join(HOME, stale, 'package.json'), '{}');
    await files.write(join(HOME, '.staging-unstamped', 'package.json'), '{}');
    await files.write(join(HOME, 'an-older-lock', 'package.json'), '{}');
    const report = await installOverlay(ports, request());
    assert.deepEqual([...report.cleared].sort(), [join(HOME, stale), join(HOME, '.staging-unstamped')].sort());
    assert.ok((await files.list(HOME)).includes('an-older-lock'));
  });

  it("keeps a staging folder young enough to be another install's live one", async () => {
    const { files, ports } = rig();
    const live = `.staging-${T0 - STAGING_STALE_MS}-live`;
    await files.write(join(HOME, live, 'package.json'), '{}');
    const report = await installOverlay(ports, request());
    assert.deepEqual(report.cleared, []);
    assert.equal(files.get(join(HOME, live, 'package.json')), '{}');
  });

  it("fails on npm's own exit, with the last 20 lines of its message, and leaves no folder", async () => {
    const stderr = Array.from({ length: 30 }, (_, index) => `npm error line ${index}`).join('\n');
    const { files, runner, ports } = rig(null, () => FOLDER_RUN_OK, () => failedWith(1, stderr));
    const report = await installOverlay(ports, request());
    assert.equal(report.outcome.kind, 'failed');
    if (report.outcome.kind !== 'failed') return;
    assert.equal(report.outcome.step, `npm ${NPM_CI_ARGS.join(' ')}`);
    assert.equal(report.outcome.why, 'exited with code 1');
    assert.equal(report.outcome.tail.length, 20);
    assert.equal(report.outcome.tail.at(-1), 'npm error line 29');
    assert.equal(runner.runs.length, 1);
    assert.deepEqual(await files.list(HOME), []);
  });

  it('fails when npm cannot start, leaving no folder', async () => {
    const { files, ports } = rig(null, () => FOLDER_RUN_OK, () => new Error('spawn EACCES'));
    const report = await installOverlay(ports, request());
    assert.equal(report.outcome.kind, 'failed');
    assert.match(report.outcome.kind === 'failed' ? report.outcome.why : '', /could not start: spawn EACCES/);
    assert.deepEqual(await files.list(HOME), []);
  });

  it("fails on the Linux build step's exit, leaving no folder", async () => {
    const { files, ports } = rig(recordOf(), (run) => (run.args[1] === 'rebuild' ? failedWith(1, 'gyp ERR! find Python') : FOLDER_RUN_OK));
    const report = await installOverlay(ports, request('linux'));
    assert.deepEqual(report.outcome, { kind: 'failed', step: 'npm rebuild node-pty', why: 'exited with code 1', tail: ['gyp ERR! find Python'] });
    assert.deepEqual(await files.list(HOME), []);
  });

  it('fails, loading nothing, when npm installed anything but the pins', async () => {
    const other = [{ name: 'node-pty', version: '9.9.9', integrity: 'sha512-other' }, ...OVERLAY_PINS.slice(1)];
    const { files, runner, ports } = rig(recordOf(other));
    const report = await installOverlay(ports, request('win32'));
    assert.equal(report.outcome.kind, 'failed');
    assert.equal(report.outcome.kind === 'failed' ? report.outcome.step : '', 'the install record check');
    assert.equal(runner.runs.length, 1, 'no load check runs');
    assert.deepEqual(await files.list(HOME), []);
  });

  it('fails when npm left no record', async () => {
    const { ports } = rig(null);
    const report = await installOverlay(ports, request('win32'));
    assert.deepEqual(report.outcome, { kind: 'failed', step: 'the install record check', why: 'npm left no install record', tail: [] });
  });

  it('fails when the packages do not load from the staging folder, leaving no folder', async () => {
    const { files, ports } = rig(recordOf(), () => failedWith(1, 'Error: The module was compiled against a different Node.js version'));
    const report = await installOverlay(ports, request('win32'));
    assert.equal(report.outcome.kind === 'failed' ? report.outcome.step : '', 'the load check');
    assert.deepEqual(await files.list(HOME), []);
  });

  it('keeps an install another run finished first, removing its own staging folder', async () => {
    const { files, ports } = rig(recordOf(), async () => {
      await files.write(installedRecordOf(FOLDER), recordOf());
      return FOLDER_RUN_OK;
    });
    const report = await installOverlay(ports, request('win32'));
    assert.deepEqual(report.outcome, { kind: 'present', folder: FOLDER });
    assert.deepEqual(await files.list(HOME), [FOLDER.slice(HOME.length + 1)]);
  });

  it('replaces a folder at the install path that does not verify', async () => {
    const { files, ports } = rig();
    await files.write(join(FOLDER, 'node_modules', 'stray.js'), 'x');
    const report = await installOverlay(ports, request('win32'));
    assert.deepEqual(report.outcome, { kind: 'installed', folder: FOLDER });
    assert.equal(files.get(join(FOLDER, 'node_modules', 'stray.js')), undefined);
    assert.equal(files.get(installedRecordOf(FOLDER)), recordOf());
  });

  it('fails when a held folder at the install path cannot be replaced, leaving it and no staging', async () => {
    const { files, tree, ports } = rig();
    await files.write(join(FOLDER, 'node_modules', 'stray.js'), 'x');
    tree.heldFolders.add(FOLDER);
    const report = await installOverlay(ports, request('win32'));
    assert.equal(report.outcome.kind === 'failed' ? report.outcome.step : '', `the move into ${FOLDER}`);
    assert.deepEqual(await files.list(HOME), [FOLDER.slice(HOME.length + 1)]);
  });
});

describe('installOverlay with a staging folder Windows holds', () => {
  it('still reports the failed step, leaving the held staging folder for the next install to remove', async () => {
    const { files, tree, ports, clock } = rig(recordOf(), () => failedWith(1, 'Error: load failed'));
    tree.heldFolders.add(STAGING);
    const report = await installOverlay(ports, request('win32'));
    assert.equal(report.outcome.kind === 'failed' ? report.outcome.step : '', 'the load check');
    assert.deepEqual(await files.list(HOME), [STAGING.slice(HOME.length + 1)]);
    tree.heldFolders.delete(STAGING);
    clock.at = T0 + STAGING_STALE_MS + 1;
    const next = await installOverlay({ ...ports, stagingName: () => 's2' }, request('win32'));
    assert.deepEqual(next.cleared, [STAGING]);
    assert.ok(!(await files.list(HOME)).includes(STAGING.slice(HOME.length + 1)));
  });

  it('still reports the failed move when neither the install path nor the staging folder can be removed', async () => {
    const { files, tree, ports } = rig();
    await files.write(join(FOLDER, 'node_modules', 'stray.js'), 'x');
    tree.heldFolders.add(FOLDER);
    tree.heldFolders.add(STAGING);
    const report = await installOverlay(ports, request('win32'));
    assert.equal(report.outcome.kind === 'failed' ? report.outcome.step : '', `the move into ${FOLDER}`);
    assert.deepEqual((await files.list(HOME)).sort(), [FOLDER.slice(HOME.length + 1), STAGING.slice(HOME.length + 1)].sort());
  });
});

describe('lastLines', () => {
  it("reads stderr, else stdout, dropping blank lines", () => {
    assert.deepEqual(lastLines({ stdout: 'out', stderr: 'a\r\n\nb\n' }), ['a', 'b']);
    assert.deepEqual(lastLines({ stdout: 'only out\n', stderr: '  ' }), ['only out']);
    assert.deepEqual(lastLines({ stdout: '', stderr: '1\n2\n3' }, 2), ['2', '3']);
  });
});
