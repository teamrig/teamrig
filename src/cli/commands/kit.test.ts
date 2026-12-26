import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { hookLauncherProblem } from '../../kit/hook-launcher.ts';
import { kitInstallLockPath } from '../../kit/kit-self-install.ts';
import { KIT_LOCK_BUSY, kitCurrentPath, kitVersionFolder, readKitCurrent } from '../../kit/kit-versions.ts';
import { CliHarness, KIT, type RunOptions } from '../../testing/cli-harness.ts';
import { holderLetsGo, holdFileLock } from '../../testing/held-file-lock.ts';
import { kitReleaseLauncher, writeKeptKitVersion, writeKitRelease } from '../../testing/kit-release.ts';
import { CMD_SHIM_SCRIPT, cliLauncherFolder, cliLauncherPath, cmdShimPath, SH_SHIM_SCRIPT, shShimPath } from '../../restore/cli-launcher.ts';
import { restoreLogPath } from '../../restore/registry.ts';
import { WINDOWS_ENVIRONMENT_KEY } from '../../restore/user-path.ts';
import { FaultyFiles, systemError } from '../../testing/faulty-files.ts';
import { FakeExecutables, FakeUserPath, quietRestore } from '../../testing/fake-restore.ts';
import { MemoryKitTree } from '../../testing/memory-kit-tree.ts';
import { RecordingMark } from '../../testing/recording-mark.ts';
import { RecordingPrivateFolder } from '../../testing/recording-private-folder.ts';
import { kitMarkedPaths } from '../../kit/install-mark.ts';
import { parseVerified, VERIFIED_NAME } from '../../kit/launcher.ts';
import { installLauncherKit } from '../../testing/launcher-kit.ts';
import { MemoryLauncherFiles } from '../../testing/memory-launcher-files.ts';
import { EXIT } from '../runtime.ts';
import { NEW_TERMINAL_NOTE } from './kit.ts';

const KEPT = ['0.505.0', '0.506.0', '0.507.0', '0.508.0', '0.509.0'];
const LOCK = kitInstallLockPath(KIT);

describe('teamrig kit', () => {
  let kit: CliHarness;
  let options: RunOptions;

  /** Keeps every version of KEPT in the kit home and runs `use` once with --yes, so `current` names `version`. */
  async function keptWith(version: string): Promise<void> {
    for (const kept of KEPT) {
      await writeKeptKitVersion(kit.files, KIT, kept);
    }
    const result = await kit.run(['kit', 'use', version, '--yes'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
  }

  /** The restore log's lines, oldest first. */
  function restoreLog(): string[] {
    return (kit.files.get(restoreLogPath(KIT)) ?? '').split('\n').filter((line) => line !== '');
  }

  /** The restore log's stamp for a line written now: the harness clock stands still. */
  function stamp(): string {
    return new Date(kit.clock.now()).toISOString();
  }

  beforeEach(() => {
    kit = new CliHarness();
    options = { kitTree: new MemoryKitTree(kit.files) };
  });

  describe('kit versions', () => {
    it('says no version is installed in an empty kit home', async () => {
      const result = await kit.run(['kit', 'versions'], options);
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(result.stdout, [`no teamrig version is installed in ${KIT}; a session start of the teamrig plugin installs one`]);
    });

    it('lists the kept versions newest first, marking current, its pin and those past the rollback window', async () => {
      await keptWith('0.508.0');
      const result = await kit.run(['kit', 'versions'], options);
      assert.deepEqual(result.stdout, ['0.509.0', '0.508.0  current, pinned  claude-code-plugin', '0.507.0', '0.506.0', '0.505.0  past the rollback window']);
    });

    it('notes a kit home whose records name no current version', async () => {
      await keptWith('0.509.0');
      await kit.files.write(kitCurrentPath(KIT), '../evil\n');
      const result = await kit.run(['kit', 'versions'], options);
      assert.equal(result.stdout.length, KEPT.length + 1);
      assert.match(result.stdout.at(-1) ?? '', /^NOTE no version is current: .*teamrig kit use --latest/u);
    });
  });

  describe('kit use', () => {
    it('previews the move without --yes and writes nothing', async () => {
      await keptWith('0.509.0');
      const before = kit.files.get(kitCurrentPath(KIT));
      const result = await kit.run(['kit', 'use', '0.507.0'], options);
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(result.stdout, ['PREVIEW nothing written (add --yes to write): current 0.509.0 -> 0.507.0, pinned']);
      assert.equal(kit.files.get(kitCurrentPath(KIT)), before);
    });

    it('moves current to a named version and pins it', async () => {
      await keptWith('0.509.0');
      const result = await kit.run(['kit', 'use', '0.507.0', '--yes'], options);
      assert.equal(result.code, EXIT.ok);
      assert.match(result.stdout[0] ?? '', /^WROTE current 0\.507\.0 \(was 0\.509\.0\), pinned: /u);
      const current = await readKitCurrent(kit.files, KIT);
      assert.equal(current?.version, '0.507.0');
      assert.equal(current?.pinned, true);
    });

    it('--latest moves to the newest kept version and clears the pin', async () => {
      await keptWith('0.506.0');
      const result = await kit.run(['kit', 'use', '--latest', '--yes'], options);
      assert.match(result.stdout[0] ?? '', /^WROTE current 0\.509\.0 \(was 0\.506\.0\), no pin$/u);
      assert.equal((await readKitCurrent(kit.files, KIT))?.pinned, false);
    });

    it('writes the kit launcher of the version it moves to, named or --latest, so teamrig on PATH runs it (T7072)', async () => {
      await keptWith('0.509.0');
      assert.equal(kit.files.get(cliLauncherPath(KIT)), kitReleaseLauncher('0.509.0'));
      const named = await kit.run(['kit', 'use', '0.507.0', '--yes'], options);
      assert.equal(named.code, EXIT.ok, named.stdout.join('\n'));
      assert.equal(named.stdout[1], `WROTE ${cliLauncherPath(KIT)}: the kit launcher of teamrig 0.507.0`);
      assert.equal(kit.files.get(cliLauncherPath(KIT)), kitReleaseLauncher('0.507.0'));
      const latest = await kit.run(['kit', 'use', '--latest', '--yes'], options);
      assert.equal(latest.code, EXIT.ok, latest.stdout.join('\n'));
      assert.equal(kit.files.get(cliLauncherPath(KIT)), kitReleaseLauncher('0.509.0'));
      assert.equal(await hookLauncherProblem(kit.files, KIT), undefined);
    });

    it('logs each move and the launcher it wrote to the restore log as kit use, a preview nothing (T7060)', async () => {
      await keptWith('0.509.0');
      const before = restoreLog().length;
      await kit.run(['kit', 'use', '0.507.0', '--yes'], options);
      await kit.run(['kit', 'use', '0.505.0'], options);
      await kit.run(['kit', 'use', '--latest', '--yes'], options);
      assert.deepEqual(restoreLog().slice(before), [
        `${stamp()} kit use: 0.509.0 -> 0.507.0: current, pinned`,
        `${stamp()} kit use: wrote the kit launcher of teamrig 0.507.0`,
        `${stamp()} kit use: 0.507.0 -> 0.509.0: current, no pin`,
        `${stamp()} kit use: wrote the kit launcher of teamrig 0.509.0`,
      ]);
    });

    it('logs a refused move and a launcher it could not write (T7060)', async () => {
      await keptWith('0.509.0');
      await writeKeptKitVersion(kit.files, KIT, '0.504.0', { launcher: false });
      const before = restoreLog().length;
      await kit.run(['kit', 'use', '0.400.0', '--yes'], options);
      await kit.run(['kit', 'use', '0.504.0', '--yes'], options);
      const logged = restoreLog().slice(before);
      assert.equal(logged.length, 3, logged.join('\n'));
      assert.match(logged[0] ?? '', /^\S+ kit use: refused: 0\.400\.0 is not installed; kept: /u);
      assert.equal(logged[1], `${stamp()} kit use: 0.509.0 -> 0.504.0: current, pinned`);
      assert.match(logged[2] ?? '', /^\S+ kit use: the kit launcher is not written: /u);
    });

    it('tells a restore log it cannot append to on stderr, and the move still stands (T7060)', async () => {
      await keptWith('0.509.0');
      const files = new FaultyFiles(kit.files).fail('append', restoreLogPath(KIT), systemError('EACCES'));
      const result = await kit.run(['kit', 'use', '0.507.0', '--yes'], { ...options, files });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok((result.stderr[0] ?? '').startsWith(`NOTE ${restoreLogPath(KIT)} is not written: EACCES`), result.stderr.join('\n'));
      assert.equal((await readKitCurrent(kit.files, KIT))?.version, '0.507.0');
      assert.equal(kit.files.get(cliLauncherPath(KIT)), kitReleaseLauncher('0.507.0'));
    });

    it('fails when the version it moved to ships no kit launcher, saying so', async () => {
      await keptWith('0.509.0');
      await writeKeptKitVersion(kit.files, KIT, '0.504.0', { launcher: false });
      const result = await kit.run(['kit', 'use', '0.504.0', '--yes'], options);
      assert.equal(result.code, EXIT.failed);
      assert.match(result.stdout[1] ?? '', /^NOTE the kit launcher is not written: /u);
      assert.equal((await readKitCurrent(kit.files, KIT))?.version, '0.504.0');
    });

    it('refuses a version that is not kept, and one whose files changed, moving nothing', async () => {
      await keptWith('0.509.0');
      const missing = await kit.run(['kit', 'use', '0.400.0', '--yes'], options);
      assert.equal(missing.code, EXIT.refused);
      assert.match(missing.stdout[0] ?? '', /0\.400\.0 is not installed; kept: 0\.509\.0, /u);
      await kit.files.write(join(kitVersionFolder(KIT, '0.507.0'), 'dist', 'cli', 'main.js'), 'patched\n');
      const damaged = await kit.run(['kit', 'use', '0.507.0'], options);
      assert.equal(damaged.code, EXIT.refused);
      assert.match(damaged.stdout[0] ?? '', /0\.507\.0 is damaged/u);
      assert.equal((await readKitCurrent(kit.files, KIT))?.version, '0.509.0');
    });

    it('names the write that gets a damaged version copied again, which only --yes does (T5522)', async () => {
      await keptWith('0.509.0');
      const record = join(KIT, 'versions', '0.507.0.source.json');
      await kit.files.write(join(kitVersionFolder(KIT, '0.507.0'), 'dist', 'cli', 'main.js'), 'patched\n');
      const preview = await kit.run(['kit', 'use', '0.507.0'], options);
      assert.equal(preview.code, EXIT.refused);
      assert.match(preview.stdout[0] ?? '', /with --yes, teamrig kit use drops its source record, so the next session start/u);
      assert.notEqual(await kit.files.read(record), undefined);
      const written = await kit.run(['kit', 'use', '0.507.0', '--yes'], options);
      assert.equal(written.code, EXIT.refused);
      assert.match(written.stdout[0] ?? '', /its source record is dropped, so the next session start/u);
      assert.equal(await kit.files.read(record), undefined);
      assert.equal((await readKitCurrent(kit.files, KIT))?.version, '0.509.0');
    });

    it('takes one version or --latest, never both nor neither', async () => {
      for (const argv of [['kit', 'use'], ['kit', 'use', '0.507.0', '--latest'], ['kit', 'use', '0.507.0', '0.508.0']]) {
        assert.equal((await kit.run(argv, options)).code, EXIT.usage, argv.join(' '));
      }
    });

    it("waits for a session start's install to let go of the install lock before it checks and writes", async () => {
      await keptWith('0.509.0');
      await holdFileLock(kit, LOCK);
      const seen: Array<string | undefined> = [];
      const result = await kit.run(['kit', 'use', '0.507.0', '--yes'], { ...options, sleep: holderLetsGo(kit, LOCK, kitCurrentPath(KIT), seen) });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual([seen, kit.files.get(kitCurrentPath(KIT)), kit.files.get(LOCK)], [['0.509.0\n'], '0.507.0\n', undefined]);
    });

    it('refuses, moving nothing, while another process holds the install lock past the wait', async () => {
      await keptWith('0.509.0');
      await holdFileLock(kit, LOCK);
      const result = await kit.run(['kit', 'use', '0.507.0', '--yes'], options);
      assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED teamrig kit use: ${KIT_LOCK_BUSY}`]]);
      assert.equal((await readKitCurrent(kit.files, KIT))?.version, '0.509.0');
    });

    it('takes no lock for a preview, so an install in progress never holds it up', async () => {
      await keptWith('0.509.0');
      await holdFileLock(kit, LOCK);
      const result = await kit.run(['kit', 'use', '0.507.0'], options);
      assert.deepEqual([result.code, kit.clock.sleeps], [EXIT.ok, []]);
    });

    it("refuses the write where an agent's host runs it, as a settings writer", async () => {
      await keptWith('0.509.0');
      const result = await kit.run(['kit', 'use', '0.507.0', '--yes'], { ...options, env: { CLAUDECODE: '1' } });
      assert.equal(result.code, EXIT.refused);
      assert.deepEqual(result.stdout, [`REFUSED ${settingsWriteRefusal('kit use', 'CLAUDECODE')}`]);
      assert.equal((await readKitCurrent(kit.files, KIT))?.version, '0.509.0');
    });
  });

  describe('kit prune', () => {
    it('names the versions past the rollback window without --yes, and removes them with it', async () => {
      await keptWith('0.509.0');
      const preview = await kit.run(['kit', 'prune'], options);
      assert.deepEqual(preview.stdout, ['PREVIEW nothing removed (add --yes to remove): removed 2: 0.506.0, 0.505.0']);
      assert.ok(kit.files.get(join(kitVersionFolder(KIT, '0.505.0'), '.claude-plugin', 'plugin.json')) !== undefined);
      const result = await kit.run(['kit', 'prune', '--yes'], options);
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(result.stdout, ['REMOVED 2: 0.506.0, 0.505.0']);
      assert.equal(kit.files.get(join(kitVersionFolder(KIT, '0.505.0'), '.claude-plugin', 'plugin.json')), undefined);
    });

    it('names and removes what stopped installs left, each on its own line', async () => {
      await keptWith('0.509.0');
      await kit.files.write(join(KIT, 'versions', '0.510.0.partial', 'x'), 'x\n');
      await kit.files.write(join(KIT, 'current.4242.1.tmp'), 'x\n');
      const leftovers = `2: ${join('versions', '0.510.0.partial')}, current.4242.1.tmp`;
      const preview = await kit.run(['kit', 'prune'], options);
      assert.deepEqual(preview.stdout, ['PREVIEW nothing removed (add --yes to remove): removed 2: 0.506.0, 0.505.0', `PREVIEW leftovers of stopped installs ${leftovers}`]);
      const result = await kit.run(['kit', 'prune', '--yes'], options);
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(result.stdout, ['REMOVED 2: 0.506.0, 0.505.0', `REMOVED leftovers of stopped installs ${leftovers}`]);
      assert.equal(kit.files.get(join(KIT, 'current.4242.1.tmp')), undefined);
    });

    it('exits failed with a NOTE naming a version a running process holds, removing the rest', async () => {
      const tree = new MemoryKitTree(kit.files);
      await keptWith('0.509.0');
      tree.heldFolders.add(kitVersionFolder(KIT, '0.505.0'));
      const result = await kit.run(['kit', 'prune', '--yes'], { ...options, kitTree: tree });
      assert.deepEqual(
        [result.code, result.stdout],
        [EXIT.failed, ['REMOVED 1: 0.506.0', 'NOTE left for the next prune, a running process holds a file: 0.505.0']],
      );
      assert.ok(kit.files.get(join(kitVersionFolder(KIT, '0.505.0'), '.claude-plugin', 'plugin.json')) !== undefined);
    });

    it("waits for a session start's install to let go of the install lock before it removes anything", async () => {
      await keptWith('0.509.0');
      await holdFileLock(kit, LOCK);
      const oldest = join(kitVersionFolder(KIT, '0.505.0'), '.claude-plugin', 'plugin.json');
      const seen: Array<string | undefined> = [];
      const result = await kit.run(['kit', 'prune', '--yes'], { ...options, sleep: holderLetsGo(kit, LOCK, oldest, seen) });
      assert.deepEqual([result.code, result.stdout], [EXIT.ok, ['REMOVED 2: 0.506.0, 0.505.0']]);
      assert.deepEqual([seen.map((text) => text !== undefined), kit.files.get(oldest)], [[true], undefined]);
    });

    it('refuses, removing nothing, while another process holds the install lock past the wait', async () => {
      await keptWith('0.509.0');
      await holdFileLock(kit, LOCK);
      const result = await kit.run(['kit', 'prune', '--yes'], options);
      assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED teamrig kit prune: ${KIT_LOCK_BUSY}`]]);
      assert.ok(kit.files.get(join(kitVersionFolder(KIT, '0.505.0'), '.claude-plugin', 'plugin.json')) !== undefined);
    });
  });

  describe('kit install', () => {
    /** The running teamrig: a release clone with this version's built client and its kit launcher. */
    const CLONE = join('/', 'srv', 'install', 'teamrig', 'plugins', 'teamrig');
    const SELF = { self: { node: '/usr/bin/node', script: join(CLONE, 'dist', 'cli', 'main.js'), execArgv: [] } };
    const LAUNCHER = kitReleaseLauncher(KIT_VERSION);
    const COMMIT = 'c'.repeat(40);
    const release = ['--tag', `v${KIT_VERSION}`, '--commit', COMMIT];

    /** The user's PATH, which holds no teamrig folder until an install adds one. */
    let userPath: FakeUserPath;
    let executables: FakeExecutables;
    const BIN = cliLauncherFolder(KIT);
    const ADD = `ADD ${BIN} to the user's PATH (${WINDOWS_ENVIRONMENT_KEY} Path), so terminals opened from now on run teamrig`;

    beforeEach(async () => {
      await writeKitRelease(kit.files, CLONE, KIT_VERSION);
      userPath = new FakeUserPath();
      executables = new FakeExecutables();
      options = { ...options, ...SELF, platform: 'win32', restore: { ...quietRestore(), userPath, markExecutable: executables.mark } };
    });

    it('shows the copy and the PATH steps and writes nothing without --yes', async () => {
      const result = await kit.run(['kit', 'install', ...release], options);
      assert.equal(result.code, EXIT.ok);
      assert.match(result.stdout[0] ?? '', new RegExp(`^PREVIEW nothing written .*github-release v${KIT_VERSION} ${COMMIT}.*current no version -> ${KIT_VERSION}`, 'u'));
      assert.ok((result.stdout[0] ?? '').includes(`then write ${cliLauncherPath(KIT)}, the kit launcher, from the copy current names`), result.stdout[0]);
      assert.deepEqual(result.stdout.slice(1), [
        `PREVIEW WRITE ${shShimPath(KIT)}`,
        `PREVIEW WRITE ${cmdShimPath(KIT)}`,
        `PREVIEW ${ADD}`,
      ]);
      assert.deepEqual([kit.files.get(kitCurrentPath(KIT)), kit.files.get(cliLauncherPath(KIT)), kit.files.get(cmdShimPath(KIT))], [undefined, undefined, undefined]);
      assert.deepEqual(userPath.folders, []);
    });

    it('copies the clone in as the named release, names it current, writes the kit launcher and puts teamrig on the PATH', async () => {
      const result = await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(result.stdout, [
        `WROTE current ${KIT_VERSION}: teamrig ${KIT_VERSION} (github-release v${KIT_VERSION} ${COMMIT})`,
        `WROTE ${cliLauncherPath(KIT)}: the kit launcher of teamrig ${KIT_VERSION}`,
        `WRITE ${shShimPath(KIT)}`,
        `WRITE ${cmdShimPath(KIT)}`,
        ADD,
        NEW_TERMINAL_NOTE,
      ]);
      assert.deepEqual((await readKitCurrent(kit.files, KIT))?.source, { kind: 'github-release', tag: `v${KIT_VERSION}`, commit: COMMIT });
      assert.equal(kit.files.get(cliLauncherPath(KIT)), LAUNCHER);
      assert.equal(await hookLauncherProblem(kit.files, KIT), undefined);
      assert.deepEqual([kit.files.get(shShimPath(KIT)), kit.files.get(cmdShimPath(KIT))], [SH_SHIM_SCRIPT, CMD_SHIM_SCRIPT]);
      assert.deepEqual([userPath.folders, executables.marked], [[BIN], [shShimPath(KIT)]]);
    });

    it('makes the kit home user-only before the copy, and says what it wrote or could not change (T7239)', async () => {
      const tightened = new RecordingPrivateFolder((path) => ({ kind: 'tightened', path, from: 0o755 }));
      const result = await kit.run(['kit', 'install', ...release, '--yes'], { ...options, privateFolder: tightened });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(tightened.ensured, [KIT]);
      assert.equal(result.stdout[0], `WROTE tightened the kit home ${KIT} from 755 to 700, so only your account reads it`);
      const foreign = new RecordingPrivateFolder((path) => ({ kind: 'not-owned', path, uid: 0 }));
      const again = await kit.run(['kit', 'install', ...release, '--yes'], { ...options, privateFolder: foreign });
      assert.match(again.stdout[0] ?? '', /^NOTE the kit home .* belongs to uid 0, not to you/u);
    });

    it('makes nothing private without --yes (T7239)', async () => {
      const folder = new RecordingPrivateFolder((path) => ({ kind: 'created', path }));
      await kit.run(['kit', 'install', ...release], { ...options, privateFolder: folder });
      assert.deepEqual(folder.ensured, []);
    });

    it('changes nothing on a second run', async () => {
      await kit.run(['kit', 'install', ...release, '--yes'], options);
      const again = await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.deepEqual(
        [again.code, again.stdout],
        [
          EXIT.ok,
          [
            `UNCHANGED current ${KIT_VERSION} is installed already`,
            `UNCHANGED ${cliLauncherPath(KIT)}: the kit launcher of teamrig ${KIT_VERSION}`,
            `UNCHANGED teamrig is on your PATH already (${WINDOWS_ENVIRONMENT_KEY} Path)`,
          ],
        ],
      );
      assert.deepEqual(userPath.folders, [BIN]);
    });

    it('logs the version it named current and the launcher it wrote as kit install, a run that changed nothing nothing (T7060)', async () => {
      await kit.run(['kit', 'install', ...release, '--yes'], options);
      await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.deepEqual(
        restoreLog().filter((line) => line.includes(' kit install: ')),
        [`${stamp()} kit install: none -> ${KIT_VERSION}: current`, `${stamp()} kit install: wrote the kit launcher of teamrig ${KIT_VERSION}`],
      );
    });

    it('names a damaged kept copy that a second run copies again, before its other lines', async () => {
      await kit.run(['kit', 'install', ...release, '--yes'], options);
      await kit.files.write(join(kitVersionFolder(KIT, KIT_VERSION), 'dist', 'cli', 'main.js'), 'edited\n');
      const again = await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.equal(again.code, EXIT.ok, again.stdout.join('\n'));
      assert.deepEqual(again.stdout.slice(0, 2), [
        'NOTE a damaged kept copy was copied again: files do not match dist/integrity.json: dist/cli/main.js',
        `UNCHANGED current ${KIT_VERSION} is installed already`,
      ]);
      assert.equal(kit.files.get(join(kitVersionFolder(KIT, KIT_VERSION), 'dist', 'cli', 'main.js')), kit.files.get(join(CLONE, 'dist', 'cli', 'main.js')));
    });

    it('writes no cmd shim off Windows, and adds the folder to the PATH there too', async () => {
      const result = await kit.run(['kit', 'install', ...release, '--yes'], { ...options, platform: 'linux' });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(kit.files.get(cmdShimPath(KIT)), undefined);
      assert.deepEqual([kit.files.get(shShimPath(KIT)), userPath.folders], [SH_SHIM_SCRIPT, [BIN]]);
    });

    it('fails naming the PATH step when the user PATH cannot be changed, the install itself kept', async () => {
      userPath.failWith = 'the registry refused the write';
      const result = await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.equal(result.code, EXIT.failed);
      assert.equal(result.stdout.at(-1), `FAILED ${ADD}: the registry refused the write`);
      assert.equal(kit.files.get(cliLauncherPath(KIT)), LAUNCHER);
    });

    it('keeps a pinned current, naming the pin, and writes the launcher the pinned version ships', async () => {
      await keptWith('0.507.0');
      const result = await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.match(result.stdout[0] ?? '', /^NOTE teamrig pinned at 0\.507\.0; /u);
      assert.equal(kit.files.get(kitCurrentPath(KIT)), '0.507.0\n');
      // The PATH step keeps the pinned version's launcher, never this client's.
      assert.equal(kit.files.get(cliLauncherPath(KIT)), kitReleaseLauncher('0.507.0'));
      assert.deepEqual(userPath.folders, [cliLauncherFolder(KIT)]);
    });

    it('fails naming the launcher when the current version ships none', async () => {
      await keptWith('0.507.0');
      await writeKeptKitVersion(kit.files, KIT, '0.507.0', { launcher: false });
      const result = await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.equal(result.code, EXIT.failed);
      assert.match(result.stdout.at(-1) ?? '', /^NOTE the kit launcher is not written: teamrig 0\.507\.0 in the kit home ships no /u);
    });

    it('refuses a client with no integrity list, writing nothing', async () => {
      const source = join('/', 'srv', 'src', 'teamrig', 'plugins', 'teamrig');
      const result = await kit.run(['kit', 'install', ...release, '--yes'], { ...options, self: { node: '/usr/bin/node', script: join(source, 'dist', 'cli', 'main.js'), execArgv: [] } });
      assert.equal(result.code, EXIT.refused);
      assert.match(result.stdout[0] ?? '', /^REFUSED teamrig kit install: .* holds no integrity list/u);
      assert.equal(kit.files.get(kitCurrentPath(KIT)), undefined);
    });

    it('refuses a tag that is not this teamrig version and a commit that is not 40 hex characters', async () => {
      const wrongTag = await kit.run(['kit', 'install', '--tag', 'v0.400.0', '--commit', COMMIT, '--yes'], options);
      const shortCommit = await kit.run(['kit', 'install', '--tag', `v${KIT_VERSION}`, '--commit', 'abc123', '--yes'], options);
      const noCommit = await kit.run(['kit', 'install', '--tag', `v${KIT_VERSION}`], options);
      assert.deepEqual([wrongTag.code, shortCommit.code, noCommit.code], [EXIT.usage, EXIT.usage, EXIT.usage]);
      assert.equal(kit.files.get(kitCurrentPath(KIT)), undefined);
    });

    it('refuses its write where an agent runs it', async () => {
      const result = await kit.run(['kit', 'install', ...release, '--yes'], { ...options, env: { CLAUDECODE: '1' } });
      assert.deepEqual(result.stdout, [`REFUSED ${settingsWriteRefusal('kit install', 'CLAUDECODE')}`]);
    });

    it('refuses, writing nothing, while another process holds the install lock past the wait', async () => {
      await holdFileLock(kit, LOCK);
      const result = await kit.run(['kit', 'install', ...release, '--yes'], options);
      assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED teamrig kit install: ${KIT_LOCK_BUSY}`]]);
    });
  });
});

describe("teamrig kit: the install's read-only mark (T5828)", () => {
  const MARKED = kitMarkedPaths(KIT)
    .map((marked) => marked.path)
    .join(' ');

  it('kit use lifts the mark while it names the version and sets it again after', async () => {
    const kit = new CliHarness();
    const mark = new RecordingMark();
    await writeKeptKitVersion(kit.files, KIT, '0.509.0');
    const result = await kit.run(['kit', 'use', '0.509.0', '--yes'], { kitTree: new MemoryKitTree(kit.files), installMark: mark });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(mark.log, [`lift ${MARKED}`, `set ${MARKED}`]);
  });

  it('seeds the launcher speed cache under the lifted mark, which the launcher alone cannot write (T7214)', async () => {
    const kit = new CliHarness();
    const launcherFiles = installLauncherKit(new MemoryLauncherFiles(), KIT, '0.510.0');
    await writeKeptKitVersion(kit.files, KIT, '0.509.0');
    const result = await kit.run(['kit', 'use', '0.509.0', '--yes'], { kitTree: new MemoryKitTree(kit.files), installMark: new RecordingMark(), launcherFiles });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.ok(parseVerified(launcherFiles.text(join(kitVersionFolder(KIT, '0.510.0'), VERIFIED_NAME))));
  });

  it('tells a mark it could not set again on stderr, and the change still stands', async () => {
    const kit = new CliHarness();
    const mark = new RecordingMark();
    mark.failSet = true;
    await writeKeptKitVersion(kit.files, KIT, '0.509.0');
    const result = await kit.run(['kit', 'use', '0.509.0', '--yes'], { kitTree: new MemoryKitTree(kit.files), installMark: mark });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stderr, ['NOTE set refused; the next teamrig kit change sets it again']);
    assert.equal(await kit.files.read(kitCurrentPath(KIT)), '0.509.0\n');
  });

  it('lifts nothing when a session start holds the install lock', async () => {
    const kit = new CliHarness();
    const mark = new RecordingMark();
    await writeKeptKitVersion(kit.files, KIT, '0.509.0');
    await holdFileLock(kit, LOCK);
    const result = await kit.run(['kit', 'use', '0.509.0', '--yes'], { kitTree: new MemoryKitTree(kit.files), installMark: mark });
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(mark.log, []);
  });
});
