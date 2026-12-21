import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { loadShippedHosts, type HostSource } from '../../composition/host-ports.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import { withBlock } from '../../git-hooks/hook-block.ts';
import { kitAutoUpdatePath } from '../../kit/kit-auto-update.ts';
import { kitInstallLockPath } from '../../kit/kit-self-install.ts';
import { KIT_LOCK_BUSY, kitCurrentPath, kitCurrentRecordPath, kitVersionFolder, kitVersionsFolder } from '../../kit/kit-versions.ts';
import { isUnsupported, type ConfigPins, type HostDenyEdit, type PinnedStart } from '../../ports/host/index.ts';
import { CMD_SHIM_SCRIPT, cliLauncherFolder, cliLauncherPath, cmdShimPath, SH_SHIM_SCRIPT, shShimPath } from '../../restore/cli-launcher.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { CliHarness, USER_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeGitHooks } from '../../testing/fake-git-hooks.ts';
import { FakeUserPath, quietRestore } from '../../testing/fake-restore.ts';
import { holdFileLock } from '../../testing/held-file-lock.ts';
import { seedKitHome } from '../../testing/kit-home.ts';
import { MemoryKitTree } from '../../testing/memory-kit-tree.ts';
import { EMPTY_INSTALL_RECORD, installRecordPath, withDenyLines, withHookBlock, withSandboxChanges, writeInstallRecord } from '../install-record.ts';
import { EXIT } from '../runtime.ts';
import { SECRET_HOOKS } from '../secret-hook-check.ts';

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

  describe('the deny lines install added (T7021)', () => {
    const PERSONS_RULES = '# the person\'s own notes\n';

    function denyPorts(): { readonly file: string; readonly edit: HostDenyEdit; readonly lines: readonly string[] } {
      assert.ok(codex);
      const { permissions } = codex(hostDeps({ env: { CODEX_HOME } }));
      assert.ok(!isUnsupported(permissions) && permissions.denyRules.edit !== undefined, 'the Codex host edits no deny lines');
      const lines = permissions.denyLines('linux', USER_HOME);
      return { file: permissions.denyRules.addTo(USER_HOME), edit: permissions.denyRules.edit, lines };
    }

    /** The person's rules file with every deny line in, as install leaves it, and a record naming `recorded`, plus `rest`. */
    async function recordedInstall(recorded: readonly string[], rest: JsonRecord = {}): Promise<string> {
      const { file, edit, lines } = denyPorts();
      const added = edit.add(PERSONS_RULES, lines);
      assert.ok(added.ok);
      await kit.files.write(file, added.value);
      const deny = withDenyLines({ ...EMPTY_INSTALL_RECORD, rest }, file, recorded);
      await writeInstallRecord(kit.files, installRecordPath(KIT_HOME), deny);
      return file;
    }

    it('counts the recorded lines it would take out and writes nothing without --yes', async () => {
      const { lines } = denyPorts();
      const file = await recordedInstall(lines.slice(0, 2));
      const before = [kit.files.get(file), kit.files.get(installRecordPath(KIT_HOME))];
      const result = await kit.run(['kit', 'uninstall'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(`${PREVIEW} ${file}: deny lines removed 2`), result.stdout.join('\n'));
      assert.deepEqual([kit.files.get(file), kit.files.get(installRecordPath(KIT_HOME))], before);
    });

    it("takes out only the recorded lines, keeping the person's and the old file, then the record", async () => {
      const { lines, edit } = denyPorts();
      const file = await recordedInstall(lines.slice(0, 2));
      const before = kit.files.get(file) ?? '';
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const wrote = result.stdout.find((line) => line.startsWith(`WROTE ${file}: `)) ?? '';
      assert.match(wrote, /: deny lines removed 2; the old file is at .*codex-rules-deny.*\.rules$/u);
      const expected = edit.remove(before, lines.slice(0, 2));
      assert.ok(expected.ok);
      assert.equal(kit.files.get(file), expected.value);
      assert.ok(expected.value.startsWith(PERSONS_RULES));
      assert.notEqual(expected.value, before);
      const kept = edit.remove(expected.value, lines.slice(2));
      assert.ok(kept.ok);
      assert.notEqual(kept.value, expected.value, 'a line install did not record was taken out');
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('keeps the keys of the record it does not read, the deny lines dropped', async () => {
      const { lines } = denyPorts();
      await recordedInstall(lines.slice(0, 1), { later: { kept: true } });
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(JSON.parse(kit.files.get(installRecordPath(KIT_HOME)) ?? 'null'), { later: { kept: true } });
    });

    it('says a file holding none of the recorded lines stays, and drops it from the record', async () => {
      const { file } = denyPorts();
      await recordedInstall(['a rule install never added']);
      const before = kit.files.get(file);
      const preview = await kit.run(['kit', 'uninstall'], options());
      assert.ok(preview.stdout.includes(`UNCHANGED ${file}: it holds none of the deny lines install added`), preview.stdout.join('\n'));
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(kit.files.get(file), before);
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('drops a file the person removed from the record', async () => {
      const { lines, file } = denyPorts();
      await recordedInstall(lines.slice(0, 1));
      await kit.files.remove(file);
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('refuses a rules file Codex CLI cannot read before anything is removed', async () => {
      const { lines, file } = denyPorts();
      await recordedInstall(lines.slice(0, 1));
      await kit.files.write(file, 'prefix_rule(\n');
      const hooks = kit.files.get(CODEX_HOOKS);
      const before = installed();
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.refused);
      assert.match(result.stdout[0] ?? '', new RegExp(`^REFUSED teamrig kit uninstall: ${escaped(file)}: .*; nothing removed$`, 'u'));
      assert.deepEqual([kit.files.get(CODEX_HOOKS), kit.files.get(file)], [hooks, 'prefix_rule(\n']);
      assert.deepEqual(installed(), before);
    });
  });

  describe('the sandbox settings install changed (T7021)', () => {
    const PINNED: PinnedStart = { sandbox: 'workspace-write', approval: 'on-request', network: undefined, pinsInConfig: true };
    const PERSONS_CONFIG = 'model = "gpt-5"\n\n[sandbox_workspace_write]\nnetwork_access = true\n';

    function configPins(): { readonly file: string; readonly pins: ConfigPins & Pick<Required<ConfigPins>, 'write'> } {
      assert.ok(codex);
      const { launcher } = codex(hostDeps({ env: { CODEX_HOME } }));
      assert.ok(!isUnsupported(launcher) && launcher.configPins !== undefined, 'the Codex host keeps no config pins');
      const { configPins: pins } = launcher;
      const { write } = pins;
      assert.ok(write !== undefined, 'the Codex host writes no config pins');
      return { file: pins.ownFile(USER_HOME), pins: { ...pins, write } };
    }

    /** The person's config as install leaves it from `before` (none: a new file), and a record naming its changes. */
    async function recordedInstall(before: string | undefined, rest: JsonRecord = {}): Promise<string> {
      const { file, pins } = configPins();
      const written = pins.write(before, PINNED);
      assert.ok(written.ok && written.text !== undefined, 'install wrote no pins');
      await kit.files.write(file, written.text);
      await writeInstallRecord(kit.files, installRecordPath(KIT_HOME), withSandboxChanges({ ...EMPTY_INSTALL_RECORD, rest }, file, written.changes));
      return written.text;
    }

    it('names the file whose settings it would put back and writes nothing without --yes', async () => {
      const { file } = configPins();
      const text = await recordedInstall(PERSONS_CONFIG);
      const record = kit.files.get(installRecordPath(KIT_HOME));
      const result = await kit.run(['kit', 'uninstall'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(`${PREVIEW} ${file}: the sandbox settings install changed put back`), result.stdout.join('\n'));
      assert.deepEqual([kit.files.get(file), kit.files.get(installRecordPath(KIT_HOME))], [text, record]);
    });

    it('names each setting it would put back, its value now and the one it goes back to (T7191 F1 c)', async () => {
      const { file } = configPins();
      await recordedInstall(PERSONS_CONFIG);
      const result = await kit.run(['kit', 'uninstall'], options());
      const header = result.stdout.indexOf(`${PREVIEW} ${file}: the sandbox settings install changed put back`);
      assert.ok(header >= 0, result.stdout.join('\n'));
      const named = result.stdout.slice(header + 1).filter((line) => line.startsWith('  sandbox_workspace_write.'));
      assert.ok(named.includes('  sandbox_workspace_write.exclude_slash_tmp: true -> unset'), named.join('\n'));
      assert.ok(named.some((line) => /^ {2}sandbox_workspace_write\.network_access: \S+ -> true$/u.test(line)), named.join('\n'));
    });

    it("puts the person's old values back, a setting install added taken out, the old file kept, then the record", async () => {
      const { file, pins } = configPins();
      await recordedInstall(PERSONS_CONFIG);
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const wrote = result.stdout.find((line) => line.startsWith(`WROTE ${file}: `)) ?? '';
      assert.match(wrote, /: the sandbox settings install changed put back; the old file is at .*some-cli-sandbox.*\.toml$/u);
      assert.ok(result.stdout.includes('  sandbox_workspace_write.writable_roots: [] -> unset'), result.stdout.join('\n'));
      const after = kit.files.get(file) ?? '';
      assert.match(after, /^model = "gpt-5"\n/u);
      assert.match(after, /^network_access = true$/mu);
      assert.ok(!pins.holds(after, PINNED), 'the pins install wrote are still there');
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('keeps the keys of the record it does not read, the sandbox changes dropped', async () => {
      await recordedInstall(PERSONS_CONFIG, { later: { kept: true } });
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(JSON.parse(kit.files.get(installRecordPath(KIT_HOME)) ?? 'null'), { later: { kept: true } });
    });

    it('leaves a setting the person changed since install, naming it, and puts the rest back', async () => {
      const { file } = configPins();
      const text = await recordedInstall(PERSONS_CONFIG);
      const changed = text.replace(/^network_access = false$/mu, 'network_access = "on"');
      assert.notEqual(changed, text, 'install wrote no network_access = false');
      await kit.files.write(file, changed);
      const line = `UNCHANGED ${file}: sandbox_workspace_write.network_access changed since install, so it stays: set it back by hand`;
      const preview = await kit.run(['kit', 'uninstall'], options());
      assert.ok(preview.stdout.includes(line), preview.stdout.join('\n'));
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(line), result.stdout.join('\n'));
      assert.match(kit.files.get(file) ?? '', /^network_access = "on"$/mu);
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('says a file already as it was stays, and drops a file the person removed, from the record', async () => {
      const { file } = configPins();
      await recordedInstall(PERSONS_CONFIG);
      await kit.files.write(file, PERSONS_CONFIG);
      const preview = await kit.run(['kit', 'uninstall'], options());
      assert.ok(preview.stdout.includes(`UNCHANGED ${file}: it holds none of the sandbox settings install changed`), preview.stdout.join('\n'));
      await kit.files.remove(file);
      const gone = await kit.run(['kit', 'uninstall'], options());
      assert.ok(!gone.stdout.some((output) => output.includes(file)), gone.stdout.join('\n'));
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(kit.files.get(file), undefined);
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('refuses a config Codex CLI cannot read back before anything is removed', async () => {
      const { file } = configPins();
      await recordedInstall(PERSONS_CONFIG);
      const record = withSandboxChanges(EMPTY_INSTALL_RECORD, file, [{ key: 'model', old: undefined, new: '"o3"' }]);
      await writeInstallRecord(kit.files, installRecordPath(KIT_HOME), record);
      const hooks = kit.files.get(CODEX_HOOKS);
      const before = installed();
      const result = await kit.run(['kit', 'uninstall', '--yes'], options());
      assert.equal(result.code, EXIT.refused);
      assert.match(result.stdout[0] ?? '', new RegExp(`^REFUSED teamrig kit uninstall: ${escaped(file)}: model is no \\[sandbox_workspace_write\\] key .*; nothing removed$`, 'u'));
      assert.deepEqual([kit.files.get(CODEX_HOOKS), installed()], [hooks, before]);
    });
  });

  describe('the git hook blocks install added (T7021)', () => {
    const HOOKS_DIR = resolve('/', 'repo', '.git', 'hooks');
    const PRE_COMMIT = join(HOOKS_DIR, 'pre-commit');
    const PERSONS_SCRIPT = '#!/bin/sh\nnpm run lint\nexit 0\n';
    let gitHooks: FakeGitHooks;

    beforeEach(() => {
      gitHooks = new FakeGitHooks();
    });

    function withHooks(): RunOptions {
      return { ...options(), gitHooks };
    }

    /** `file` as install leaves it, from `script` (none: a new one), and a record naming its block, plus `rest`. */
    async function installedBlock(file: string, script: string | undefined, rest: JsonRecord = {}): Promise<string> {
      const added = withBlock(script, SECRET_HOOKS.filter((hookLine) => hookLine.hook === 'pre-commit'));
      assert.equal(added.kind, 'changed');
      if (added.kind !== 'changed') return '';
      await kit.files.write(file, added.text);
      const record = withHookBlock({ ...EMPTY_INSTALL_RECORD, rest }, file, { digest: added.digest, created: added.created, newlineAdded: added.newlineAdded });
      await writeInstallRecord(kit.files, installRecordPath(KIT_HOME), record);
      return added.text;
    }

    it('names each block it would take out and writes nothing without --yes', async () => {
      const text = await installedBlock(PRE_COMMIT, PERSONS_SCRIPT);
      const record = kit.files.get(installRecordPath(KIT_HOME));
      const result = await kit.run(['kit', 'uninstall'], withHooks());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(`${PREVIEW} ${PRE_COMMIT}: teamrig's hook lines removed`), result.stdout.join('\n'));
      assert.deepEqual([kit.files.get(PRE_COMMIT), kit.files.get(installRecordPath(KIT_HOME))], [text, record]);
      assert.deepEqual(gitHooks.set, []);
    });

    it("takes out the block alone, the person's lines and the script's mode as they were, then the record", async () => {
      await installedBlock(PRE_COMMIT, PERSONS_SCRIPT);
      gitHooks.modes.set(PRE_COMMIT, 0o750);
      const result = await kit.run(['kit', 'uninstall', '--yes'], withHooks());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(`WROTE ${PRE_COMMIT}: teamrig's hook lines removed`), result.stdout.join('\n'));
      assert.equal(kit.files.get(PRE_COMMIT), PERSONS_SCRIPT);
      assert.deepEqual(gitHooks.set, [{ path: PRE_COMMIT, mode: 0o750 }]);
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
      assert.ok(result.stdout.indexOf(`WROTE ${PRE_COMMIT}: teamrig's hook lines removed`) < result.stdout.findIndex((line) => line.startsWith('REMOVED ')), 'the block went after the launcher');
    });

    it('removes a script install made once only its shebang is left', async () => {
      await installedBlock(PRE_COMMIT, undefined);
      const preview = await kit.run(['kit', 'uninstall'], withHooks());
      assert.ok(preview.stdout.includes(`${PREVIEW} ${PRE_COMMIT}: removed, as install made it and only its shebang is left`), preview.stdout.join('\n'));
      const result = await kit.run(['kit', 'uninstall', '--yes'], withHooks());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(`REMOVED ${PRE_COMMIT}: install made it and only its shebang was left`), result.stdout.join('\n'));
      assert.equal(kit.files.get(PRE_COMMIT), undefined);
    });

    it('keeps a script install made once the person added lines of their own', async () => {
      const text = await installedBlock(PRE_COMMIT, undefined);
      await kit.files.write(PRE_COMMIT, `${text}npm test\n`);
      const result = await kit.run(['kit', 'uninstall', '--yes'], withHooks());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(kit.files.get(PRE_COMMIT), '#!/bin/sh\nnpm test\n');
    });

    it('leaves a block the person changed, naming it, and drops it from the record', async () => {
      const text = await installedBlock(PRE_COMMIT, PERSONS_SCRIPT);
      const changed = text.replace('secrets staged', 'secrets staged --all');
      await kit.files.write(PRE_COMMIT, changed);
      const line = `UNCHANGED ${PRE_COMMIT}: its block of teamrig's hook lines was changed since install, so it stays: take it out by hand`;
      const preview = await kit.run(['kit', 'uninstall'], withHooks());
      assert.ok(preview.stdout.includes(line), preview.stdout.join('\n'));
      const result = await kit.run(['kit', 'uninstall', '--yes'], withHooks());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(line), result.stdout.join('\n'));
      assert.equal(kit.files.get(PRE_COMMIT), changed);
      assert.deepEqual(gitHooks.set, []);
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('says a script holding no block stays, and drops a script the person removed, from the record', async () => {
      const gone = join(HOOKS_DIR, 'pre-push');
      await installedBlock(gone, PERSONS_SCRIPT);
      await kit.files.remove(gone);
      await installedBlock(PRE_COMMIT, PERSONS_SCRIPT);
      await kit.files.write(PRE_COMMIT, PERSONS_SCRIPT);
      const record = withHookBlock(withHookBlock(EMPTY_INSTALL_RECORD, gone, { digest: 'a'.repeat(64), created: false, newlineAdded: false }), PRE_COMMIT, { digest: 'b'.repeat(64), created: false, newlineAdded: false });
      await writeInstallRecord(kit.files, installRecordPath(KIT_HOME), record);
      const preview = await kit.run(['kit', 'uninstall'], withHooks());
      assert.ok(preview.stdout.includes(`UNCHANGED ${PRE_COMMIT}: it holds no block of teamrig's hook lines`), preview.stdout.join('\n'));
      assert.ok(!preview.stdout.some((line) => line.includes(gone)), preview.stdout.join('\n'));
      const result = await kit.run(['kit', 'uninstall', '--yes'], withHooks());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(kit.files.get(PRE_COMMIT), PERSONS_SCRIPT);
      assert.equal(kit.files.get(installRecordPath(KIT_HOME)), undefined);
    });

    it('fails naming a script whose mode it could not set back, the block out and the rest removed', async () => {
      await installedBlock(PRE_COMMIT, PERSONS_SCRIPT);
      gitHooks.modeFails = true;
      const result = await kit.run(['kit', 'uninstall', '--yes'], withHooks());
      assert.equal(result.code, EXIT.failed, result.stdout.join('\n'));
      assert.ok(result.stdout.includes(`FAILED ${PRE_COMMIT}: teamrig's hook lines are out, but its mode could not be set back to 755, and git runs no hook script it may not execute`), result.stdout.join('\n'));
      assert.equal(kit.files.get(PRE_COMMIT), PERSONS_SCRIPT);
      assert.equal(kit.files.get(cliLauncherPath(KIT_HOME)), undefined);
    });

    it('keeps the keys of the record it does not read, the hook blocks dropped', async () => {
      await installedBlock(PRE_COMMIT, PERSONS_SCRIPT, { later: { kept: true } });
      const result = await kit.run(['kit', 'uninstall', '--yes'], withHooks());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(JSON.parse(kit.files.get(installRecordPath(KIT_HOME)) ?? 'null'), { later: { kept: true } });
    });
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
