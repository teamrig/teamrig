import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadShippedHosts, type ShippedHosts } from '../../composition/host-ports.ts';
import { VERSION_FIELD } from '../../core/jsonl.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { KIT_CURRENT_FORMAT, kitCurrentPath, kitCurrentRecordPath } from '../../kit/kit-versions.ts';
import type { RequirementProblem } from '../../requirements/requirements.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { bareHost } from '../../testing/bare-host.ts';
import { CliHarness, TEAM, USER_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeHooks } from '../../testing/fake-hooks.ts';
import { FakeHttp } from '../../testing/fake-http.ts';
import { ARCHIVE_FORMAT, sha256Hex } from '../../ui/archive.ts';
import type { UiPin } from '../../ui/released.ts';
import { writeKitRelease } from '../../testing/kit-release.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { launcherPath } from '../../statusline/launcher.ts';
import { SHIPPED_HOST, testHooks, testPaths } from '../../testing/host.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { shippedPermissions } from '../../testing/shipped-permissions.ts';
import { ALLOW_COMMANDS, allowRulesOf } from '../../permissions/allow-sync.ts';
import { formatConfig } from '../../config/load.ts';
import { isRecord } from '../../core/guards.ts';
import type { RestorePorts } from '../../restore/ports.ts';
import { FakeLogonEntry, quietRestore } from '../../testing/fake-restore.ts';
import type { TitleSwitch } from '../../ports/host/index.ts';
import { EXIT } from '../runtime.ts';

const ADD = '/bin/claude plugin marketplace add teamrig/teamrig';
const INSTALL = '/bin/claude plugin install teamrig@teamrig';
/** An absolute kit home on every OS. */
const KIT_HOME = resolve('/', 'kit-home');
const NO_VARIABLES = { marks: [], identity: [] };
const SHIPPED: ShippedHosts = { 'claude-code': { name: 'Claude Code', ports: SHIPPED_HOST, sessionVariables: NO_VARIABLES, repoGlobs: [] } };
const PREVIEW_HOST = [
  'STEP hosts',
  '  PREVIEW nothing run (add --yes to run) Claude Code: installs teamrig from the teamrig marketplace (teamrig/teamrig)',
  '    RUN claude plugin marketplace add teamrig/teamrig',
  '    RUN claude plugin install teamrig@teamrig',
];
const PANE_ADD = '/bin/claude plugin marketplace add teamrig/teamrig-pane';
const PANE_INSTALL = '/bin/claude plugin install teamrig-ui@teamrig-pane';
const OLD_PANE_UNINSTALL = '/bin/claude plugin uninstall teamrig-pane@teamrig-pane';
const EVERY_COMMAND = [ADD, INSTALL, PANE_ADD, PANE_INSTALL];
const PREVIEW_UI = [
  'STEP task UI',
  '  PREVIEW nothing run (add --yes to run) Claude Code: docks the task UI teamrig-ui from the teamrig-pane marketplace (teamrig/teamrig-pane)',
  '    RUN claude plugin marketplace add teamrig/teamrig-pane',
  '    RUN claude plugin install teamrig-ui@teamrig-pane',
];
const INSTALLED_UI = ['STEP task UI', '  INSTALLED Claude Code: the task UI teamrig-ui is docked; a new session shows it'];
const SKIPPED_UI = ['STEP task UI', '  SKIPPED the task UI: it runs on the kit, whose step failed'];
const SKIPPED_STATUS = ['STEP status line', '  SKIPPED the status line: it runs on the kit, whose step failed'];
const SETTINGS = testPaths().userSettings(USER_HOME);
const LAUNCHER = launcherPath(KIT_HOME);
const STATUS_COMMAND = statusCommandOf(LAUNCHER);
const PREVIEW_STATUS = [
  'STEP status line',
  '  PREVIEW nothing written (add --yes to write) the status line launcher every AI CLI runs',
  `    WRITE ${LAUNCHER}`,
  '  PREVIEW nothing written (add --yes to write) Claude Code: teamrig becomes the status line',
  `    CHANGE ${SETTINGS} statusLine.command: (none) -> ${STATUS_COMMAND}`,
];
const INSTALLED_STATUS = [
  'STEP status line',
  '  WROTE the status line launcher every AI CLI runs',
  `    WRITE ${LAUNCHER}`,
  `  INSTALLED Claude Code: teamrig is the status line in ${SETTINGS}; a new session shows it`,
];
const PERMISSIONS = shippedPermissions();
/** teamrig's own allow rules, as the auto mode step syncs them into settings that hold none. */
const ADD_RULES = allowRulesOf(PERMISSIONS, ALLOW_COMMANDS).map((rule) => `    ADD ${SETTINGS} ${PERMISSIONS.allowSetting}: ${rule}`);
const NO_TEAM_NOTE = "  NOTE no team here, so only teamrig's allow rules are synced; a team's own trusted routes come with teamrig automode install --yes in its project";
const PREVIEW_AUTO = ['STEP auto mode', `  PREVIEW nothing written (add --yes to write) Claude Code: teamrig's allow rules join ${SETTINGS}`, ...ADD_RULES, NO_TEAM_NOTE];
const SETTINGS_BACKUP = join(KIT_HOME, 'backups', 'claude-settings.json');
/** The auto mode step after the status line step wrote the settings, whose old file it keeps. */
const INSTALLED_AUTO = [
  'STEP auto mode',
  `  INSTALLED Claude Code: teamrig's allow rules are in ${SETTINGS}; the old settings file is at ${SETTINGS_BACKUP}`,
  ...ADD_RULES,
  NO_TEAM_NOTE,
];
const SKIPPED_AUTO = ['STEP auto mode', '  SKIPPED the auto mode: it runs on the kit, whose step failed'];
const TITLE_VARIABLE = 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE';
/** The second old settings file one run keeps: named by the harness's clock, as the first took the plain name. */
const SECOND_BACKUP = join(KIT_HOME, 'backups', 'claude-settings.203001081000.json');
const TITLE_CHANGE = `    CHANGE ${SETTINGS} env.${TITLE_VARIABLE}: (none) -> 1`;
const PREVIEW_TITLE = ['STEP tab title', "  PREVIEW nothing written (add --yes to write) Claude Code: its own tab title gives way to teamrig's", TITLE_CHANGE];
const INSTALLED_TITLE = [
  'STEP tab title',
  `  INSTALLED Claude Code: teamrig's tab title stays, env.${TITLE_VARIABLE} is on in ${SETTINGS}; the old settings file is at ${SECOND_BACKUP}; a new session shows it`,
  TITLE_CHANGE,
];
const SKIPPED_TITLE =['STEP tab title', '  SKIPPED the tab title: it runs on the kit, whose step failed'];
const NA_RESTORE = ['STEP restore', '  n/a this machine: teamrig can set up the logon check on Windows only so far, not on linux; after a crash or reboot, run teamrig restore run'];
const SKIPPED_RESTORE = ['STEP restore', '  SKIPPED the restore: it runs on the kit, whose step failed'];

function routesSettingOf(): string {
  const { routes } = PERMISSIONS;
  if (routes === undefined) throw new Error('the shipped host has no trusted routes');
  return routes.routesSetting;
}

/** The status line command the shipped host makes of the launcher at `launcher`, with no status line before it. */
function statusCommandOf(launcher: string): string {
  const { statusLine } = SHIPPED_HOST({ env: {}, platform: 'linux' });
  if (isUnsupported(statusLine)) throw new Error(`the shipped host draws no status line: ${statusLine.notice}`);
  const planned = statusLine.install({}, launcher);
  if (!planned.ok || planned.value.after === undefined) throw new Error('the shipped host plans no status line');
  return planned.value.after;
}

/** The lines of the step `step`, up to the next step. */
function stepLines(stdout: readonly string[], step: string): readonly string[] {
  const from = stdout.indexOf(`STEP ${step}`);
  const next = stdout.findIndex((line, at) => at > from && line.startsWith('STEP '));
  return stdout.slice(from, next === -1 ? undefined : next);
}
const PLUGIN_LIST = join(USER_HOME, '.claude', 'plugins', 'installed_plugins.json');
const UI_URL = 'https://releases.example/pane/teamrig-ui.json';
const UI_ARCHIVE = `${JSON.stringify({
  format: ARCHIVE_FORMAT,
  version: '0.90.0',
  interface: '1.0',
  entry: 'ui/main.js',
  files: [
    { path: 'package.json', text: '{"type":"module"}\n' },
    { path: 'ui/main.js', text: 'export {};\n' },
  ],
})}\n`;
const UI_PIN: UiPin = { version: '0.90.0', url: UI_URL, sha256: sha256Hex(new TextEncoder().encode(UI_ARCHIVE)) };
/** An AI CLI on PATH whose program installs no plugin and that keeps no files of the person's: the standalone UI's. */
const STANDALONE: ShippedHosts = {
  standalone: { name: 'Some CLI', ports: (given) => ({ ...bareHost(), launcher: SHIPPED_HOST(given).launcher }), sessionVariables: NO_VARIABLES, repoGlobs: [] },
};
const READY = ['STEP prerequisites', '  UNCHANGED every prerequisite is met', 'STEP kit', `  UNCHANGED teamrig ${KIT_VERSION} is current in ${KIT_HOME}`];

/**
 * A machine with the claude program on PATH, its kit home running this version unless `kit` is false, standing in
 * no team, as install runs before one is made, unless `inTeam`: then in team app, whose config is not made.
 */
async function machine(kit = true, inTeam = false): Promise<CliHarness> {
  const harness = inTeam ? new CliHarness(TEAM) : new CliHarness(TEAM, null);
  await harness.files.write('/bin/claude', '');
  if (kit) {
    const record = { [VERSION_FIELD]: KIT_CURRENT_FORMAT, version: KIT_VERSION, listHash: 'a'.repeat(64), source: { kind: 'claude-code-plugin' }, pinned: false };
    await harness.files.write(kitCurrentRecordPath(KIT_HOME), `${JSON.stringify(record)}\n`);
    await harness.files.write(kitCurrentPath(KIT_HOME), `${KIT_VERSION}\n`);
  }
  return harness;
}

interface InstallRun {
  readonly hooks?: FakeHooks;
  /** The run's own terminal: false as under an AI CLI's shell tool; default true. */
  readonly interactive?: boolean;
  /** An agent's mark in the run's environment. */
  readonly agent?: boolean;
  /** An environment variable a shipped AI CLI sets in its agent's runs, set in the run's environment. */
  readonly mark?: string;
  /** The AI CLIs this teamrig ships; default Claude Code alone. */
  readonly shippedHosts?: ShippedHosts;
  readonly stdin?: string;
  readonly problems?: readonly RequirementProblem[];
  /** The script of the running teamrig, whose folder a release install copies. */
  readonly self?: string;
  readonly releasedUi?: UiPin;
  readonly http?: FakeHttp;
  /** The machine's restore ports; default none that can set a logon check. */
  readonly restore?: RestorePorts;
}

function run(kit: CliHarness, argv: readonly string[], given: InstallRun = {}): ReturnType<CliHarness['run']> {
  const problems = given.problems ?? [];
  const options: RunOptions = {
    hooks: given.hooks ?? new FakeHooks(),
    platform: 'linux',
    env: { PATH: '/bin', TEAMRIG_HOME: KIT_HOME, ...(given.agent === true ? { CLAUDECODE: '1' } : {}), ...(given.mark === undefined ? {} : { [given.mark]: '1' }) },
    probe: new MemoryPathProbe(kit.files),
    shippedHosts: given.shippedHosts ?? SHIPPED,
    interactive: given.interactive ?? true,
    requirements: { problems: async () => problems },
    ...(given.releasedUi === undefined ? {} : { releasedUi: given.releasedUi }),
    ...(given.http === undefined ? {} : { http: given.http }),
    ...(given.restore === undefined ? {} : { restore: given.restore }),
    ...(given.stdin === undefined ? {} : { stdin: given.stdin }),
    ...(given.self === undefined ? {} : { self: { node: '/usr/bin/node', script: given.self, execArgv: [] } }),
  };
  return kit.run(['install', ...argv], options);
}

describe('teamrig install', () => {
  it('shows each step without --yes off a terminal, runs nothing, and names the run that installs', async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, [], { hooks, interactive: false });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [...READY, ...PREVIEW_HOST, ...PREVIEW_UI, ...PREVIEW_STATUS, ...PREVIEW_AUTO, ...PREVIEW_TITLE, ...NA_RESTORE, 'NOTE nothing written: run teamrig install --yes in your own terminal to install']);
    assert.deepEqual(hooks.ran, []);
  });

  it('with --yes takes the current kit as it is and sets up each AI CLI', async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], { hooks });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      ...READY,
      'STEP hosts',
      '  INSTALLED Claude Code: teamrig from the teamrig marketplace (teamrig/teamrig); a new session runs it',
      ...INSTALLED_UI,
      ...INSTALLED_STATUS,
      ...INSTALLED_AUTO,
      ...INSTALLED_TITLE,
      ...NA_RESTORE,
    ]);
    assert.deepEqual(hooks.commands, EVERY_COMMAND);
  });

  it('fails the kit step where this version is not installed and the run names no release, and skips the AI CLIs', async () => {
    const kit = await machine(false);
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], { hooks });
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout.slice(2), [
      'STEP kit',
      `  FAILED teamrig ${KIT_VERSION} is not installed in ${KIT_HOME}, and this run names no release to install: run npx teamrig install, which names it`,
      'STEP hosts',
      '  SKIPPED every AI CLI: their hooks run the kit, whose step failed',
      ...SKIPPED_UI,
      ...SKIPPED_STATUS,
      ...SKIPPED_AUTO,
      ...SKIPPED_TITLE,
      ...SKIPPED_RESTORE,
    ]);
    assert.deepEqual(hooks.ran, []);
  });

  it('names a missing prerequisite and exits failed, and still runs the other steps', async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], { hooks, problems: [{ kind: 'git-missing' }] });
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout[0], 'STEP prerequisites');
    assert.match(result.stdout[1] ?? '', /^ {2}FAILED .*git/);
    assert.deepEqual(hooks.commands, EVERY_COMMAND);
  });

  describe('with the release --tag and --commit name', () => {
    const CLONE = join('/', 'srv', 'install', 'teamrig', 'plugins', 'teamrig');
    const RELEASE = ['--tag', `v${KIT_VERSION}`, '--commit', 'c'.repeat(40)];

    it("previews the kit step as kit install does, its lines under the step, and writes nothing", async () => {
      const kit = await machine(false);
      await writeKitRelease(kit.files, CLONE, KIT_VERSION);
      const result = await run(kit, RELEASE, { interactive: false, self: join(CLONE, 'dist', 'cli', 'main.js') });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(result.stdout[2], 'STEP kit');
      assert.match(result.stdout[3] ?? '', new RegExp(`^ {2}PREVIEW nothing written .*github-release v${KIT_VERSION}`, 'u'));
      assert.equal(kit.files.get(kitCurrentPath(KIT_HOME)), undefined);
    });

    it('fails the kit step on a refused release, naming why, and skips the AI CLIs', async () => {
      const kit = await machine(false);
      const hooks = new FakeHooks();
      const source = join('/', 'srv', 'src', 'teamrig', 'plugins', 'teamrig', 'dist', 'cli', 'main.js');
      const result = await run(kit, [...RELEASE, '--yes'], { hooks, self: source });
      assert.equal(result.code, EXIT.failed);
      assert.match(result.stdout[3] ?? '', /^ {2}FAILED teamrig install: .* holds no integrity list/u);
      assert.deepEqual(result.stdout.slice(4), ['STEP hosts', '  SKIPPED every AI CLI: their hooks run the kit, whose step failed', ...SKIPPED_UI, ...SKIPPED_STATUS, ...SKIPPED_AUTO, ...SKIPPED_TITLE, ...SKIPPED_RESTORE]);
      assert.deepEqual([hooks.ran, kit.files.get(kitCurrentPath(KIT_HOME))], [[], undefined]);
    });
  });

  it('refuses a --host that names no AI CLI teamrig ships', async () => {
    const kit = await machine();
    const result = await run(kit, ['--host', 'claude-code', '--yes']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const unknown = await run(kit, ['--host', 'nope', '--yes']);
    assert.notEqual(unknown.code, EXIT.ok);
  });

  it("asks the person a yes in their own terminal after the preview, and writes on a typed y", async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, [], { hooks, stdin: 'y\n' });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(result.stdout.includes(`Install teamrig ${KIT_VERSION} as shown? [y/N]`), result.stdout.join('\n'));
    assert.deepEqual(hooks.commands, EVERY_COMMAND);
  });

  it('writes nothing when the person types no yes', async () => {
    for (const stdin of ['\n', 'no\n', '']) {
      const kit = await machine();
      const hooks = new FakeHooks();
      const result = await run(kit, [], { hooks, stdin });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.equal(result.stdout.at(-1), 'NOTE nothing written: no yes was typed', JSON.stringify(stdin));
      assert.deepEqual(hooks.ran, [], JSON.stringify(stdin));
    }
  });

  it("never asks in an agent's run, even in a terminal, and refuses its --yes", async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const preview = await run(kit, [], { hooks, agent: true, stdin: 'y\n' });
    assert.equal(preview.code, EXIT.ok, preview.stderr.join('\n'));
    assert.ok(!preview.stdout.some((line) => line.includes('[y/N]')), preview.stdout.join('\n'));
    assert.deepEqual(hooks.ran, []);
    const written = await run(kit, ['--yes'], { hooks, agent: true });
    assert.notEqual(written.code, EXIT.ok);
    assert.deepEqual(hooks.ran, []);
  });

  it("never asks under the agent's mark of any AI CLI teamrig ships, though a y is typed in a terminal (T7051 G1)", async () => {
    // Each shipped AI CLI's own marks, over the spec's ports: the marks decide who runs it, not the machine's files.
    const loaded = Object.entries(await loadShippedHosts(hostDeps().run));
    const shippedHosts: ShippedHosts = Object.fromEntries(loaded.map(([id, host]) => [id, { ...host, ports: SHIPPED_HOST }]));
    const hosts = Object.entries(shippedHosts);
    assert.ok(hosts.length >= 3, 'every shipped AI CLI is loaded');
    for (const [id, host] of hosts) {
      assert.ok(host.sessionVariables.marks.length > 0, `${id} names a mark of its agent's runs`);
      for (const mark of host.sessionVariables.marks) {
        const kit = await machine();
        const hooks = new FakeHooks();
        const before = new Map(kit.files.paths().map((path) => [path, kit.files.get(path)]));
        const result = await run(kit, [], { hooks, mark, shippedHosts, stdin: 'y\n' });
        assert.equal(result.code, EXIT.ok, `${id} ${mark}: ${result.stderr.join('\n')}`);
        assert.ok(!result.stdout.some((line) => line.includes('[y/N]')), `${id} ${mark}: ${result.stdout.join('\n')}`);
        assert.deepEqual(hooks.ran, [], `${id} ${mark}`);
        assert.deepEqual(new Map(kit.files.paths().map((path) => [path, kit.files.get(path)])), before, `${id} ${mark} wrote nothing`);
      }
    }
  });

  describe('the task UI step', () => {
    /** The plugin list holding teamrig and the installs `panes` names, each `[key, entry]`. */
    async function listing(kit: CliHarness, panes: Readonly<Record<string, readonly Record<string, string>[]>>): Promise<void> {
      const plugins = { 'teamrig@teamrig': [{ scope: 'user', installPath: '/p/teamrig', version: KIT_VERSION }], ...panes };
      await kit.files.write(PLUGIN_LIST, JSON.stringify({ version: 2, plugins }));
    }

    /** The lines from the task UI step on. */
    function taskUiLines(stdout: readonly string[]): readonly string[] {
      return stepLines(stdout, 'task UI');
    }

    it('leaves the docked task UI as it is when the plugin list holds it', async () => {
      const kit = await machine();
      await listing(kit, { 'teamrig-ui@teamrig-pane': [{ scope: 'user', installPath: '/p/ui', version: '0.90.0' }] });
      const hooks = new FakeHooks();
      const result = await run(kit, ['--yes'], { hooks });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(taskUiLines(result.stdout), ['STEP task UI', '  UNCHANGED Claude Code: the docked task UI teamrig-ui 0.90.0 is installed']);
      assert.deepEqual(hooks.ran, []);
    });

    it('moves a machine off the old teamrig-pane name, and names a project install of it for the person', async () => {
      const kit = await machine();
      await listing(kit, {
        'teamrig-pane@teamrig-pane': [
          { scope: 'user', installPath: '/p/old', version: '0.80.0' },
          { scope: 'project', projectPath: '/work/app', installPath: '/p/old', version: '0.80.0' },
        ],
      });
      const hooks = new FakeHooks();
      const result = await run(kit, ['--yes'], { hooks });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(taskUiLines(result.stdout), [
        ...INSTALLED_UI,
        "    NOTE Claude Code: teamrig-pane, the task UI's name before the rename, is still installed for the project /work/app; uninstall it there",
      ]);
      assert.deepEqual(hooks.commands, [PANE_ADD, PANE_INSTALL, OLD_PANE_UNINSTALL]);
    });

    it('only uninstalls the old name where the new one is docked already, and previews it first', async () => {
      const kit = await machine();
      await listing(kit, {
        'teamrig-ui@teamrig-pane': [{ scope: 'user', installPath: '/p/ui', version: '0.90.0' }],
        'teamrig-pane@teamrig-pane': [{ scope: 'user', installPath: '/p/old', version: '0.80.0' }],
      });
      const preview = await run(kit, [], { interactive: false });
      assert.deepEqual(taskUiLines(preview.stdout).slice(0, 3), [
        'STEP task UI',
        '  PREVIEW nothing run (add --yes to run) Claude Code: uninstalls teamrig-pane, its name before the rename',
        '    RUN claude plugin uninstall teamrig-pane@teamrig-pane',
      ]);
      const hooks = new FakeHooks();
      assert.equal((await run(kit, ['--yes'], { hooks })).code, EXIT.ok);
      assert.deepEqual(hooks.commands, [OLD_PANE_UNINSTALL]);
    });

    it('fails the step, naming the step, when the docking run fails', async () => {
      const kit = await machine();
      await listing(kit, {});
      const hooks = new FakeHooks().answer(PANE_INSTALL.split(' '), { lines: ['no such plugin'], end: 1 });
      const result = await run(kit, ['--yes'], { hooks });
      assert.equal(result.code, EXIT.failed);
      assert.match(taskUiLines(result.stdout)[1] ?? '', /^ {2}FAILED Claude Code: .*plugin install teamrig-ui@teamrig-pane/u);
    });

    it('previews, fetches once and then keeps the pinned standalone UI for an AI CLI that docks none', async () => {
      const kit = await machine();
      const http = new FakeHttp().answers('GET', UI_URL, 200, UI_ARCHIVE);
      const given = { shippedHosts: STANDALONE, releasedUi: UI_PIN, http };
      const preview = await run(kit, [], { ...given, interactive: false });
      assert.equal(
        taskUiLines(preview.stdout)[1],
        `  PREVIEW nothing fetched (add --yes to fetch) the task UI 0.90.0 for Some CLI: from ${UI_URL}, held to its sha256, not started`,
      );
      assert.equal(http.requests.length, 0);
      const written = await run(kit, ['--yes'], given);
      assert.equal(written.code, EXIT.ok, written.stdout.join('\n'));
      assert.deepEqual(taskUiLines(written.stdout), ['STEP task UI', '  INSTALLED the task UI 0.90.0 for Some CLI; teamrig ui starts it']);
      const again = await run(kit, ['--yes'], given);
      assert.deepEqual(taskUiLines(again.stdout), ['STEP task UI', '  UNCHANGED the task UI 0.90.0 for Some CLI is installed; teamrig ui starts it']);
      assert.equal(http.requests.length, 1);
    });

    it('fails on a standalone UI that cannot be fetched, and skips one this teamrig pins none of', async () => {
      const kit = await machine();
      const failed = await run(kit, ['--yes'], { shippedHosts: STANDALONE, releasedUi: UI_PIN, http: new FakeHttp().answers('GET', UI_URL, 404) });
      assert.equal(failed.code, EXIT.failed);
      assert.match(taskUiLines(failed.stdout)[1] ?? '', /^ {2}FAILED the task UI 0\.90\.0 for Some CLI: the UI 0\.90\.0 could not be fetched/u);
      const unpinned = await run(kit, ['--yes'], { shippedHosts: STANDALONE });
      assert.deepEqual(taskUiLines(unpinned.stdout), ['STEP task UI', '  SKIPPED the task UI for Some CLI: this teamrig pins no released UI']);
    });

    it('says so when no AI CLI is on this machine', async () => {
      const kit = await machine();
      await kit.files.remove('/bin/claude');
      const result = await run(kit, ['--yes']);
      assert.deepEqual(taskUiLines(result.stdout), ['STEP task UI', '  SKIPPED the task UI: no AI CLI was found on this machine']);
    });
  });

  describe('with --ask, which only asks the yes for the npm bootstrap', () => {
    /** Every file of the machine and its text, to prove a run wrote nothing. */
    const snapshot = (kit: CliHarness): Map<string, string | undefined> => new Map(kit.files.paths().map((path) => [path, kit.files.get(path)]));

    it('says a typed yes by exit 10 alone, after the same preview and question, and writes nothing', async () => {
      const kit = await machine();
      const hooks = new FakeHooks();
      const before = snapshot(kit);
      const result = await run(kit, ['--ask'], { hooks, stdin: 'y\n' });
      assert.equal(result.code, EXIT.yes, result.stderr.join('\n'));
      assert.deepEqual(result.stdout.slice(0, READY.length + PREVIEW_HOST.length), [...READY, ...PREVIEW_HOST]);
      assert.ok(result.stdout.includes(`Install teamrig ${KIT_VERSION} as shown? [y/N]`), result.stdout.join('\n'));
      assert.deepEqual(hooks.ran, []);
      assert.deepEqual(snapshot(kit), before);
    });

    it('never exits 10 on no yes, an empty input, an agent, or a run off a terminal', async () => {
      const runs: readonly (readonly [string, InstallRun])[] = [
        ['no', { stdin: 'n\n' }],
        ['enter', { stdin: '\n' }],
        ['end of input', { stdin: '' }],
        ['an agent', { agent: true, stdin: 'y\n' }],
        ['off a terminal', { interactive: false, stdin: 'y\n' }],
      ];
      for (const [name, given] of runs) {
        const kit = await machine();
        const hooks = new FakeHooks();
        const before = snapshot(kit);
        const result = await run(kit, ['--ask'], { ...given, hooks });
        assert.equal(result.code, EXIT.ok, `${name}: ${result.stderr.join('\n')}`);
        assert.deepEqual(hooks.ran, [], name);
        assert.deepEqual(snapshot(kit), before, `${name} wrote nothing`);
      }
    });

    it('refuses --ask with --yes as a usage error, running nothing', async () => {
      const kit = await machine();
      const hooks = new FakeHooks();
      const result = await run(kit, ['--ask', '--yes'], { hooks, stdin: 'y\n' });
      assert.equal(result.code, EXIT.usage);
      assert.deepEqual(hooks.ran, []);
    });
  });

  describe('the status line step', () => {
    it('writes the launcher once and the settings, then leaves both as they are on a rerun', async () => {
      const kit = await machine();
      const first = await run(kit, ['--yes']);
      assert.deepEqual(stepLines(first.stdout, 'status line'), INSTALLED_STATUS);
      assert.ok((kit.files.get(LAUNCHER) ?? '') !== '');
      const again = await run(kit, ['--yes']);
      assert.equal(again.code, EXIT.ok, again.stdout.join('\n'));
      assert.deepEqual(stepLines(again.stdout, 'status line'), ['STEP status line', `  UNCHANGED Claude Code: teamrig is already the status line in ${SETTINGS}`]);
    });

    it("chains the person's own status line behind teamrig's and keeps the old settings file", async () => {
      const kit = await machine();
      await kit.files.write(SETTINGS, JSON.stringify({ statusLine: { type: 'command', command: 'my-line' } }));
      const result = await run(kit, ['--yes']);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.match(stepLines(result.stdout, 'status line').at(-1) ?? '', /^ {2}INSTALLED Claude Code: .*; the old settings file is at /u);
      assert.match(kit.files.get(SETTINGS) ?? '', /my-line/u);
    });

    it('leaves a status line the host cannot chain to the person in a NOTE, writing nothing', async () => {
      const kit = await machine();
      const own = JSON.stringify({ statusLine: { type: 'command', command: 'a && b' } });
      await kit.files.write(SETTINGS, own);
      const result = await run(kit, ['--yes']);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const lines = stepLines(result.stdout, 'status line');
      assert.equal(lines.length, 2, lines.join('\n'));
      assert.match(lines[1] ?? '', /^ {2}NOTE Claude Code: .*&&.*; teamrig's status line is left to you$/u);
      assert.match(kit.files.get(SETTINGS) ?? '', /"command": ?"a && b"/u);
      assert.equal(kit.files.get(LAUNCHER), undefined);
    });

    it('fails on settings that are not JSON, naming the file', async () => {
      const kit = await machine();
      await kit.files.write(SETTINGS, '{ nope');
      const result = await run(kit, ['--yes']);
      assert.equal(result.code, EXIT.failed);
      assert.match(stepLines(result.stdout, 'status line')[1] ?? '', /^ {2}FAILED Claude Code: .*is not valid JSON/u);
    });

    it('says n/a for an AI CLI that draws no status line, and skips when none is on the machine', async () => {
      const kit = await machine();
      const bare = await run(kit, ['--yes'], { shippedHosts: STANDALONE });
      assert.deepEqual(stepLines(bare.stdout, 'status line'), ['STEP status line', '  n/a Some CLI: no status line is drawn']);
      assert.equal(kit.files.get(LAUNCHER), undefined);
      await kit.files.remove('/bin/claude');
      const none = await run(kit, ['--yes']);
      assert.deepEqual(stepLines(none.stdout, 'status line'), ['STEP status line', '  SKIPPED the status line: no AI CLI was found on this machine']);
    });
  });

  describe('the auto mode step', () => {
    it("syncs teamrig's allow rules, then leaves them as they are on a rerun", async () => {
      const kit = await machine();
      assert.equal((await run(kit, ['--yes'])).code, EXIT.ok);
      const again = await run(kit, ['--yes']);
      assert.equal(again.code, EXIT.ok, again.stdout.join('\n'));
      assert.deepEqual(stepLines(again.stdout, 'auto mode'), ['STEP auto mode', `  UNCHANGED Claude Code: teamrig's allow rules are already in ${SETTINGS}`, NO_TEAM_NOTE]);
    });

    it("adds the team's trusted routes in a team whose config reads, and no note", async () => {
      const kit = await machine(true, true);
      await kit.files.write(join(KIT_HOME, 'teams', 'app', 'config.json'), formatConfig(TEAM));
      const lines = stepLines((await run(kit, [], { interactive: false })).stdout, 'auto mode');
      assert.equal(lines[1], `  PREVIEW nothing written (add --yes to write) Claude Code: team app's lines and teamrig's allow rules join ${SETTINGS}`);
      assert.ok(lines.some((line) => line.startsWith(`    ADD ${SETTINGS} ${routesSettingOf()}: `)), lines.join('\n'));
      assert.ok(!lines.some((line) => line.startsWith('  NOTE ')), lines.join('\n'));
    });

    it("leaves the team's routes out, naming why, when its config does not read", async () => {
      const kit = await machine(true, true);
      const result = await run(kit, ['--yes']);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const lines = stepLines(result.stdout, 'auto mode');
      assert.ok(!lines.some((line) => line.includes(routesSettingOf())), lines.join('\n'));
      assert.match(lines.at(-1) ?? '', /^ {2}NOTE team app's lines are left out \(no team config at .*\), so only teamrig's allow rules are synced; /u);
    });

    it('fails on settings that are not JSON, naming the file, and writes no record', async () => {
      const kit = await machine();
      await kit.files.write(SETTINGS, '{ nope');
      const result = await run(kit, ['--yes']);
      assert.equal(result.code, EXIT.failed);
      assert.match(stepLines(result.stdout, 'auto mode')[1] ?? '', /^ {2}FAILED Claude Code: /u);
      assert.equal(kit.files.get(join(KIT_HOME, 'synced-allow-rules.json')), undefined);
    });

    it('says n/a for an AI CLI that keeps no permission rule, and skips when none is on the machine', async () => {
      const kit = await machine();
      const bare = await run(kit, ['--yes'], { shippedHosts: STANDALONE });
      assert.deepEqual(stepLines(bare.stdout, 'auto mode'), ['STEP auto mode', '  n/a Some CLI: no permission rule is kept']);
      await kit.files.remove('/bin/claude');
      const none = await run(kit, ['--yes']);
      assert.deepEqual(stepLines(none.stdout, 'auto mode'), ['STEP auto mode', '  SKIPPED auto mode: no AI CLI was found on this machine']);
    });
  });

  describe('the tab title step', () => {
    /** Claude Code with its hook port giving `titleSwitch` in place of its own. */
    function titledBy(titleSwitch: TitleSwitch | undefined): ShippedHosts {
      return { 'claude-code': { name: 'Claude Code', sessionVariables: NO_VARIABLES, repoGlobs: [], ports: (given) => ({ ...SHIPPED_HOST(given), hooks: { ...testHooks(given.platform), titleSwitch } }) } };
    }

    it('leaves the switch as it is on a rerun', async () => {
      const kit = await machine();
      assert.equal((await run(kit, ['--yes'])).code, EXIT.ok);
      const again = await run(kit, ['--yes']);
      assert.deepEqual(stepLines(again.stdout, 'tab title'), ['STEP tab title', `  UNCHANGED Claude Code: env.${TITLE_VARIABLE} is already on in ${SETTINGS}`]);
    });

    it('turns an off switch on and keeps the rest of the environment', async () => {
      const kit = await machine();
      await kit.files.write(SETTINGS, JSON.stringify({ env: { KEEP: 'x', [TITLE_VARIABLE]: '0' } }));
      const result = await run(kit, ['--yes'], { shippedHosts: titledBy({ variable: TITLE_VARIABLE, value: '1', on: (env) => env[TITLE_VARIABLE] === '1', settingsEnv: 'env' }) });
      assert.equal(stepLines(result.stdout, 'tab title')[2], `    CHANGE ${SETTINGS} env.${TITLE_VARIABLE}: "0" -> 1`);
      const written: unknown = JSON.parse(kit.files.get(SETTINGS) ?? '{}');
      assert.deepEqual(isRecord(written) ? written['env'] : undefined, { KEEP: 'x', [TITLE_VARIABLE]: '1' });
    });

    it('fails that AI CLI, writing nothing, where its environment setting is not an object', async () => {
      const kit = await machine();
      await kit.files.write(SETTINGS, JSON.stringify({ env: 'x' }));
      const result = await run(kit, [], { interactive: false });
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual(stepLines(result.stdout, 'tab title'), ['STEP tab title', `  FAILED Claude Code: ${SETTINGS} env is not a JSON object; nothing written`]);
    });

    it('says n/a for an AI CLI that writes no title, and names the variable where no settings hold it', async () => {
      const none = await run(await machine(), [], { interactive: false, shippedHosts: titledBy(undefined) });
      assert.deepEqual(stepLines(none.stdout, 'tab title'), ['STEP tab title', "  n/a Claude Code: it writes no tab title of its own, so teamrig's always shows"]);
      const bare = await run(await machine(), [], { interactive: false, shippedHosts: titledBy({ variable: 'NO_TITLE', value: 'on', on: () => false }) });
      assert.deepEqual(stepLines(bare.stdout, 'tab title'), ['STEP tab title', "  n/a Claude Code: it keeps no settings that set a session's environment; set NO_TITLE=on where it starts"]);
    });

    it('says n/a for an AI CLI with no hooks, and skips where no AI CLI is on the machine', async () => {
      const kit = await machine();
      const bare = stepLines((await run(kit, [], { interactive: false, shippedHosts: STANDALONE })).stdout, 'tab title');
      assert.match(bare[1] ?? '', /^ {2}n\/a Some CLI: /u);
      await kit.files.remove('/bin/claude');
      const result = await run(kit, [], { interactive: false });
      assert.deepEqual(stepLines(result.stdout, 'tab title'), ['STEP tab title', '  SKIPPED the tab title: no AI CLI was found on this machine']);
    });
  });

  describe('the restore step', () => {
    it('previews the logon check, then sets it up with --yes, then leaves it as it is', async () => {
      const kit = await machine();
      const entry = new FakeLogonEntry();
      const restore = { ...quietRestore(), logon: entry };
      const preview = stepLines((await run(kit, [], { interactive: false, restore })).stdout, 'restore');
      assert.deepEqual(preview.slice(0, 2), ['STEP restore', '  PREVIEW nothing written (add --yes to write)']);
      assert.ok(preview.some((line) => line.startsWith(`    SET ${entry.where}: (none) -> `)), preview.join('\n'));
      assert.equal(entry.command, undefined);
      const wrote = await run(kit, ['--yes'], { restore });
      assert.equal(wrote.code, EXIT.ok, wrote.stdout.join('\n'));
      assert.equal(stepLines(wrote.stdout, 'restore')[1], '  WROTE the changes below');
      assert.notEqual(entry.command, undefined);
      const again = await run(kit, ['--yes'], { restore });
      assert.deepEqual(stepLines(again.stdout, 'restore'), ['STEP restore', `  UNCHANGED ${entry.where}: the restore check already runs at logon`]);
    });

    it('fails the install where the logon check cannot be set, naming the step', async () => {
      const kit = await machine();
      const entry = new FakeLogonEntry();
      entry.failWith = 'access is denied';
      const result = await run(kit, ['--yes'], { restore: { ...quietRestore(), logon: entry } });
      assert.equal(result.code, EXIT.failed);
      assert.match(stepLines(result.stdout, 'restore')[1] ?? '', /^ {2}FAILED SET .*access is denied/u);
    });
  });
});
