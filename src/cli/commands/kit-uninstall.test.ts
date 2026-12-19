import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { loadShippedHosts, type HostSource } from '../../composition/host-ports.ts';
import { isRecord } from '../../core/guards.ts';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import { kitAutoUpdatePath } from '../../kit/kit-auto-update.ts';
import { kitInstallLockPath } from '../../kit/kit-self-install.ts';
import { KIT_LOCK_BUSY, kitCurrentPath, kitCurrentRecordPath, kitVersionFolder, kitVersionsFolder } from '../../kit/kit-versions.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { CMD_SHIM_SCRIPT, cliLauncherFolder, cliLauncherPath, cmdShimPath, SH_SHIM_SCRIPT, shShimPath } from '../../restore/cli-launcher.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { CliHarness, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeUserPath, quietRestore } from '../../testing/fake-restore.ts';
import { holdFileLock } from '../../testing/held-file-lock.ts';
import { seedKitHome } from '../../testing/kit-home.ts';
import { MemoryKitTree } from '../../testing/memory-kit-tree.ts';
import { EXIT } from '../runtime.ts';

const PLUGIN_HOOKS_TEXT = readFileSync(new URL('../../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8');
/** The quiet world's CLI runs from /opt/teamrig/dist/cli/main.js, so its plugin root is /opt/teamrig. */
const PLUGIN_HOOKS = '/opt/teamrig/hooks/hooks.json';
const CODEX_HOME = '/srv/codex';
const CODEX_HOOKS = '/srv/codex/hooks.json';
/** An absolute kit home on every OS, as the launcher path a Codex line names must be. */
const KIT_HOME = resolve('/', 'kit-home');
const VERSION = '0.510.0';
const PERSONS_HANDLER = { type: 'command', command: 'echo done', timeout: 5 };
const PERSONS = { hooks: { Stop: [{ hooks: [PERSONS_HANDLER] }] } };
const TEAM_FILE = join(KIT_HOME, 'teams', 'alpha', 'config.json');
const PREVIEW = 'PREVIEW nothing removed (add --yes to remove)';
const STAYS = `NOTE ${join(KIT_HOME, 'teams')}, the backups and the install clone stay; a host's teamrig plugin installs teamrig again at its next session start, so remove the plugin first`;
const BIN = cliLauncherFolder(KIT_HOME);
/** A folder of the person's own on the PATH, which the uninstall must keep. */
const PERSONS_FOLDER = resolve('/', 'tools', 'bin');

const shipped = Object.values(await loadShippedHosts(hostDeps().run)).map((entry) => entry.ports);
const codex: HostSource | undefined = shipped.find((source) => {
  const { userHooks } = source(hostDeps());
  return !isUnsupported(userHooks) && userHooks.host === 'codex';
});

/** `text` matched as it is inside a pattern: a Windows path's backslashes and dots taken literally. */
function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The commands of every handler in a hooks file's text. */
function handlerCommands(text: string | undefined): readonly string[] {
  const file: unknown = JSON.parse(text ?? '{}');
  if (!isRecord(file) || !isRecord(file['hooks'])) return [];
  return Object.values(file['hooks']).flatMap((groups) =>
    Array.isArray(groups)
      ? groups.flatMap((group) => (isRecord(group) && Array.isArray(group['hooks']) ? group['hooks'].flatMap((handler) => (isRecord(handler) && typeof handler['command'] === 'string' ? [handler['command']] : [])) : []))
      : [],
  );
}

describe('teamrig kit uninstall', () => {
  let kit: CliHarness;
  let tree: MemoryKitTree;
  let userPath: FakeUserPath;

  function options(env: Readonly<Record<string, string>> = {}): RunOptions {
    assert.ok(codex, 'no shipped host keeps a hooks file of the person');
    return {
      shippedHosts: { 'codex-cli': { name: 'Some CLI', ports: codex, sessionVariables: { marks: [], identity: [] }, repoGlobs: [] } },
      env: { CODEX_HOME, TEAMRIG_HOME: KIT_HOME, ...env },
      kitTree: tree,
      restore: { ...quietRestore(), userPath },
    };
  }

  /** The kit home after a session start and the person's Codex hooks file after `setup hooks --host codex --yes`. */
  beforeEach(async () => {
    kit = new CliHarness();
    tree = new MemoryKitTree(kit.files);
    userPath = new FakeUserPath([PERSONS_FOLDER, BIN]);
    await kit.files.write(PLUGIN_HOOKS, PLUGIN_HOOKS_TEXT);
    await seedKitHome(kit.files, KIT_HOME, VERSION);
    await kit.files.write(TEAM_FILE, '{}\n');
    await kit.files.write(CODEX_HOOKS, `${JSON.stringify(PERSONS)}\n`);
    const setup = await kit.run(['setup', 'hooks', '--host', 'codex', '--yes'], options());
    assert.equal(setup.code, EXIT.ok, setup.stdout.join('\n'));
  });

  /** What a run must leave as it found: the hooks file, the kit home's records, launcher and version. */
  function installed(): readonly (string | undefined)[] {
    return [kitCurrentPath(KIT_HOME), kitCurrentRecordPath(KIT_HOME), cliLauncherPath(KIT_HOME)].map((path) => kit.files.get(path));
  }

  it('counts what it would take out and removes nothing without --yes', async () => {
    const hooks = kit.files.get(CODEX_HOOKS);
    const before = installed();
    const result = await kit.run(['kit', 'uninstall'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    const [first = ''] = result.stdout;
    assert.ok(first.startsWith(`${PREVIEW} `), first);
    assert.match(first.slice(PREVIEW.length), /^ \/srv\/codex\/hooks\.json: removed [1-9]\d*$/u);
    assert.equal(
      result.stdout[1],
      `${PREVIEW} ${KIT_HOME}: versions 1: ${VERSION}; files 3: ${cliLauncherPath(KIT_HOME)}, ${kitCurrentPath(KIT_HOME)}, ${kitCurrentRecordPath(KIT_HOME)}`,
    );
    assert.equal(result.stdout[2], `${PREVIEW} ${BIN} from the user's PATH (${userPath.where})`);
    assert.equal(result.stdout[3], STAYS);
    assert.deepEqual([kit.files.get(CODEX_HOOKS), installed(), userPath.folders], [hooks, before, [PERSONS_FOLDER, BIN]]);
  });

  it("names no PATH step where the user's PATH lacks the bin folder", async () => {
    await userPath.remove(BIN);
    const result = await kit.run(['kit', 'uninstall'], options());
    assert.equal(result.stdout[2], STAYS);
    const removed = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(removed.code, EXIT.ok, removed.stdout.join('\n'));
    assert.equal(removed.stdout[2], STAYS);
    assert.deepEqual(userPath.folders, [PERSONS_FOLDER]);
  });

  it("takes teamrig's lines out first, keeping the person's own, then removes the kit home's install and keeps the teams", async () => {
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^WROTE \/srv\/codex\/hooks\.json: removed [1-9]\d*; the old file is at .*codex-hooks.*\.json$/u);
    assert.equal(
      result.stdout[1],
      `REMOVED 5: ${cliLauncherPath(KIT_HOME)}, ${kitCurrentPath(KIT_HOME)}, ${kitCurrentRecordPath(KIT_HOME)}, ${BIN}, ${kitVersionsFolder(KIT_HOME)}`,
    );
    assert.equal(result.stdout[2], `REMOVED ${BIN} from the user's PATH (${userPath.where}); terminals open already keep their PATH`);
    assert.equal(result.stdout[3], STAYS);
    assert.deepEqual(handlerCommands(kit.files.get(CODEX_HOOKS)), ['echo done']);
    assert.deepEqual(installed(), [undefined, undefined, undefined]);
    assert.deepEqual(await kit.files.list(kitVersionsFolder(KIT_HOME)), []);
    assert.equal(kit.files.get(TEAM_FILE), '{}\n');
    assert.deepEqual(userPath.folders, [PERSONS_FOLDER]);
  });

  it('removes the shims a terminal runs for teamrig with the launcher, and the bin folder they leave empty', async () => {
    await kit.files.write(cmdShimPath(KIT_HOME), CMD_SHIM_SCRIPT);
    await kit.files.write(shShimPath(KIT_HOME), SH_SHIM_SCRIPT);
    const preview = await kit.run(['kit', 'uninstall'], options());
    assert.match(preview.stdout[1] ?? '', new RegExp(`; files 5: .*${escaped(cmdShimPath(KIT_HOME))}, ${escaped(shShimPath(KIT_HOME))}, `, 'u'));
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[1] ?? '', new RegExp(`^REMOVED 7: ${escaped(cliLauncherPath(KIT_HOME))}, ${escaped(cmdShimPath(KIT_HOME))}, ${escaped(shShimPath(KIT_HOME))}, .*, ${escaped(BIN)}, `, 'u'));
    assert.deepEqual([kit.files.get(cmdShimPath(KIT_HOME)), kit.files.get(shShimPath(KIT_HOME))], [undefined, undefined]);
  });

  it("keeps the bin folder while it holds a file of the person's", async () => {
    const own = join(BIN, 'notes.txt');
    await kit.files.write(own, 'mine\n');
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.ok(!(result.stdout[1] ?? '').includes(`${BIN},`), result.stdout[1]);
    assert.equal(kit.files.get(own), 'mine\n');
  });

  it('fails naming the PATH it could not change, having removed the rest', async () => {
    userPath.failWith = 'the registry refused the write';
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout.at(-1), `NOTE the user's PATH (${userPath.where}) still names ${BIN}: the registry refused the write; run it again`);
    assert.deepEqual([installed(), userPath.folders], [[undefined, undefined, undefined], [PERSONS_FOLDER, BIN]]);
  });

  it('removes the auto-update choice with the install, so a later install starts with it off (T6180)', async () => {
    await kit.files.write(kitAutoUpdatePath(KIT_HOME), '{"v":1,"on":true,"channel":"stable"}\n');
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(
      result.stdout[1],
      `REMOVED 6: ${cliLauncherPath(KIT_HOME)}, ${kitCurrentPath(KIT_HOME)}, ${kitCurrentRecordPath(KIT_HOME)}, ${kitAutoUpdatePath(KIT_HOME)}, ${BIN}, ${kitVersionsFolder(KIT_HOME)}`,
    );
    assert.equal(kit.files.get(kitAutoUpdatePath(KIT_HOME)), undefined);
  });

  it('removes only the kit home where the person keeps no hooks file of a launcher host', async () => {
    await kit.files.remove(CODEX_HOOKS);
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^REMOVED 5: /u);
    assert.equal(kit.files.get(CODEX_HOOKS), undefined);
  });

  it('says a hooks file holding none of teamrig stays as it is', async () => {
    await kit.files.write(CODEX_HOOKS, `${JSON.stringify(PERSONS)}\n`);
    const result = await kit.run(['kit', 'uninstall'], options());
    assert.equal(result.stdout[0], `UNCHANGED /srv/codex/hooks.json: it holds none of teamrig's handlers that run ${cliLauncherPath(KIT_HOME)}`);
  });

  it("leaves the hooks file another kit home's setup wrote as it is: a scratch home's uninstall (T6321)", async () => {
    const scratch = resolve('/', 'scratch-home');
    await seedKitHome(kit.files, scratch, VERSION);
    const hooks = kit.files.get(CODEX_HOOKS);
    const result = await kit.run(['kit', 'uninstall', '--yes'], options({ TEAMRIG_HOME: scratch }));
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^REMOVED 5: /u);
    assert.equal(kit.files.get(CODEX_HOOKS), hooks);
    assert.notDeepEqual(handlerCommands(hooks), ['echo done']);
  });

  it('refuses a hooks file it cannot edit before anything is removed', async () => {
    await kit.files.write(CODEX_HOOKS, JSON.stringify({ hooks: { Stop: 'none' } }));
    const before = installed();
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /^REFUSED teamrig kit uninstall: \/srv\/codex\/hooks\.json: the Codex hooks file is not one teamrig can take its handlers out of: .*; nothing removed$/u);
    assert.deepEqual(installed(), before);
  });

  it('refuses its write where an agent runs it', async () => {
    const before = installed();
    const result = await kit.run(['kit', 'uninstall', '--yes'], options({ CLAUDECODE: '1' }));
    assert.deepEqual(result.stdout, [`REFUSED ${settingsWriteRefusal('kit uninstall', 'CLAUDECODE')}`]);
    assert.deepEqual(installed(), before);
  });

  it('keeps the kit home while another process holds the install lock past the wait, its lines already out', async () => {
    await holdFileLock(kit, kitInstallLockPath(KIT_HOME));
    const before = installed();
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.refused);
    assert.equal(result.stdout.at(-1), `REFUSED teamrig kit uninstall: ${KIT_LOCK_BUSY}; the hooks files above no longer run it: run this again to remove the kit home`);
    assert.deepEqual(handlerCommands(kit.files.get(CODEX_HOOKS)), ['echo done']);
    assert.deepEqual([installed(), userPath.folders], [before, [PERSONS_FOLDER, BIN]]);
  });

  it('fails naming the versions folder a running process holds, having removed the rest', async () => {
    tree.heldFolders.add(kitVersionsFolder(KIT_HOME));
    const result = await kit.run(['kit', 'uninstall', '--yes'], options());
    assert.equal(result.code, EXIT.failed);
    assert.equal(
      result.stdout.at(-1),
      `NOTE left in place, a running process holds a file in it: ${kitVersionsFolder(KIT_HOME)}; run it again once that process ends`,
    );
    assert.deepEqual(await kit.files.list(kitVersionsFolder(KIT_HOME)), [VERSION]);
    assert.notEqual(await kit.files.list(kitVersionFolder(KIT_HOME, VERSION)), []);
    assert.deepEqual(installed(), [undefined, undefined, undefined]);
  });

  it("also removes Antigravity CLI's kit-launcher lines, preserving other groups", async () => {
    const agy = shipped.find((source) => {
      const { userHooks } = source(hostDeps());
      return !isUnsupported(userHooks) && userHooks.host === 'antigravity-cli';
    });
    assert.ok(agy, 'antigravity-cli keeps a user hooks file');
    const agyHooks = '/srv/ada/.gemini/config/hooks.json';
    const custom = { custom: { Stop: [{ type: 'command', command: 'echo mine', timeout: 5 }] } };
    await kit.files.write(agyHooks, `${JSON.stringify(custom)}\n`);
    const agyOpts: RunOptions = {
      userHome: '/srv/ada',
      shippedHosts: { 'antigravity-cli': { name: 'Antigravity CLI', ports: agy, sessionVariables: { marks: [], identity: [] }, repoGlobs: [] } },
      env: { TEAMRIG_HOME: KIT_HOME },
      kitTree: tree,
      restore: { ...quietRestore(), userPath },
    };
    const setup = await kit.run(['setup', 'hooks', '--host', 'antigravity-cli', '--yes'], agyOpts);
    assert.equal(setup.code, EXIT.ok, setup.stdout.join('\n'));
    const result = await kit.run(['kit', 'uninstall', '--yes'], agyOpts);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^WROTE \/srv\/ada\/\.gemini\/config\/hooks\.json: removed [1-9]\d*; the old file is at .*antigravity-cli-hooks.*\.json$/u);
    assert.deepEqual(JSON.parse(kit.files.get(agyHooks) ?? '{}'), custom);
  });
});
