import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { OVERLAY_PINS, OVERLAY_UNPACKED_MB } from '../../overlay/delivery-lock.ts';
import type { FolderRun } from '../../overlay/folder-runner.ts';
import { LOAD_CHECK_SCRIPT, NPM_CI_ARGS, STAGING_PREFIX } from '../../overlay/install.ts';
import { installedRecordOf, overlayFolderOf, overlayHomeOf } from '../../overlay/installed.ts';
import { PACKAGES_NOT_INSTALLED, type OverlayPorts } from '../../overlay/overlay-ports.ts';
import { CliHarness, KIT, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeFolderRunner, FOLDER_RUN_OK, type FolderAnswer } from '../../testing/fake-folder-runner.ts';
import { FakePathProbe } from '../../testing/fake-processes.ts';
import { FakeHostTerminal } from '../../testing/fake-pty.ts';
import { FakeTerminal } from '../../testing/fake-terminal.ts';
import { MemoryKitTree } from '../../testing/memory-kit-tree.ts';
import { bundledNpmScripts } from '../../overlay/npm-program.ts';
import { npmLinesOf } from './overlay-install.ts';

const NODE = '/usr/bin/node';
const FOLDER = overlayFolderOf(KIT);
const HOME = overlayHomeOf(KIT);
/** The staging folder the harness's first install makes: stamped with its clock's start, then its first id. */
const stagingOf = (kit: CliHarness): string => join(HOME, `${STAGING_PREFIX}${kit.clock.now()}-id-1`);

/** npm's record of the pinned install, as npm ci leaves it. */
function record(): string {
  const packages: Record<string, unknown> = { '': { name: 'teamrig-overlay' } };
  for (const pin of OVERLAY_PINS) {
    packages[`node_modules/${pin.name}`] = { version: pin.version, integrity: pin.integrity };
  }
  return JSON.stringify({ name: 'teamrig-overlay', lockfileVersion: 3, packages });
}

const isCi = (run: FolderRun): boolean => run.args[1] === 'ci';

/** npm's own script beside Node.js on `platform`. */
const npmCliOf = (platform: NodeJS.Platform): string => bundledNpmScripts(NODE, platform)[0] ?? '';

/** A machine on `platform` with npm beside Node.js (unless not `npmBeside`), whose npm ci leaves the pinned record and whose steps answer `answer`. */
function rig(kit: CliHarness, platform: NodeJS.Platform, answer: FolderAnswer = () => FOLDER_RUN_OK, npmBeside = true) {
  const runner = new FakeFolderRunner(async (run) => {
    const result = await answer(run);
    if (isCi(run) && !(result instanceof Error) && result.end.kind === 'exited' && result.end.code === 0) {
      await kit.files.write(installedRecordOf(run.cwd), record());
    }
    return result;
  });
  const overlay: OverlayPorts = { packages: async () => PACKAGES_NOT_INSTALLED, host: new FakeHostTerminal(), plain: new FakeTerminal(true), runner: runner.run };
  const options: RunOptions = {
    overlay,
    kitTree: new MemoryKitTree(kit.files),
    self: { node: NODE, script: '/opt/teamrig/dist/cli/main.js', execArgv: [] },
    probe: new FakePathProbe({ folders: [], files: [] }),
    env: { PATH: '/usr/bin' },
    platform,
  };
  return { runner, options, ready: npmBeside ? kit.files.write(npmCliOf(platform), '') : Promise.resolve() };
}

describe('teamrig overlay install', () => {
  it('previews the pins, their size, the folder and the npm lines, running nothing', async () => {
    const kit = new CliHarness();
    const { runner, options, ready } = rig(kit, 'linux');
    await ready;
    const result = await kit.run(['overlay', 'install'], options);
    assert.equal(result.code, 0, result.stderr.join('\n'));
    const text = result.stdout.join('\n');
    for (const pin of OVERLAY_PINS) assert.match(text, new RegExp(`${pin.name}@${pin.version.replaceAll('.', '\\.')}`));
    assert.match(text, new RegExp(`about ${OVERLAY_UNPACKED_MB} MB unpacked`));
    assert.ok(text.includes(FOLDER), text);
    assert.ok(text.includes(`npm ${NPM_CI_ARGS.join(' ')}`), text);
    assert.match(text, /^PREVIEW nothing installed \(add --yes to install\)/);
    assert.equal(runner.runs.length, 0);
    assert.equal(await kit.files.read(installedRecordOf(FOLDER)), undefined);
  });

  it('names the Linux build step only on Linux', () => {
    assert.deepEqual(npmLinesOf('linux'), [`npm ${NPM_CI_ARGS.join(' ')}`, 'npm rebuild node-pty']);
    assert.deepEqual(npmLinesOf('win32'), [`npm ${NPM_CI_ARGS.join(' ')}`]);
    assert.deepEqual(npmLinesOf('darwin'), [`npm ${NPM_CI_ARGS.join(' ')}`]);
  });

  it('with --yes installs through the npm beside Node.js in a staging folder and moves it into place', async () => {
    const kit = new CliHarness();
    const { runner, options, ready } = rig(kit, 'win32');
    await ready;
    const result = await kit.run(['overlay', 'install', '--yes'], options);
    assert.equal(result.code, 0, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [`INSTALLED ${FOLDER}: teamrig run now shows the task view`]);
    assert.deepEqual(
      runner.runs.map((run) => [run.program, run.args[0], run.cwd]),
      [
        [NODE, npmCliOf('win32'), stagingOf(kit)],
        [NODE, '-e', stagingOf(kit)],
      ],
    );
    assert.equal(runner.runs[1]?.args[1], LOAD_CHECK_SCRIPT);
    assert.notEqual(await kit.files.read(installedRecordOf(FOLDER)), undefined);
  });

  it('leaves an install already there as it is, in the preview and with --yes', async () => {
    const kit = new CliHarness();
    const { runner, options, ready } = rig(kit, 'linux');
    await ready;
    await kit.files.write(installedRecordOf(FOLDER), record());
    const preview = await kit.run(['overlay', 'install'], options);
    assert.deepEqual(preview.stdout, [`UNCHANGED ${FOLDER}: the pinned packages are installed already`]);
    const done = await kit.run(['overlay', 'install', '--yes'], options);
    assert.equal(done.code, 0);
    assert.deepEqual(done.stdout, [`UNCHANGED ${FOLDER}: the pinned packages are installed already`]);
    assert.equal(runner.runs.length, 0);
  });

  it("removes a stopped install's staging folder first, saying so", async () => {
    const kit = new CliHarness();
    const { options, ready } = rig(kit, 'darwin');
    await ready;
    const leftover = join(HOME, `${STAGING_PREFIX}old`);
    await kit.files.write(join(leftover, 'package.json'), '{}');
    const result = await kit.run(['overlay', 'install', '--yes'], options);
    assert.equal(result.code, 0, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [`REMOVED ${leftover}: a stopped install left it`, `INSTALLED ${FOLDER}: teamrig run now shows the task view`]);
  });

  it("exits 1 naming the failed step with its last lines, installing nothing", async () => {
    const kit = new CliHarness();
    const failed = { end: { kind: 'exited' as const, code: 1 }, stdout: '', stderr: 'npm error code E404\nnpm error 404 Not Found' };
    const { options, ready } = rig(kit, 'win32', (run) => (isCi(run) ? failed : FOLDER_RUN_OK));
    await ready;
    const result = await kit.run(['overlay', 'install', '--yes'], options);
    assert.equal(result.code, 1);
    assert.deepEqual(result.stdout, [`FAILED npm ${NPM_CI_ARGS.join(' ')}: exited with code 1`, '  npm error code E404', '  npm error 404 Not Found']);
    assert.equal(await kit.files.read(installedRecordOf(FOLDER)), undefined);
  });

  it('is refused when no npm is beside Node.js or on PATH, running nothing', async () => {
    const kit = new CliHarness();
    const { runner, options } = rig(kit, 'linux', () => FOLDER_RUN_OK, false);
    const result = await kit.run(['overlay', 'install', '--yes'], options);
    assert.equal(result.code, 2);
    assert.match([...result.stdout, ...result.stderr].join('\n'), /npm was found neither beside the Node\.js running teamrig/);
    assert.equal(runner.runs.length, 0);
  });
});
