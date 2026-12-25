import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadShippedHosts, type ShippedHost } from '../../composition/host-ports.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { cliLauncherFolder, cliLauncherPath } from '../../restore/cli-launcher.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { CliHarness, TEAM, USER_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeHooks } from '../../testing/fake-hooks.ts';
import { FakeUserPath, quietRestore } from '../../testing/fake-restore.ts';
import { SHIPPED_HOST } from '../../testing/host.ts';
import { seedKitHome } from '../../testing/kit-home.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { EXIT } from '../runtime.ts';
import { selfCheckStep } from './install-self-check.ts';

const NO_VARIABLES = { marks: [], identity: [] };
const KIT_HOME = resolve('/', 'kit-home');
const CODEX_HOME = '/srv/codex';
/** The quiet host's own teamrig runs from here, so `setup hooks` plans the hooks of this plugin root. */
const PLUGIN_ROOT = '/opt/teamrig';
const PLUGIN_HOOKS_TEXT = readFileSync(new URL('../../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8');
const PLUGIN_LIST = join(USER_HOME, '.claude', 'plugins', 'installed_plugins.json');

const CLAUDE: ShippedHost = { name: 'Claude Code', ports: SHIPPED_HOST, sessionVariables: NO_VARIABLES, repoGlobs: [] };
const codexSource = Object.values(await loadShippedHosts(hostDeps().run))
  .map((entry) => entry.ports)
  .find((source) => {
    const { userHooks } = source(hostDeps());
    return !isUnsupported(userHooks) && userHooks.host === 'codex';
  });

function codex(): ShippedHost {
  assert.ok(codexSource, 'no shipped host keeps a hooks file of the person');
  return { name: 'Codex', ports: codexSource, sessionVariables: NO_VARIABLES, repoGlobs: [] };
}

const OK_LINE = '  OK teamrig is set up: the kit home runs it, your PATH holds it and each AI CLI here loads it';

/** A machine as a passing install leaves it: an intact kit home, claude on PATH listing teamrig's plugin. */
async function machine(): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  await seedKitHome(kit.files, KIT_HOME, KIT_VERSION);
  await kit.files.write('/bin/claude', '');
  await kit.files.write(PLUGIN_LIST, JSON.stringify({ version: 2, plugins: { 'teamrig@teamrig': [{ scope: 'user', installPath: '/p/teamrig', version: KIT_VERSION }] } }));
  return kit;
}

function options(kit: CliHarness, userPath = new FakeUserPath([cliLauncherFolder(KIT_HOME)])): RunOptions {
  return {
    hooks: new FakeHooks(),
    platform: 'linux',
    env: { PATH: '/bin', CODEX_HOME, TEAMRIG_HOME: KIT_HOME },
    probe: new MemoryPathProbe(kit.files),
    restore: { ...quietRestore(), userPath },
  };
}

async function check(kit: CliHarness, hosts: readonly ShippedHost[], write = true, given = options(kit)): Promise<{ readonly code: number; readonly lines: readonly string[] }> {
  const lines: string[] = [];
  const runtime = kit.runtime(given, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
  const code = await selfCheckStep(runtime, hosts, write, undefined);
  return { code, lines };
}

describe('teamrig install: the self-check (T7631)', () => {
  it('says once that teamrig is set up where the kit home, PATH and each AI CLI hold it', async () => {
    const kit = await machine();
    assert.deepEqual(await check(kit, [CLAUDE]), { code: EXIT.ok, lines: ['STEP self-check', OK_LINE] });
  });

  it('only says what it will read in a preview, reading nothing', async () => {
    const kit = new CliHarness(TEAM);
    assert.deepEqual(await check(kit, [CLAUDE], false), {
      code: EXIT.ok,
      lines: ['STEP self-check', '  PREVIEW the self-check reads back what the install wrote: the kit home, your PATH and teamrig in each AI CLI'],
    });
  });

  it("fails where claude's plugin install exited 0 but its plugin list holds no teamrig", async () => {
    const kit = await machine();
    await kit.files.write(PLUGIN_LIST, JSON.stringify({ version: 2, plugins: {} }));
    const result = await check(kit, [CLAUDE]);
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.lines.slice(1), [
      `  FAILED Claude Code: its plugin list (${PLUGIN_LIST}) does not hold teamrig's plugin, so its sessions run without teamrig: run npx teamrig install again`,
    ]);
  });

  describe('a plugin older than the kit (T7975)', () => {
    const OLD = '0.505.0';

    /** The machine with claude's plugin at OLD, from a marketplace folder that publishes `published`. */
    async function behind(published: string): Promise<CliHarness> {
      const kit = await machine();
      await kit.files.write(PLUGIN_LIST, JSON.stringify({ version: 2, plugins: { 'teamrig@kit': [{ scope: 'user', installPath: '/p/teamrig', version: OLD }] } }));
      await kit.files.write(join(USER_HOME, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ kit: { source: { source: 'directory', path: '/market' }, installLocation: '/market' } }));
      await kit.files.write(join('/market', '.claude-plugin/marketplace.json'), JSON.stringify({ name: 'kit', plugins: [{ name: 'teamrig', source: './plugins/teamrig' }] }));
      await kit.files.write(join('/market', 'plugins/teamrig/.claude-plugin/plugin.json'), JSON.stringify({ name: 'teamrig', version: published }));
      return kit;
    }

    it('fails while its marketplace publishes a newer one', async () => {
      const result = await check(await behind(KIT_VERSION), [CLAUDE]);
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual(result.lines.slice(1), [
        `  FAILED Claude Code: its teamrig plugin is ${OLD}, behind the kit's ${KIT_VERSION}, and its marketplace publishes ${KIT_VERSION}, so its sessions run old hooks: run npx teamrig install again`,
      ]);
    });

    it('passes where its marketplace publishes nothing newer', async () => {
      assert.deepEqual(await check(await behind(OLD), [CLAUDE]), { code: EXIT.ok, lines: ['STEP self-check', OK_LINE] });
    });
  });

  it('skips an AI CLI that is not on this machine', async () => {
    const kit = await machine();
    await kit.files.remove('/bin/claude');
    await kit.files.remove(PLUGIN_LIST);
    assert.deepEqual(await check(kit, [CLAUDE]), { code: EXIT.ok, lines: ['STEP self-check', OK_LINE] });
  });

  it("fails where the user's PATH lacks the kit's bin folder", async () => {
    const kit = await machine();
    const userPath = new FakeUserPath();
    const result = await check(kit, [CLAUDE], true, options(kit, userPath));
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.lines.slice(1), [
      `  FAILED your PATH (${userPath.where}) does not hold ${cliLauncherFolder(KIT_HOME)}, so a new terminal finds no teamrig: run npx teamrig install again, which puts it there`,
    ]);
  });

  it("fails where the kit home's launcher is gone", async () => {
    const kit = await machine();
    await kit.files.remove(cliLauncherPath(KIT_HOME));
    const result = await check(kit, [CLAUDE]);
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.lines.length, 2, result.lines.join('\n'));
    assert.match(result.lines[1] ?? '', /^ {2}FAILED the kit home cannot run teamrig: /u);
  });

  it("names every problem, one line each, an AI CLI's own hooks file too", async () => {
    const kit = await machine();
    await kit.files.write('/bin/codex', '');
    await kit.files.write(`${PLUGIN_ROOT}/hooks/hooks.json`, PLUGIN_HOOKS_TEXT);
    await kit.files.remove(PLUGIN_LIST);
    const result = await check(kit, [CLAUDE, codex()], true, options(kit, new FakeUserPath()));
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.lines.length, 4, result.lines.join('\n'));
    assert.match(result.lines[1] ?? '', /^ {2}FAILED your PATH /u);
    assert.match(result.lines[2] ?? '', /^ {2}FAILED Claude Code: its plugin list /u);
    assert.match(result.lines[3] ?? '', /^ {2}FAILED Codex: its hooks file \S+ lacks teamrig's hooks, so its sessions run without teamrig: /u);
  });

  it("passes an AI CLI whose own hooks file holds teamrig's hooks, as setup hosts leaves it", async () => {
    const kit = await machine();
    await kit.files.write('/bin/codex', '');
    await kit.files.write(`${PLUGIN_ROOT}/hooks/hooks.json`, PLUGIN_HOOKS_TEXT);
    await kit.files.write(`${PLUGIN_ROOT}/skills/teamrig-guide/SKILL.md`, '---\nname: teamrig-guide\ndescription: the guide\n---\n');
    const setUp = await kit.run(['setup', 'hosts', '--yes'], { ...options(kit), shippedHosts: { 'codex-cli': codex() } });
    assert.equal(setUp.code, EXIT.ok, setUp.stdout.concat(setUp.stderr).join('\n'));
    assert.deepEqual(await check(kit, [CLAUDE, codex()]), { code: EXIT.ok, lines: ['STEP self-check', OK_LINE] });
  });
});
