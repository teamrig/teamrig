import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { loadShippedHosts, type HostSource, type ShippedHosts } from '../../composition/host-ports.ts';
import { VERSION_FIELD } from '../../core/jsonl.ts';
import { KIT_AUTO_UPDATE_FORMAT, kitAutoUpdatePath } from '../../kit/kit-auto-update.ts';
import { KIT_CURRENT_FORMAT, KIT_PLUGIN_SOURCE, kitCurrentPath, kitCurrentRecordPath, type KitCurrent } from '../../kit/kit-versions.ts';
import { isUnsupported, unsupported } from '../../ports/host/index.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { bareHost } from '../../testing/bare-host.ts';
import { CliHarness, TEAM, USER_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeHooks } from '../../testing/fake-hooks.ts';
import { SESSIONS_ONLY_HOST, SHIPPED_HOST, testPaths } from '../../testing/host.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { EXIT } from '../runtime.ts';

const PLUGINS = join(USER_HOME, '.claude', 'plugins');
const ADD = '/bin/claude plugin marketplace add teamrig/teamrig';
const INSTALL = '/bin/claude plugin install teamrig@teamrig';
/** The quiet world's CLI runs from /opt/teamrig/dist/cli/main.js, so its plugin root is /opt/teamrig. */
const PLUGIN_ROOT = '/opt/teamrig';
const PLUGIN_HOOKS_TEXT = readFileSync(new URL('../../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8');
const CODEX_HOME = '/srv/codex';
const SETTINGS = testPaths().userSettings(USER_HOME);
const UPDATING = 'updating the teamrig marketplace by itself';
const NO_VARIABLES = { marks: [], identity: [] };
/** An absolute kit home on every OS, as the launcher path a Codex hook line names must be. */
const KIT_HOME = resolve('/', 'kit-home');

const codex: HostSource | undefined = Object.values(await loadShippedHosts(hostDeps().run))
  .map((entry) => entry.ports)
  .find((source) => {
    const { userHooks } = source(hostDeps());
    return !isUnsupported(userHooks) && userHooks.host === 'codex';
  });

function claudeOnly(): ShippedHosts {
  return { 'claude-code': { name: 'Claude Code', ports: SHIPPED_HOST, sessionVariables: NO_VARIABLES, repoGlobs: [] } };
}

function codexSource(): HostSource {
  assert.ok(codex, 'no shipped host keeps a hooks file of the person');
  return codex;
}

function codexOnly(): ShippedHosts {
  return { 'codex-cli': { name: 'Codex', ports: codexSource(), sessionVariables: NO_VARIABLES, repoGlobs: [] } };
}

/** A machine whose PATH holds the given programs, each an empty file in /bin. */
async function machine(...programs: readonly string[]): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  for (const program of programs) {
    await kit.files.write(`/bin/${program}`, '');
  }
  return kit;
}

const OLD = '0.505.0';
const REFRESH = '/bin/claude plugin marketplace update kit';
const UPDATE = '/bin/claude plugin update teamrig@kit';

/** The plugin list holding one teamrig install, for every project unless `projectPath` names one. */
async function listVersion(kit: CliHarness, version: string, projectPath?: string): Promise<void> {
  const reach = projectPath === undefined ? { scope: 'user' } : { scope: 'project', projectPath };
  const plugins = { 'teamrig@kit': [{ ...reach, installPath: `/cache/kit/teamrig/${version}`, version }] };
  await kit.files.write(join(PLUGINS, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
}

/** The kit marketplace as a folder on this machine that publishes teamrig at `version`. */
async function publish(kit: CliHarness, version: string): Promise<void> {
  await kit.files.write(join(PLUGINS, 'known_marketplaces.json'), JSON.stringify({ kit: { source: { source: 'directory', path: '/market' }, installLocation: '/market' } }));
  await kit.files.write(join('/market', '.claude-plugin/marketplace.json'), JSON.stringify({ name: 'kit', plugins: [{ name: 'teamrig', source: './plugins/teamrig' }] }));
  await kit.files.write(join('/market', 'plugins/teamrig/.claude-plugin/plugin.json'), JSON.stringify({ name: 'teamrig', version }));
}

function run(kit: CliHarness, argv: readonly string[], shippedHosts: ShippedHosts, hooks = new FakeHooks()): ReturnType<CliHarness['run']> {
  const options: RunOptions = { hooks, platform: 'linux', env: { PATH: '/bin', CODEX_HOME, TEAMRIG_HOME: KIT_HOME }, probe: new MemoryPathProbe(kit.files), shippedHosts };
  return kit.run(['setup', 'hosts', ...argv], options);
}

describe('teamrig setup hosts: a host that installs plugins', () => {
  it('shows the steps that would install teamrig without --yes, and runs nothing', async () => {
    const kit = await machine('claude');
    const hooks = new FakeHooks();
    const result = await run(kit, [], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      'PREVIEW nothing run (add --yes to run) Claude Code: installs teamrig from the teamrig marketplace (teamrig/teamrig)',
      '  RUN claude plugin marketplace add teamrig/teamrig',
      '  RUN claude plugin install teamrig@teamrig',
      `PREVIEW nothing written (add --yes to write) Claude Code: ${UPDATING} is turned on in ${SETTINGS} once the plugin is installed, unless you chose otherwise`,
    ]);
    assert.deepEqual(hooks.ran, []);
  });

  it('with --yes adds the marketplace, then installs teamrig from it', async () => {
    const kit = await machine('claude');
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(hooks.commands, [ADD, INSTALL]);
    assert.deepEqual(result.stdout, ['INSTALLED Claude Code: teamrig from the teamrig marketplace (teamrig/teamrig); a new session runs it']);
  });

  it("updates the marketplace's clone instead of adding it when it is already listed", async () => {
    const kit = await machine('claude');
    await kit.files.write(join(PLUGINS, 'known_marketplaces.json'), JSON.stringify({ teamrig: { source: { source: 'github', repo: 'teamrig/teamrig' }, installLocation: '/clones/teamrig' } }));
    const hooks = new FakeHooks();
    await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.deepEqual(hooks.commands, ['/bin/claude plugin marketplace update teamrig', INSTALL]);
  });

  it('runs nothing where teamrig is installed at the kit\'s version, and names the update step', async () => {
    const kit = await machine('claude');
    await listVersion(kit, KIT_VERSION);
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout[0], `UNCHANGED Claude Code: teamrig ${KIT_VERSION} is installed`);
    assert.ok(result.stdout.slice(1).every((line) => line.startsWith('  NOTE to update it: claude plugin ')), result.stdout.join('\n'));
    assert.deepEqual(hooks.ran, []);
  });

  it('shows the update of a plugin older than the kit without --yes, and runs nothing (T7975)', async () => {
    const kit = await machine('claude');
    await listVersion(kit, OLD);
    const hooks = new FakeHooks();
    const result = await run(kit, [], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      `PREVIEW nothing run (add --yes to run) Claude Code: updates teamrig ${OLD}, older than the kit's ${KIT_VERSION}`,
      '  RUN claude plugin marketplace update kit',
      '  RUN claude plugin update teamrig@kit',
    ]);
    assert.deepEqual(hooks.ran, []);
  });

  it('with --yes updates a plugin older than the kit (T7975)', async () => {
    const kit = await machine('claude');
    await listVersion(kit, OLD);
    const hooks = new FakeHooks().answer(UPDATE.split(' '), { during: () => listVersion(kit, KIT_VERSION) });
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(hooks.commands, [REFRESH, UPDATE]);
    assert.deepEqual(result.stdout, [`UPDATED Claude Code: teamrig ${OLD} to ${KIT_VERSION}; a new session runs it`]);
  });

  it('fails when the update exits 0 but leaves the old plugin while its marketplace publishes a newer one', async () => {
    const kit = await machine('claude');
    await listVersion(kit, OLD);
    await publish(kit, KIT_VERSION);
    const result = await run(kit, ['--yes'], claudeOnly());
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, [`FAILED Claude Code: teamrig is still ${OLD} after its update, and the kit marketplace publishes ${KIT_VERSION}`]);
  });

  it('passes with a note when the marketplace publishes nothing newer, as a channel behind the kit does', async () => {
    const kit = await machine('claude');
    await listVersion(kit, OLD);
    await publish(kit, OLD);
    const result = await run(kit, ['--yes'], claudeOnly());
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      `UNCHANGED Claude Code: teamrig ${OLD} is installed`,
      `  NOTE the kit is ${KIT_VERSION}; no newer plugin was found in the kit marketplace`,
    ]);
  });

  it('names the update step that failed and exits failed', async () => {
    const kit = await machine('claude');
    await listVersion(kit, OLD);
    const hooks = new FakeHooks().answer(REFRESH.split(' '), { lines: ['offline'], end: 1 });
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, ['FAILED Claude Code: claude plugin marketplace update kit: offline']);
  });

  it('leaves an older install of a single project alone, which the update steps do not reach', async () => {
    const kit = await machine('claude');
    await listVersion(kit, OLD, '/work/app');
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.stdout[0], `UNCHANGED Claude Code: teamrig ${OLD} is installed`);
    assert.deepEqual(hooks.ran, []);
  });

  it('names the step that failed and exits failed', async () => {
    const kit = await machine('claude');
    const hooks = new FakeHooks().answer(INSTALL.split(' '), { lines: ['no such plugin'], end: 1 });
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, ['FAILED Claude Code: claude plugin install teamrig@teamrig: no such plugin']);
  });

  it('names the failed step alone when the host said nothing', async () => {
    const kit = await machine('claude');
    const hooks = new FakeHooks().answer(INSTALL.split(' '), { lines: [], end: 1 });
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, ['FAILED Claude Code: claude plugin install teamrig@teamrig']);
  });

  it('reads no plugin list where the host names no folder for it, and shows every install step', async () => {
    const kit = await machine('claude');
    const pluginNoFolder: HostSource = (given) => ({ ...SESSIONS_ONLY_HOST(given), plugin: SHIPPED_HOST(given).plugin });
    const result = await run(kit, [], { 'claude-code': { name: 'Claude Code', ports: pluginNoFolder, sessionVariables: NO_VARIABLES, repoGlobs: [] } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout.slice(1), ['  RUN claude plugin marketplace add teamrig/teamrig', '  RUN claude plugin install teamrig@teamrig']);
  });

  it('skips a host on PATH that installs no plugin and keeps no hooks file or skills folder of the person', async () => {
    const kit = await machine('claude');
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], { 'claude-code': { name: 'Claude Code', ports: SESSIONS_ONLY_HOST, sessionVariables: NO_VARIABLES, repoGlobs: [] } }, hooks);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['SKIPPED Claude Code: it installs no plugin teamrig can name, and keeps no hooks file or skills folder of yours teamrig writes into']);
    assert.deepEqual(hooks.ran, []);
  });

  it('skips a host whose program is not on PATH, and runs nothing', async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['SKIPPED Claude Code: claude is not on PATH']);
    assert.deepEqual(hooks.ran, []);
  });
});

describe("teamrig setup hosts: the host's own update of teamrig's marketplace", () => {
  const SOURCE = { source: 'github', repo: 'teamrig/teamrig' };
  const listed = (entry: Record<string, unknown> = {}): string => JSON.stringify({ teamrig: { source: SOURCE, installLocation: '/clones/teamrig', ...entry } });
  const installed = JSON.stringify({ version: 2, plugins: { 'teamrig@teamrig': [{ scope: 'user', installPath: '/cache/teamrig', version: '0.505.0' }] } });

  /** A machine with teamrig's plugin installed from its listed marketplace, and the settings `settings`. */
  async function installedMachine(settings?: string, marketplaces = listed()): Promise<CliHarness> {
    const kit = await machine('claude');
    await kit.files.write(join(PLUGINS, 'installed_plugins.json'), installed);
    await kit.files.write(join(PLUGINS, 'known_marketplaces.json'), marketplaces);
    if (settings !== undefined) {
      await kit.files.write(SETTINGS, settings);
    }
    return kit;
  }

  /** The run's last line, which is the update's. */
  async function lastLine(kit: CliHarness, argv: readonly string[], code: number = EXIT.ok): Promise<string | undefined> {
    const result = await run(kit, argv, claudeOnly());
    assert.equal(result.code, code, result.stdout.concat(result.stderr).join('\n'));
    return result.stdout.at(-1);
  }

  it('turns it on where nobody chose, keeping the other settings and the old file, and a second run changes nothing', async () => {
    const before = JSON.stringify({ model: 'opus' });
    const kit = await installedMachine(before);
    const backup = join(KIT_HOME, 'backups', 'claude-settings.json');
    assert.equal(await lastLine(kit, ['--yes']), `WROTE Claude Code: ${UPDATING} is on in ${SETTINGS}; the old settings file is at ${backup}`);
    const written = kit.files.get(SETTINGS);
    assert.deepEqual(JSON.parse(written ?? ''), { model: 'opus', extraKnownMarketplaces: { teamrig: { source: SOURCE, autoUpdate: true } } });
    assert.equal(kit.files.get(backup), before);
    assert.equal(await lastLine(kit, ['--yes']), `UNCHANGED Claude Code: ${UPDATING} is already on`);
    assert.equal(kit.files.get(SETTINGS), written);
  });

  it('turns it on right after installing the plugin, from what the install listed, into settings that were not there', async () => {
    const kit = await machine('claude');
    const hooks = new FakeHooks().answer(INSTALL.split(' '), {
      during: async () => {
        await kit.files.write(join(PLUGINS, 'installed_plugins.json'), installed);
        await kit.files.write(join(PLUGINS, 'known_marketplaces.json'), listed());
      },
    });
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout.at(-1), `WROTE Claude Code: ${UPDATING} is on in ${SETTINGS}`);
  });

  it('only shows it without --yes', async () => {
    const kit = await installedMachine();
    assert.equal(await lastLine(kit, []), `PREVIEW nothing written (add --yes to write) Claude Code: ${UPDATING} is turned on in ${SETTINGS}`);
    assert.equal(kit.files.get(SETTINGS), undefined);
  });

  it("leaves a person's own off alone, whether the settings or the host's list holds it", async () => {
    const off = JSON.stringify({ extraKnownMarketplaces: { teamrig: { source: SOURCE, autoUpdate: false } } });
    for (const kit of [await installedMachine(off), await installedMachine('{}', listed({ autoUpdate: false }))]) {
      const before = kit.files.get(SETTINGS);
      assert.equal(await lastLine(kit, ['--yes']), `UNCHANGED Claude Code: ${UPDATING} is already off, as chosen before`);
      assert.equal(kit.files.get(SETTINGS), before);
    }
  });

  it("leaves a teamrig marketplace of another repository alone, whether the host's list or the settings name it", async () => {
    const fork = { source: 'github', repo: 'someone/teamrig' };
    const forked = JSON.stringify({ extraKnownMarketplaces: { teamrig: { source: fork } } });
    for (const kit of [await installedMachine('{}', listed({ source: fork })), await installedMachine(forked)]) {
      const before = kit.files.get(SETTINGS);
      for (const argv of [[], ['--yes']]) {
        assert.equal(await lastLine(kit, argv), `UNCHANGED Claude Code: ${UPDATING} is left as it is, as that marketplace does not come from teamrig's own repository (teamrig/teamrig)`);
      }
      assert.equal(kit.files.get(SETTINGS), before);
    }
  });

  it('leaves it alone where the person turned kit auto-update off, or its record does not read', async () => {
    const path = kitAutoUpdatePath(KIT_HOME);
    for (const [record, reads] of [
      [JSON.stringify({ [VERSION_FIELD]: KIT_AUTO_UPDATE_FORMAT, on: false }), 'off'],
      ['not json', `off (${path} is malformed, so it reads as off)`],
    ] as const) {
      const kit = await installedMachine();
      await kit.files.write(path, record);
      assert.equal(await lastLine(kit, ['--yes']), `UNCHANGED Claude Code: ${UPDATING} is left as it is, as kit auto-update is ${reads}`);
      assert.equal(kit.files.get(SETTINGS), undefined);
    }
  });

  it('turns it on where the person turned kit auto-update on', async () => {
    const kit = await installedMachine();
    await kit.files.write(kitAutoUpdatePath(KIT_HOME), JSON.stringify({ [VERSION_FIELD]: KIT_AUTO_UPDATE_FORMAT, on: true, channel: 'stable' }));
    assert.equal(await lastLine(kit, ['--yes']), `WROTE Claude Code: ${UPDATING} is on in ${SETTINGS}`);
  });

  /** Writes both records of the version in use, as `teamrig kit use` leaves them. */
  async function useVersion(kit: CliHarness, pinned: boolean): Promise<void> {
    const current: KitCurrent = { version: '0.505.0', listHash: 'a'.repeat(64), source: KIT_PLUGIN_SOURCE, pinned };
    await kit.files.write(kitCurrentRecordPath(KIT_HOME), JSON.stringify({ [VERSION_FIELD]: KIT_CURRENT_FORMAT, ...current }));
    await kit.files.write(kitCurrentPath(KIT_HOME), `${current.version}\n`);
  }

  it('leaves it alone where teamrig kit use pinned a version, with kit auto-update on or never chosen', async () => {
    const on = JSON.stringify({ [VERSION_FIELD]: KIT_AUTO_UPDATE_FORMAT, on: true, channel: 'stable' });
    for (const record of [on, undefined]) {
      const kit = await installedMachine();
      if (record !== undefined) {
        await kit.files.write(kitAutoUpdatePath(KIT_HOME), record);
      }
      await useVersion(kit, true);
      for (const argv of [[], ['--yes']]) {
        assert.equal(await lastLine(kit, argv), `UNCHANGED Claude Code: ${UPDATING} is left as it is, as teamrig kit use pinned 0.505.0 (teamrig kit use --latest clears the pin)`);
      }
      assert.equal(kit.files.get(SETTINGS), undefined);
    }
  });

  for (const [what, path, text] of [
    ['a pinned record beside another version in current', kitCurrentPath(KIT_HOME), '0.506.0\n'],
    ['a current.json that does not read', kitCurrentRecordPath(KIT_HOME), 'not json'],
  ] as const) {
    it(`leaves it alone where the records do not tell whether a version is pinned: ${what}`, async () => {
      const kit = await installedMachine();
      await useVersion(kit, true);
      await kit.files.write(path, text);
      for (const argv of [[], ['--yes']]) {
        assert.equal(await lastLine(kit, argv), `UNCHANGED Claude Code: ${UPDATING} is left as it is, as the records naming the version in use disagree or one is missing (teamrig kit use <version> names one)`);
      }
      assert.equal(kit.files.get(SETTINGS), undefined);
    });
  }

  it('turns it on where the version in use is not pinned', async () => {
    const kit = await installedMachine();
    await useVersion(kit, false);
    assert.equal(await lastLine(kit, ['--yes']), `WROTE Claude Code: ${UPDATING} is on in ${SETTINGS}`);
  });

  it('fails that host on settings that do not read, and leaves them as they are', async () => {
    const kit = await installedMachine('[]');
    assert.equal(await lastLine(kit, ['--yes'], EXIT.failed), `FAILED Claude Code: ${SETTINGS} is not a JSON object; nothing written`);
    assert.equal(kit.files.get(SETTINGS), '[]');
  });

  it('says and writes nothing of it for a host whose program is not on PATH', async () => {
    const kit = await installedMachine();
    await kit.files.remove('/bin/claude');
    assert.equal(await lastLine(kit, ['--yes']), 'SKIPPED Claude Code: claude is not on PATH');
    assert.equal(kit.files.get(SETTINGS), undefined);
  });
});

describe('teamrig setup hosts: a host that loads no plugin', () => {
  it("previews teamrig's hooks and skills in the person's own files under the host's line", async () => {
    const kit = await machine('codex');
    await kit.files.write(`${PLUGIN_ROOT}/hooks/hooks.json`, PLUGIN_HOOKS_TEXT);
    await kit.files.write(`${PLUGIN_ROOT}/skills/teamrig-guide/SKILL.md`, '---\nname: teamrig-guide\ndescription: the guide\n---\n');
    const result = await run(kit, [], codexOnly());
    assert.equal(result.code, EXIT.ok, result.stdout.concat(result.stderr).join('\n'));
    assert.equal(result.stdout[0], "SETUP Codex: teamrig's hooks and skills in your own files");
    assert.ok(result.stdout.some((line) => line.startsWith(`  PREVIEW nothing written (add --yes to write) ${CODEX_HOME}/hooks.json: `)), result.stdout.join('\n'));
    assert.ok(result.stdout.some((line) => line.startsWith(`  PREVIEW nothing written (add --yes to write) ${CODEX_HOME}/skills/teamrig: inserted 1,`)), result.stdout.join('\n'));
    assert.equal(kit.files.get(`${CODEX_HOME}/hooks.json`), undefined);
  });

  it('sets up only the skills of a host that keeps no hooks file of the person', async () => {
    const kit = await machine('codex');
    await kit.files.write(`${PLUGIN_ROOT}/skills/teamrig-guide/SKILL.md`, '---\nname: teamrig-guide\ndescription: the guide\n---\n');
    const source = codexSource();
    const skillsOnly: HostSource = (given) => ({ ...source(given), userHooks: unsupported('no hooks file of the person is kept') });
    const result = await run(kit, [], { 'codex-cli': { name: 'Codex', ports: skillsOnly, sessionVariables: NO_VARIABLES, repoGlobs: [] } });
    assert.equal(result.code, EXIT.ok, result.stdout.concat(result.stderr).join('\n'));
    assert.ok(!result.stdout.some((line) => line.includes(`${CODEX_HOME}/hooks.json`)), result.stdout.join('\n'));
    assert.ok(result.stdout.some((line) => line.startsWith(`  PREVIEW nothing written (add --yes to write) ${CODEX_HOME}/skills/teamrig: inserted 1,`)), result.stdout.join('\n'));
  });

  it("fails that host, saying why, when the plugin's own files are missing", async () => {
    const kit = await machine('codex');
    const result = await run(kit, [], codexOnly());
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout[0] ?? '', /^FAILED Codex: the plugin's hooks file .* is missing; nothing written$/u);
  });

  it("sets up the own files of a host whose sessions teamrig is not told of, with no program to look for on PATH", async () => {
    const kit = await machine();
    await kit.files.write(`${PLUGIN_ROOT}/skills/teamrig-guide/SKILL.md`, '---\nname: teamrig-guide\ndescription: the guide\n---\n');
    const source = codexSource();
    const noLauncher: HostSource = (given) => ({ ...source(given), launcher: unsupported('no session of the host is told'), userHooks: unsupported('no hooks file of the person is kept') });
    const result = await run(kit, [], { agy: { name: 'Antigravity', ports: noLauncher, sessionVariables: NO_VARIABLES, repoGlobs: [] } });
    assert.equal(result.code, EXIT.ok, result.stdout.concat(result.stderr).join('\n'));
    assert.equal(result.stdout[0], "SETUP Antigravity: teamrig's hooks and skills in your own files");
    assert.ok(result.stdout.some((line) => line.startsWith(`  PREVIEW nothing written (add --yes to write) ${CODEX_HOME}/skills/teamrig: inserted 1,`)), result.stdout.join('\n'));
  });

  it('skips a host whose sessions teamrig is not told of and that keeps no own files, naming the commands to run by hand', async () => {
    const kit = await machine();
    const result = await run(kit, ['--yes'], { bare: { name: 'Bare CLI', ports: bareHost, sessionVariables: NO_VARIABLES, repoGlobs: [] } });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['SKIPPED Bare CLI: no session of the host is told; set it up by hand with setup hooks --host and setup skills --host where it keeps those files']);
  });
});
