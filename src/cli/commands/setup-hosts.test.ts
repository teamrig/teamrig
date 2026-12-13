import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { loadShippedHosts, type HostSource, type ShippedHosts } from '../../composition/host-ports.ts';
import { isUnsupported, unsupported } from '../../ports/host/index.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { bareHost } from '../../testing/bare-host.ts';
import { CliHarness, TEAM, USER_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeHooks } from '../../testing/fake-hooks.ts';
import { SESSIONS_ONLY_HOST, SHIPPED_HOST } from '../../testing/host.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { EXIT } from '../runtime.ts';

const PLUGINS = join(USER_HOME, '.claude', 'plugins');
const ADD = '/bin/claude plugin marketplace add teamrig/teamrig';
const INSTALL = '/bin/claude plugin install teamrig@teamrig';
/** The quiet world's CLI runs from /opt/teamrig/dist/cli/main.js, so its plugin root is /opt/teamrig. */
const PLUGIN_ROOT = '/opt/teamrig';
const PLUGIN_HOOKS_TEXT = readFileSync(new URL('../../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8');
const CODEX_HOME = '/srv/codex';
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

  it('leaves out the add step when the marketplace is already listed', async () => {
    const kit = await machine('claude');
    await kit.files.write(join(PLUGINS, 'known_marketplaces.json'), JSON.stringify({ teamrig: { source: { source: 'github', repo: 'teamrig/teamrig' }, installLocation: '/clones/teamrig' } }));
    const hooks = new FakeHooks();
    await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.deepEqual(hooks.commands, [INSTALL]);
  });

  it('runs nothing where teamrig is installed, and names the update step', async () => {
    const kit = await machine('claude');
    const plugins = { 'teamrig@kit': [{ scope: 'user', installPath: '/cache/kit/teamrig/0.505.0', version: '0.505.0' }] };
    await kit.files.write(join(PLUGINS, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], claudeOnly(), hooks);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout[0], 'UNCHANGED Claude Code: teamrig 0.505.0 is installed');
    assert.ok(result.stdout.slice(1).every((line) => line.startsWith('  NOTE to update it: claude plugin ')), result.stdout.join('\n'));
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
