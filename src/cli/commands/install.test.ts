import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadShippedHosts, type ShippedHosts } from '../../composition/host-ports.ts';
import { VERSION_FIELD } from '../../core/jsonl.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { kitCurrentPath } from '../../kit/kit-versions.ts';
import type { RequirementProblem } from '../../requirements/requirements.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { bareHost } from '../../testing/bare-host.ts';
import { seedKitHome } from '../../testing/kit-home.ts';
import { teamPaths } from '../../core/home.ts';
import { CliHarness, TEAM, USER_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeHooks } from '../../testing/fake-hooks.ts';
import { FakeHttp } from '../../testing/fake-http.ts';
import { ARCHIVE_FORMAT, sha256Hex } from '../../ui/archive.ts';
import type { UiPin } from '../../ui/released.ts';
import { writeKitRelease } from '../../testing/kit-release.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { launcherPath } from '../../statusline/launcher.ts';
import { LEGACY_PERMISSION_HOST, LEGACY_PERMISSION_SETTINGS, SHIPPED_HOST, testHooks, testPaths } from '../../testing/host.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { shippedPermissions } from '../../testing/shipped-permissions.ts';
import { ALLOW_COMMANDS, allowRulesOf } from '../../permissions/allow-sync.ts';
import { formatConfig } from '../../config/load.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import type { RestorePorts } from '../../restore/ports.ts';
import { FakeLogonEntry, FakeUserPath, quietRestore } from '../../testing/fake-restore.ts';
import { cliLauncherFolder } from '../../restore/cli-launcher.ts';
import type { HostDenyEdit, TitleSwitch } from '../../ports/host/index.ts';
import { EXIT } from '../runtime.ts';
import type { CredentialStore } from '../../core/credentials.ts';
import type { KeyPorts } from '../../core/terminal.ts';
import { GITHUB_KEY_CHECK_URL } from '../../issues/github-key-check.ts';
import { tokenName } from '../../issues/token-names.ts';
import { KIT_AUTO_UPDATE_FORMAT, kitAutoUpdateChosen, kitAutoUpdatePath, readKitAutoUpdate } from '../../kit/kit-auto-update.ts';
import { NO_OWNER_PROOF, ownerProofAdapterOf, type OwnerProofAdapters } from '../../owner-proof/port.ts';
import { FakeCredentials } from '../../testing/fake-credentials.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../../testing/fake-owner-proof.ts';
import { FakeTerminal } from '../../testing/fake-terminal.ts';
import { ownerKeyPurpose } from './install-inputs.ts';
import { runInOrder, verdictLines, type InstallPart } from './install.ts';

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
const PANE_ADD = '/bin/claude plugin marketplace add teamrig/ui';
const PANE_INSTALL = '/bin/claude plugin install teamrig-ui@teamrig-pane';
const OLD_PANE_UNINSTALL = '/bin/claude plugin uninstall teamrig-pane@teamrig-pane';
const EVERY_COMMAND = [ADD, INSTALL, PANE_ADD, PANE_INSTALL];
const PREVIEW_UI = [
  'STEP task UI',
  '  PREVIEW nothing run (add --yes to run) Claude Code: docks the task UI teamrig-ui from the teamrig-pane marketplace (teamrig/ui)',
  '    RUN claude plugin marketplace add teamrig/ui',
  '    RUN claude plugin install teamrig-ui@teamrig-pane',
];
const INSTALLED_UI = ['STEP task UI', '  INSTALLED Claude Code: the task UI teamrig-ui is docked; a new session shows it'];
const SKIPPED_UI = ['STEP task UI', '  SKIPPED the task UI: it runs on the kit, whose step failed'];
const SKIPPED_STATUS = ['STEP status line', '  SKIPPED the status line: it runs on the kit, whose step failed'];
const SETTINGS = testPaths().userSettings(USER_HOME);
const LEGACY_SETTINGS = LEGACY_PERMISSION_SETTINGS(USER_HOME);
const LEGACY_SHIPPED: ShippedHosts = { 'claude-code': { name: 'Claude Code', ports: LEGACY_PERMISSION_HOST, sessionVariables: NO_VARIABLES, repoGlobs: [] } };
const DENY_BEFORE_BASH = formatConfig({ permission: { '*': 'deny', bash: { ls: 'allow' } } });
const DENY_BEFORE_BASH_WITH_STALE = formatConfig({ permission: { '*': 'deny', bash: { ls: 'allow', 'teamrig budget *': 'allow' } } });
const LEGACY_LEFT_OUT = 'NOTE permission allow rules: bash(teamrig list *) is left out: the earlier permission key "*" denies "*" (the last matching rule wins, so writing this allow would override your deny)';
const ALLOW_RECORD = join(KIT_HOME, 'synced-allow-rules.json');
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
/** The secret deny lines the shipped host words for Linux, each as the deny lines step names it. */
const DENY_LINES = PERMISSIONS.denyLines('linux', USER_HOME);
const DENY_STEPS = DENY_LINES.map((line) => `    + ${line}`);
const DENY_WHAT = `${DENY_LINES.length} secret deny lines`;
const DENY_BACKUP = join(KIT_HOME, 'backups', 'claude-settings-deny.json');
const INSTALL_RECORD = join(KIT_HOME, 'install-record.json');
const PREVIEW_DENY = ['STEP deny lines', `  PREVIEW nothing written (add --yes to write) Claude Code: ${DENY_WHAT} join ${SETTINGS}`, ...DENY_STEPS];
const INSTALLED_DENY = ['STEP deny lines', `  INSTALLED Claude Code: ${DENY_WHAT} are in ${SETTINGS}; the old file is at ${DENY_BACKUP}`, ...DENY_STEPS];
const SKIPPED_DENY = ['STEP deny lines', '  SKIPPED the deny lines: it runs on the kit, whose step failed'];
const NO_TEAM_HOOKS = ['STEP git hooks', "  NOTE no team here: a team's repositories get teamrig's hook lines from teamrig install in its project"];
const SKIPPED_HOOKS = ['STEP git hooks', '  SKIPPED the git hooks: it runs on the kit, whose step failed'];
const NA_SANDBOX = ['STEP sandbox lines', '  n/a Claude Code: a start passes its sandbox pins itself, at no cost to the session'];
const SKIPPED_SANDBOX = ['STEP sandbox lines', '  SKIPPED the sandbox lines: it runs on the kit, whose step failed'];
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
const NO_TEAM_INPUTS = "  NOTE no team here: a team's repository keys and owner key are asked by teamrig key add <owner> and teamrig owner enrol in its project";
const PREVIEW_INPUTS = ['STEP inputs', '  ASK kit auto-update: whether a session start installs each new verified release itself, on, the stable channel by default', NO_TEAM_INPUTS];
const HELD_AUTO_UPDATE = 'kit auto-update is on, the stable channel by default; teamrig kit auto-update off --yes turns it off';
const DEFAULT_INPUTS = ['STEP inputs', `  UNCHANGED ${HELD_AUTO_UPDATE}`, NO_TEAM_INPUTS];
const PREVIEW_UPDATES = ['STEP plugin updates', `  PREVIEW nothing written (add --yes to write) Claude Code: updating the teamrig marketplace by itself is turned on in ${SETTINGS} once the plugin is installed, unless you chose otherwise`];
/** The fake install lists no marketplace, so there is none to update. */
const NA_UPDATES = ['STEP plugin updates', '  n/a Claude Code: it has no teamrig marketplace it could update by itself'];
const SKIPPED_UPDATES = ['STEP plugin updates', '  SKIPPED the plugin updates: it runs on the kit, whose step failed'];
const SKIPPED_INPUTS = ['STEP inputs', '  SKIPPED the inputs: it runs on the kit, whose step failed'];
const BY_HAND = [
  '  BY HAND, in this order:',
  '    1. Claude Code: sign in: run claude, then type /login if it says you are not signed in',
  '    2. Claude Code: trust each of the team\'s project folders when claude asks at its first session there',
  '    3. Claude Code: in a session opened before this install, type /reload-plugins',
  '    4. open a new terminal: one opened before this install keeps the PATH it had, without teamrig',
];
const PREVIEW_HAND_OFF = ['STEP hand-off', "  PREVIEW the install's own checks run once it has written, each problem named with its fix", ...BY_HAND];
/** The hand-off of a run in `KIT_HOME`, which is not the default kit home. */
const DEFAULT_HAND_OFF = [
  'STEP hand-off',
  "  MISSING no teamrig on PATH; fix: start a new session of a host with the teamrig plugin enabled; a session start adds only the default kit home's folder to your PATH, so for a terminal of your own follow teamrig doctor's cli-path finding",
  ...BY_HAND,
];
const SKIPPED_HAND_OFF = ['STEP hand-off', '  SKIPPED the hand-off: it runs on the kit, whose step failed'];
const PREVIEW_SELF_CHECK = ['STEP self-check', '  PREVIEW the self-check reads back what the install wrote: the kit home, your PATH and teamrig in each AI CLI'];
const OK_SELF_CHECK = ['STEP self-check', '  OK teamrig is set up: the kit home runs it, your PATH holds it and each AI CLI here loads it'];
const SKIPPED_SELF_CHECK = ['STEP self-check', '  SKIPPED the self-check: it runs on the kit, whose step failed'];
const PASSED = `PASS teamrig ${KIT_VERSION} is installed: take the BY HAND steps above, then start a new session of your AI CLI`;
/** The verdict of a writing run that stopped at the step `step`. */
function stoppedAt(step: string): string {
  return `FAILED the install stopped at the ${step} step, so teamrig is not set up: an AI CLI started now may run without teamrig. Fix the FAILED line under STEP ${step}, then run the install again`;
}
/** What a writing run that stopped at the step `step` prints for the step `skipped` after it. */
function skippedAfter(step: string, skipped: string, what = `the ${skipped}`): readonly string[] {
  return [`STEP ${skipped}`, `  SKIPPED ${what}: the install stopped at the ${step} step, which failed`];
}
/** Every step after the kit's, as a writing run that stopped at the kit's names it. */
const SKIPPED_AFTER_KIT = [
  ...skippedAfter('kit', 'hosts', 'every AI CLI'),
  ...['task UI', 'status line', 'auto mode', 'deny lines', 'git hooks', 'sandbox lines', 'tab title', 'restore', 'inputs', 'plugin updates', 'self-check', 'hand-off'].flatMap((step) => skippedAfter('kit', step)),
];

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

/** The lines of the step `step`, up to the next step or the run's verdict. */
function stepLines(stdout: readonly string[], step: string): readonly string[] {
  const from = stdout.indexOf(`STEP ${step}`);
  const next = stdout.findIndex((line, at) => at > from && /^(STEP|PASS|FAILED) /u.test(line));
  return stdout.slice(from, next === -1 ? undefined : next);
}
const PLUGIN_LIST = join(USER_HOME, '.claude', 'plugins', 'installed_plugins.json');
const MARKETPLACES = join(USER_HOME, '.claude', 'plugins', 'known_marketplaces.json');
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
 * no team, as install runs before one is made, unless `inTeam`: then in team app, whose config is not made. Without
 * `claude`, no AI CLI is on the machine.
 */
async function machine(kit = true, inTeam = false, claude = true): Promise<CliHarness> {
  const harness = inTeam ? new CliHarness(TEAM) : new CliHarness(TEAM, null);
  if (claude) {
    await harness.files.write('/bin/claude', '');
  }
  if (kit) {
    await seedKitHome(harness.files, KIT_HOME, KIT_VERSION);
  }
  return harness;
}

/** The plugin list holding teamrig's plugin, as claude's plugin install leaves it. */
async function listTeamrig(kit: CliHarness): Promise<void> {
  await kit.files.write(PLUGIN_LIST, JSON.stringify({ version: 2, plugins: { 'teamrig@teamrig': [{ scope: 'user', installPath: '/p/teamrig', version: KIT_VERSION }] } }));
}

/** Hooks under which claude's plugin install lands, as the real program's does: the plugin list then holds teamrig. */
function landing(kit: CliHarness): FakeHooks {
  return new FakeHooks().answer(INSTALL.split(' '), { during: () => listTeamrig(kit) });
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
  /** The operating system; default Linux. */
  readonly platform?: NodeJS.Platform;
  readonly credentials?: CredentialStore;
  readonly keys?: KeyPorts;
  readonly ownerProof?: OwnerProofAdapters;
  /** The run's PATH; default /bin, where no teamrig is. */
  readonly path?: string;
}

function run(kit: CliHarness, argv: readonly string[], given: InstallRun = {}): ReturnType<CliHarness['run']> {
  const problems = given.problems ?? [];
  const options: RunOptions = {
    hooks: given.hooks ?? landing(kit),
    platform: given.platform ?? 'linux',
    env: { PATH: given.path ?? '/bin', TEAMRIG_HOME: KIT_HOME, ...(given.agent === true ? { CLAUDECODE: '1' } : {}), ...(given.mark === undefined ? {} : { [given.mark]: '1' }) },
    probe: new MemoryPathProbe(kit.files),
    shippedHosts: given.shippedHosts ?? SHIPPED,
    interactive: given.interactive ?? true,
    requirements: { problems: async () => problems },
    ...(given.releasedUi === undefined ? {} : { releasedUi: given.releasedUi }),
    ...(given.http === undefined ? {} : { http: given.http }),
    ...(given.restore === undefined ? {} : { restore: given.restore }),
    ...(given.credentials === undefined ? {} : { credentials: given.credentials }),
    ...(given.keys === undefined ? {} : { keys: given.keys }),
    ...(given.ownerProof === undefined ? {} : { ownerProof: given.ownerProof }),
    ...(given.stdin === undefined ? {} : { stdin: given.stdin }),
    ...(given.self === undefined ? {} : { self: { node: '/usr/bin/node', script: given.self, execArgv: [] } }),
  };
  return kit.run(['install', ...argv], options);
}

describe('teamrig install', () => {
  it('shows each step without --yes off a terminal, runs nothing, and names the run that installs', async () => {
    const kit = await machine();
    const hooks = landing(kit);
    const result = await run(kit, [], { hooks, interactive: false });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [...READY, ...PREVIEW_HOST, ...PREVIEW_UI, ...PREVIEW_STATUS, ...PREVIEW_AUTO, ...PREVIEW_DENY, ...NO_TEAM_HOOKS, ...NA_SANDBOX, ...PREVIEW_TITLE, ...NA_RESTORE, ...PREVIEW_INPUTS, ...PREVIEW_UPDATES, ...PREVIEW_SELF_CHECK, ...PREVIEW_HAND_OFF, 'NOTE nothing written: run teamrig install --yes in your own terminal to install']);
    assert.deepEqual(hooks.ran, []);
  });

  it('with --yes takes the current kit as it is and sets up each AI CLI', async () => {
    const kit = await machine();
    const hooks = landing(kit);
    const result = await run(kit, ['--yes'], { hooks });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      ...READY,
      'STEP hosts',
      '  INSTALLED Claude Code: teamrig from the teamrig marketplace (teamrig/teamrig); a new session runs it',
      ...INSTALLED_UI,
      ...INSTALLED_STATUS,
      ...INSTALLED_AUTO,
      ...INSTALLED_DENY,
      ...NO_TEAM_HOOKS, ...NA_SANDBOX,
      ...INSTALLED_TITLE,
      ...NA_RESTORE,
      ...DEFAULT_INPUTS,
      ...NA_UPDATES,
      ...OK_SELF_CHECK,
      ...DEFAULT_HAND_OFF,
      PASSED,
    ]);
    assert.deepEqual(hooks.commands, EVERY_COMMAND);
  });

  it('fails the kit step where this version is not installed and the run names no release, stops there and says so last', async () => {
    const kit = await machine(false);
    const hooks = landing(kit);
    const result = await run(kit, ['--yes'], { hooks });
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout.slice(2), [
      'STEP kit',
      `  FAILED teamrig ${KIT_VERSION} is not installed in ${KIT_HOME}, and this run names no release to install: run npx teamrig install, which names it`,
      ...SKIPPED_AFTER_KIT,
      stoppedAt('kit'),
    ]);
    assert.deepEqual(hooks.ran, []);
  });

  it('previews past a failed kit step, skipping each step that runs on the kit, and names the step that would fail last', async () => {
    const kit = await machine(false);
    const hooks = landing(kit);
    const result = await run(kit, [], { hooks, interactive: false });
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout[3] ?? '', /^ {2}FAILED /u);
    assert.deepEqual(result.stdout.slice(4), [
      'STEP hosts',
      '  SKIPPED every AI CLI: their hooks run the kit, whose step failed',
      ...SKIPPED_UI,
      ...SKIPPED_STATUS,
      ...SKIPPED_AUTO,
      ...SKIPPED_DENY,
      ...SKIPPED_HOOKS, ...SKIPPED_SANDBOX,
      ...SKIPPED_TITLE,
      ...SKIPPED_RESTORE,
      ...SKIPPED_INPUTS,
      ...SKIPPED_UPDATES,
      ...SKIPPED_SELF_CHECK,
      ...SKIPPED_HAND_OFF,
      'FAILED the kit step(s) would fail: fix each FAILED line above before you install',
      'NOTE nothing written: run teamrig install --yes in your own terminal to install',
    ]);
    assert.deepEqual(hooks.ran, []);
  });

  it('names a missing prerequisite, exits failed and stops there, writing nothing', async () => {
    const kit = await machine();
    const hooks = landing(kit);
    const result = await run(kit, ['--yes'], { hooks, problems: [{ kind: 'git-missing' }] });
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout[0], 'STEP prerequisites');
    assert.match(result.stdout[1] ?? '', /^ {2}FAILED .*git/);
    assert.deepEqual(result.stdout.slice(-3), [...skippedAfter('prerequisites', 'hand-off'), stoppedAt('prerequisites')]);
    assert.equal(result.stdout.filter((line) => line.startsWith('  SKIPPED ')).length, 14);
    assert.deepEqual(hooks.commands, []);
  });

  it('previews past a missing prerequisite, running every other step, and names it last', async () => {
    const kit = await machine();
    const result = await run(kit, [], { interactive: false, problems: [{ kind: 'git-missing' }] });
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout.filter((line) => line.startsWith('  SKIPPED ')), []);
    assert.equal(result.stdout.at(-2), 'FAILED the prerequisites step(s) would fail: fix each FAILED line above before you install');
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
      const hooks = landing(kit);
      const source = join('/', 'srv', 'src', 'teamrig', 'plugins', 'teamrig', 'dist', 'cli', 'main.js');
      const result = await run(kit, [...RELEASE, '--yes'], { hooks, self: source });
      assert.equal(result.code, EXIT.failed);
      assert.match(result.stdout[3] ?? '', /^ {2}FAILED teamrig install: .* holds no integrity list/u);
      assert.deepEqual(result.stdout.slice(4), [...SKIPPED_AFTER_KIT, stoppedAt('kit')]);
      assert.deepEqual([hooks.ran, kit.files.get(kitCurrentPath(KIT_HOME))], [[], undefined]);
    });
  });

  it('refuses a --host that names no AI CLI teamrig ships', async () => {
    const kit = await machine();
    const result = await run(kit, ['--host', 'claude-code', '--yes']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const unknown = await run(kit, ['--host', 'nope', '--yes']);
    assert.equal(unknown.code, EXIT.refused);
    assert.deepEqual(unknown.stdout, ['REFUSED teamrig install: --host nope names no AI CLI teamrig ships an adapter for (it ships: claude-code)']);
  });

  it("takes an AI CLI's adapter id and its short name alike, as the published Codex line named it (T7714)", async () => {
    const shippedHosts = await loadShippedHosts(hostDeps().run);
    const byId = await run(await machine(), ['--host', 'codex-cli'], { shippedHosts, interactive: false });
    const byShortName = await run(await machine(), ['--host', 'codex'], { shippedHosts, interactive: false });
    assert.equal(byId.code, EXIT.ok, byId.stdout.join('\n'));
    assert.ok(stepLines(byId.stdout, 'hosts').some((line) => line.includes('Codex CLI')), byId.stdout.join('\n'));
    assert.deepEqual(byShortName, byId);
  });

  it("asks the person a yes in their own terminal after the preview, and writes on a typed y", async () => {
    const kit = await machine();
    const hooks = landing(kit);
    const result = await run(kit, [], { hooks, stdin: 'y\n' });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(result.stdout.includes(`Install teamrig ${KIT_VERSION} as shown? [y/N]`), result.stdout.join('\n'));
    assert.deepEqual(hooks.commands, EVERY_COMMAND);
  });

  it('writes nothing when the person types no yes', async () => {
    for (const stdin of ['\n', 'no\n', '']) {
      const kit = await machine();
      const hooks = landing(kit);
      const result = await run(kit, [], { hooks, stdin });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.equal(result.stdout.at(-1), 'NOTE nothing written: no yes was typed', JSON.stringify(stdin));
      assert.deepEqual(hooks.ran, [], JSON.stringify(stdin));
    }
  });

  it("never asks in an agent's run, even in a terminal, and refuses its --yes", async () => {
    const kit = await machine();
    const hooks = landing(kit);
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
        const hooks = landing(kit);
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
      const hooks = landing(kit);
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
      const hooks = landing(kit);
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
      const hooks = landing(kit);
      assert.equal((await run(kit, ['--yes'], { hooks })).code, EXIT.ok);
      assert.deepEqual(hooks.commands, [OLD_PANE_UNINSTALL]);
    });

    /** The marketplace list holding `name`, cloned from `repo`. */
    async function listMarketplace(kit: CliHarness, name: string, repo: string): Promise<void> {
      await kit.files.write(MARKETPLACES, JSON.stringify({ [name]: { source: { source: 'github', repo }, installLocation: `/m/${name}` } }));
    }

    it('moves a machine whose marketplace has another name, from the earlier repository, refreshing its clone first', async () => {
      const kit = await machine();
      await listing(kit, { 'teamrig-pane@teamrig-ui': [{ scope: 'user', installPath: '/p/old', version: '0.90.0' }] });
      await listMarketplace(kit, 'teamrig-ui', 'teamrig/teamrig-pane');
      const preview = await run(kit, [], { interactive: false });
      assert.equal(
        taskUiLines(preview.stdout)[1],
        '  PREVIEW nothing run (add --yes to run) Claude Code: docks the task UI teamrig-ui from the teamrig-ui marketplace (teamrig/ui) and uninstalls teamrig-pane, its name before the rename',
      );
      const hooks = landing(kit);
      assert.equal((await run(kit, ['--yes'], { hooks })).code, EXIT.ok);
      assert.deepEqual(hooks.commands, [
        '/bin/claude plugin marketplace update teamrig-ui',
        '/bin/claude plugin install teamrig-ui@teamrig-ui',
        '/bin/claude plugin uninstall teamrig-pane@teamrig-ui',
      ]);
    });

    it('installs from the name a marketplace added fresh registers under', async () => {
      const kit = await machine();
      await listing(kit, {});
      const hooks = landing(kit).answer(PANE_ADD.split(' '), { during: () => listMarketplace(kit, 'teamrig-ui', 'teamrig/ui') });
      assert.equal((await run(kit, ['--yes'], { hooks })).code, EXIT.ok);
      assert.equal(hooks.commands.at(-1), '/bin/claude plugin install teamrig-ui@teamrig-ui');
      assert.ok(!hooks.commands.includes(PANE_INSTALL), hooks.commands.join('\n'));
    });

    it('fails the step, naming the step, when the docking run fails', async () => {
      const kit = await machine();
      await listing(kit, {});
      const hooks = landing(kit).answer(PANE_INSTALL.split(' '), { lines: ['no such plugin'], end: 1 });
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
      const hooks = landing(kit);
      const before = snapshot(kit);
      // A second answer stands ready, so an inputs step asking after the yes would take it and show its question.
      const result = await run(kit, ['--ask'], { hooks, stdin: 'y\nan-answer\n' });
      assert.equal(result.code, EXIT.yes, result.stderr.join('\n'));
      assert.deepEqual(result.stdout.slice(0, READY.length + PREVIEW_HOST.length), [...READY, ...PREVIEW_HOST]);
      assert.equal(result.stdout.at(-1), `Install teamrig ${KIT_VERSION} as shown? [y/N]`, 'the yes is the last line: no input is asked');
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
        const hooks = landing(kit);
        const before = snapshot(kit);
        const result = await run(kit, ['--ask'], { ...given, hooks });
        assert.equal(result.code, EXIT.ok, `${name}: ${result.stderr.join('\n')}`);
        assert.deepEqual(hooks.ran, [], name);
        assert.deepEqual(snapshot(kit), before, `${name} wrote nothing`);
      }
    });

    it('refuses --ask with --yes as a usage error, running nothing', async () => {
      const kit = await machine();
      const hooks = landing(kit);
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

    it('fails on settings that are not JSON, naming the file, in the preview that runs past the status line step on the same file, and writes no record', async () => {
      const kit = await machine();
      await kit.files.write(SETTINGS, '{ nope');
      const result = await run(kit, [], { interactive: false });
      assert.equal(result.code, EXIT.failed);
      assert.match(stepLines(result.stdout, 'auto mode')[1] ?? '', /^ {2}FAILED Claude Code: /u);
      assert.equal(kit.files.get(join(KIT_HOME, 'synced-allow-rules.json')), undefined);
    });

    it("prints the NOTE naming each left-out allow rule in the preview, writing nothing", async () => {
      const kit = await machine();
      await kit.files.write(LEGACY_SETTINGS, DENY_BEFORE_BASH_WITH_STALE);
      await kit.files.write(ALLOW_RECORD, formatConfig({ [LEGACY_SETTINGS]: ['bash(teamrig budget *)'] }));
      const result = await run(kit, [], { interactive: false, shippedHosts: LEGACY_SHIPPED });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const lines = stepLines(result.stdout, 'auto mode');
      assert.equal(lines[1], `  PREVIEW nothing written (add --yes to write) Claude Code: teamrig's allow rules join ${LEGACY_SETTINGS}`);
      assert.ok(lines.includes(`    ${LEGACY_LEFT_OUT}`), lines.join('\n'));
      assert.equal(kit.files.get(LEGACY_SETTINGS), DENY_BEFORE_BASH_WITH_STALE);
    });

    it("prints the NOTE naming each left-out allow rule when it writes with --yes", async () => {
      const kit = await machine();
      await kit.files.write(LEGACY_SETTINGS, DENY_BEFORE_BASH_WITH_STALE);
      await kit.files.write(ALLOW_RECORD, formatConfig({ [LEGACY_SETTINGS]: ['bash(teamrig budget *)'] }));
      const result = await run(kit, ['--yes'], { shippedHosts: LEGACY_SHIPPED });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const lines = stepLines(result.stdout, 'auto mode');
      assert.match(lines[1] ?? '', new RegExp(`^ {2}INSTALLED Claude Code: teamrig's allow rules are in ${LEGACY_SETTINGS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}; the old settings file is at `, 'u'));
      assert.ok(lines.includes(`    ${LEGACY_LEFT_OUT}`), lines.join('\n'));
      assert.deepEqual(JSON.parse(kit.files.get(LEGACY_SETTINGS) ?? '{}'), { permission: { '*': 'deny', bash: { ls: 'allow' } } });
    });

    it("prints the NOTE naming each left-out allow rule on UNCHANGED when nothing is written", async () => {
      const kit = await machine();
      await kit.files.write(LEGACY_SETTINGS, DENY_BEFORE_BASH);
      const result = await run(kit, ['--yes'], { shippedHosts: LEGACY_SHIPPED });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const lines = stepLines(result.stdout, 'auto mode');
      assert.equal(lines[1], `  UNCHANGED Claude Code: teamrig's allow rules are already in ${LEGACY_SETTINGS}`);
      assert.ok(lines.includes(`    ${LEGACY_LEFT_OUT}`), lines.join('\n'));
    });

    it('prints no NOTE for a host whose writer leaves no allow rule out', async () => {
      const kit = await machine();
      await kit.files.write(LEGACY_SETTINGS, formatConfig({ permission: { bash: { ls: 'allow' } } }));
      const result = await run(kit, [], { interactive: false, shippedHosts: LEGACY_SHIPPED });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const lines = stepLines(result.stdout, 'auto mode');
      assert.ok(lines.some((line) => line.startsWith(`    ADD ${LEGACY_SETTINGS} permission allow rules: bash(teamrig list *)`)), lines.join('\n'));
      assert.ok(!lines.some((line) => line.includes('is left out')), lines.join('\n'));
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

  describe('the deny lines step', () => {
    /** The deny rules the settings file holds now. */
    async function denyOf(kit: CliHarness): Promise<readonly string[]> {
      const read = PERMISSIONS.denyRules.read((await kit.files.read(SETTINGS)) ?? '{}');
      if (!read.ok) throw new Error(read.problem);
      return read.value;
    }

    /** Claude Code with its deny rules edited by `edit`, or by none when undefined, and added to `addTo` when given. */
    function deniedBy(edit: HostDenyEdit | undefined, addTo?: string): ShippedHosts {
      return {
        'claude-code': {
          name: 'Claude Code',
          sessionVariables: NO_VARIABLES,
          repoGlobs: [],
          ports: (given) => {
            const ports = SHIPPED_HOST(given);
            const { permissions } = ports;
            if (isUnsupported(permissions)) throw new Error(permissions.notice);
            const { edit: _shipped, ...shipped } = permissions.denyRules;
            const rules = addTo === undefined ? shipped : { ...shipped, addTo: () => addTo };
            return { ...ports, permissions: { ...permissions, denyRules: edit === undefined ? rules : { ...rules, edit } } };
          },
        },
      };
    }

    it('adds each line, names it in the install record, keeps the old file, then leaves them on a rerun', async () => {
      const kit = await machine();
      assert.equal((await run(kit, ['--yes'])).code, EXIT.ok);
      assert.deepEqual(await denyOf(kit), DENY_LINES);
      assert.deepEqual(JSON.parse(kit.files.get(INSTALL_RECORD) ?? ''), { deny: { [SETTINGS]: DENY_LINES } });
      assert.notEqual(kit.files.get(DENY_BACKUP), undefined);
      const again = await run(kit, ['--yes']);
      assert.equal(again.code, EXIT.ok, again.stdout.join('\n'));
      assert.deepEqual(stepLines(again.stdout, 'deny lines'), ['STEP deny lines', '  UNCHANGED Claude Code: the secret deny lines are already in the files it loads']);
    });

    it("keeps the person's own deny and allow rules where they were, and adds only the lines they lack", async () => {
      const kit = await machine();
      const [held, ...rest] = DENY_LINES;
      if (held === undefined) throw new Error('the shipped host words no deny line');
      await kit.files.write(SETTINGS, formatConfig({ permissions: { allow: ['Bash(ls)'], deny: ['Read(./secret.txt)', held] } }));
      const result = await run(kit, ['--yes'], { shippedHosts: deniedBy(PERMISSIONS.denyRules.edit) });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(await denyOf(kit), ['Read(./secret.txt)', held, ...rest]);
      const settings: unknown = JSON.parse((await kit.files.read(SETTINGS)) ?? '');
      assert.ok(isRecord(settings) && isRecord(settings['permissions']));
      assert.ok(Array.isArray(settings['permissions']['allow']) && settings['permissions']['allow'].includes('Bash(ls)'));
      assert.deepEqual(JSON.parse(kit.files.get(INSTALL_RECORD) ?? ''), { deny: { [SETTINGS]: rest } });
    });

    it('writes a new file, keeping no old copy, where the person has none yet', async () => {
      const kit = await machine();
      const own = join(USER_HOME, 'own-deny.json');
      const result = await run(kit, ['--yes'], { shippedHosts: deniedBy(PERMISSIONS.denyRules.edit, own) });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(stepLines(result.stdout, 'deny lines'), ['STEP deny lines', `  INSTALLED Claude Code: ${DENY_WHAT} are in ${own}, a new file`, ...DENY_STEPS]);
      assert.deepEqual(PERMISSIONS.denyRules.read(kit.files.get(own) ?? ''), { ok: true, value: DENY_LINES });
      assert.deepEqual(JSON.parse(kit.files.get(INSTALL_RECORD) ?? ''), { deny: { [own]: DENY_LINES } });
    });

    it('leaves the person how to add them on a host that cannot edit its file, writing nothing', async () => {
      const kit = await machine();
      const result = await run(kit, ['--yes'], { shippedHosts: deniedBy(undefined) });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(stepLines(result.stdout, 'deny lines'), ['STEP deny lines', `  PENDING Claude Code: ${PERMISSIONS.denyRules.howToAdd(SETTINGS, DENY_LINES)}`]);
      assert.deepEqual(await denyOf(kit), []);
      assert.equal(kit.files.get(INSTALL_RECORD), undefined);
    });

    it('fails on a file the host cannot edit, naming it, and writes neither it nor the record', async () => {
      const kit = await machine();
      const refusing: HostDenyEdit = { add: () => ({ ok: false, problem: 'it is not a rules file' }), remove: (text) => ({ ok: true, value: text }) };
      const result = await run(kit, ['--yes'], { shippedHosts: deniedBy(refusing) });
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual(stepLines(result.stdout, 'deny lines'), ['STEP deny lines', `  FAILED Claude Code: ${SETTINGS}: it is not a rules file; nothing written`]);
      assert.equal(kit.files.get(INSTALL_RECORD), undefined);
    });

    it('fails on an install record it cannot read, writing nothing', async () => {
      const kit = await machine();
      await kit.files.write(INSTALL_RECORD, '[]');
      const result = await run(kit, ['--yes']);
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual(stepLines(result.stdout, 'deny lines'), ['STEP deny lines', `  FAILED Claude Code: ${INSTALL_RECORD} is not a JSON object; nothing written`]);
      assert.deepEqual(await denyOf(kit), []);
    });

    it('says n/a for an AI CLI that keeps no permission rule, and skips when none is on the machine', async () => {
      const kit = await machine();
      const bare = await run(kit, ['--yes'], { shippedHosts: STANDALONE });
      assert.deepEqual(stepLines(bare.stdout, 'deny lines'), ['STEP deny lines', '  n/a Some CLI: no permission rule is kept']);
      await kit.files.remove('/bin/claude');
      const none = await run(kit, ['--yes']);
      assert.deepEqual(stepLines(none.stdout, 'deny lines'), ['STEP deny lines', '  SKIPPED deny lines: no AI CLI was found on this machine']);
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
      const restore = { ...quietRestore(), userPath: new FakeUserPath([cliLauncherFolder(KIT_HOME)]), logon: entry };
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
      const result = await run(kit, ['--yes'], { restore: { ...quietRestore(), userPath: new FakeUserPath([cliLauncherFolder(KIT_HOME)]), logon: entry } });
      assert.equal(result.code, EXIT.failed);
      assert.match(stepLines(result.stdout, 'restore')[1] ?? '', /^ {2}FAILED SET .*access is denied/u);
    });
  });

  describe('the inputs step', () => {
    const OFF_RECORD = `${JSON.stringify({ [VERSION_FIELD]: KIT_AUTO_UPDATE_FORMAT, on: false })}\n`;
    const REPOS_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web', 'globex/api'] } };
    const ACME = tokenName('acme');
    const GLOBEX = tokenName('globex');

    /** A machine in team app whose kit auto-update the person chose off before, so only the team's inputs are asked. */
    async function teamMachine(config: JsonRecord = TEAM): Promise<CliHarness> {
      const kit = await machine(true, true);
      await kit.files.write(join(KIT_HOME, 'teams', 'app', 'config.json'), formatConfig(config));
      await kit.files.write(kitAutoUpdatePath(KIT_HOME), OFF_RECORD);
      return kit;
    }

    /** The polkit adapter Linux enrols with, the fake over `world`; any other id proves nothing. */
    function polkit(world: OwnerProofWorld): OwnerProofAdapters {
      const adapter = fakeOwnerProof(world, 'polkit');
      return (id) => (id === 'polkit' ? adapter : NO_OWNER_PROOF);
    }

    /** A person at a terminal typing `key` into the store's save command, which saves it under the name it was given. */
    function typing(store: FakeCredentials, key: string): FakeTerminal {
      return new FakeTerminal(true).answers((request) => {
        const [name] = request.args;
        if (name !== undefined) {
          store.saves(name, key);
        }
        return { kind: 'exited', code: 0 };
      });
    }

    /** The inputs step of the run that wrote, after any preview of it. */
    function writtenInputs(stdout: readonly string[]): readonly string[] {
      return stepLines(stdout.slice(stdout.lastIndexOf('STEP inputs')), 'inputs');
    }

    async function inputLines(kit: CliHarness, argv: readonly string[], given: InstallRun = {}): Promise<{ readonly code: number; readonly lines: readonly string[] }> {
      const result = await run(kit, argv, given);
      return { code: result.code, lines: writtenInputs(result.stdout) };
    }

    describe('kit auto-update', () => {
      it('with --yes leaves it on the stable channel by default, writing nothing, so a later default still reaches it (T7650)', async () => {
        const kit = await machine();
        const { lines } = await inputLines(kit, ['--yes']);
        assert.deepEqual(lines, DEFAULT_INPUTS);
        assert.deepEqual(await readKitAutoUpdate(kit.files, KIT_HOME), { kind: 'on', channel: 'stable' });
        assert.equal(await kitAutoUpdateChosen(kit.files, KIT_HOME), false);
      });

      it('with --yes keeps an on the person chose', async () => {
        const kit = await machine();
        await run(kit, [], { stdin: 'y\n\npreview\n' });
        const again = await inputLines(kit, ['--yes']);
        assert.deepEqual(again.lines, ['STEP inputs', '  UNCHANGED kit auto-update is on, the preview channel, as chosen before', NO_TEAM_INPUTS]);
      });

      it("keeps a person's own off and never asks it again", async () => {
        const kit = await machine();
        await kit.files.write(kitAutoUpdatePath(KIT_HOME), OFF_RECORD);
        const asked = await run(kit, [], { stdin: 'y\non\n' });
        assert.equal(asked.code, EXIT.ok, asked.stdout.join('\n'));
        assert.deepEqual(writtenInputs(asked.stdout), ['STEP inputs', '  UNCHANGED kit auto-update is off, as chosen before', NO_TEAM_INPUTS]);
        assert.equal(kit.files.get(kitAutoUpdatePath(KIT_HOME)), OFF_RECORD);
      });

      it('asks the person after the yes: an empty line takes on, then the channel they name', async () => {
        const kit = await machine();
        const { code, lines } = await inputLines(kit, [], { stdin: 'y\n\npreview\n' });
        assert.equal(code, EXIT.ok, lines.join('\n'));
        assert.deepEqual(lines, [
          'STEP inputs',
          'Kit auto-update: install each new verified release at session start? (on/off) [on]',
          'Which channel? (stable/preview) [stable]',
          '  WROTE auto-update on, the preview channel (was on, the stable channel by default)',
          NO_TEAM_INPUTS,
        ]);
        assert.deepEqual(await readKitAutoUpdate(kit.files, KIT_HOME), { kind: 'on', channel: 'preview' });
      });

      it('writes an off the person types, so it is never asked again', async () => {
        const kit = await machine();
        const { lines } = await inputLines(kit, [], { stdin: 'y\noff\n' });
        assert.equal(lines.at(-2), '  WROTE auto-update off (was on, the stable channel by default)');
        assert.equal(await kitAutoUpdateChosen(kit.files, KIT_HOME), true);
      });

      it("has the AI CLI update teamrig's marketplace by itself only after the answer, which an off typed there keeps from it", async () => {
        for (const [answer, on] of [['on\nstable', true], ['off', undefined]] as const) {
          const kit = await machine();
          const hooks = new FakeHooks().answer(INSTALL.split(' '), {
            during: async () => {
              await listTeamrig(kit);
              await kit.files.write(join(USER_HOME, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ teamrig: { source: { source: 'github', repo: 'teamrig/teamrig' }, installLocation: '/clones/teamrig' } }));
            },
          });
          const result = await run(kit, [], { stdin: `y\n${answer}\n`, hooks });
          const settings: unknown = JSON.parse(kit.files.get(SETTINGS) ?? '{}');
          const extra = isRecord(settings) ? settings['extraKnownMarketplaces'] : undefined;
          const entry = isRecord(extra) ? extra['teamrig'] : undefined;
          assert.equal(isRecord(entry) ? entry['autoUpdate'] : undefined, on, result.stdout.join('\n'));
        }
      });

      it('leaves it unchosen, on by default with the command that turns it off, when the input ends unanswered', async () => {
        for (const stdin of ['y\n', 'y\non']) {
          const kit = await machine();
          const { code, lines } = await inputLines(kit, [], { stdin });
          assert.equal(code, EXIT.ok);
          assert.equal(lines.at(-2), `  UNCHANGED unanswered: ${HELD_AUTO_UPDATE}`, JSON.stringify(stdin));
          assert.equal(await kitAutoUpdateChosen(kit.files, KIT_HOME), false, JSON.stringify(stdin));
        }
      });

      it("writes nothing in a preview, nor in an agent's run", async () => {
        const kit = await machine();
        await run(kit, [], { interactive: false });
        await run(kit, [], { agent: true, stdin: 'y\n' });
        assert.equal(await kitAutoUpdateChosen(kit.files, KIT_HOME), false);
      });
    });

    describe("the team's repository keys", () => {
      it('names a key for each owner of github.repos in a preview, and leaves each PENDING with --yes', async () => {
        const kit = await teamMachine(REPOS_TEAM);
        const preview = await inputLines(kit, [], { interactive: false, credentials: new FakeCredentials() });
        assert.deepEqual(preview.lines.slice(2, 4), [
          `  ASK a key for acme, saved as ${ACME} by the test store's own prompt`,
          `  ASK a key for globex, saved as ${GLOBEX} by the test store's own prompt`,
        ]);
        const written = await inputLines(kit, ['--yes'], { credentials: new FakeCredentials() });
        assert.deepEqual(written.lines.slice(2, 4), ['  PENDING key for acme: teamrig key add acme', '  PENDING key for globex: teamrig key add globex']);
      });

      it("saves the key a person says yes to by the store's own prompt, and leaves the other PENDING", async () => {
        const kit = await teamMachine(REPOS_TEAM);
        const store = new FakeCredentials();
        const terminal = typing(store, 'typed-key');
        const http = new FakeHttp().answers('GET', GITHUB_KEY_CHECK_URL, 200, JSON.stringify({ login: 'octo' }), {});
        const result = await run(kit, [], { stdin: 'y\ny\nn\n', credentials: store, keys: { keeper: store, terminal }, http });
        assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
        assert.deepEqual(terminal.ran, [FakeCredentials.saving(ACME)]);
        const lines = writtenInputs(result.stdout);
        assert.ok(lines.includes('Save a key for acme now? [y/N]'), lines.join('\n'));
        assert.ok(lines.some((line) => /^ {2}.*saving a key for acme/u.test(line)), lines.join('\n'));
        assert.ok(lines.includes('  PENDING key for globex: teamrig key add globex'), lines.join('\n'));
        assert.doesNotMatch(result.stdout.join('\n'), /typed-key/u);
        const again = await inputLines(kit, ['--yes'], { credentials: store });
        assert.equal(again.lines[2], `  UNCHANGED key for acme is saved as ${ACME}`);
      });

      it('fails the run where the store refuses the save a person said yes to, saving nothing', async () => {
        const kit = await teamMachine(REPOS_TEAM);
        const store = new FakeCredentials();
        store.writerRefused('refused');
        const terminal = typing(store, 'typed-key');
        const result = await run(kit, [], { stdin: 'y\ny\nn\n', credentials: store, keys: { keeper: store, terminal } });
        assert.equal(result.code, EXIT.failed, result.stdout.join('\n'));
        assert.deepEqual(terminal.ran, []);
        assert.equal((await store.read(ACME)).kind, 'missing');
        assert.ok(writtenInputs(result.stdout).includes('  PENDING key for globex: teamrig key add globex'));
      });

      it('asks no key where no person can type at the store\'s prompt', async () => {
        const kit = await teamMachine(REPOS_TEAM);
        const { lines } = await inputLines(kit, [], { stdin: 'y\n', credentials: new FakeCredentials() });
        assert.equal(lines[2], '  PENDING key for acme: teamrig key add acme');
      });

      it('says so where the team names no repository, and notes a github.repos it cannot read', async () => {
        const none = await inputLines(await teamMachine(), ['--yes']);
        assert.equal(none.lines[2], '  UNCHANGED repository keys: the team names no repository');
        const broken = await machine(true, true);
        await broken.files.write(join(KIT_HOME, 'teams', 'app', 'config.json'), '{');
        const unread = await inputLines(broken, ['--yes']);
        assert.match(unread.lines[2] ?? '', /^ {2}NOTE repository keys: .*so the team's repositories are not known; teamrig key add <owner> saves one$/u);
      });
    });

    describe('the owner key', () => {
      it('names the enrol in a preview and leaves it PENDING with --yes, asking no gesture', async () => {
        const world = ownerProofWorld();
        const kit = await teamMachine();
        const preview = await inputLines(kit, [], { interactive: false, ownerProof: polkit(world) });
        assert.deepEqual(preview.lines.slice(-2), [
          '  ASK the owner key, made by polkit after the owner\'s gesture and pinned in the team config',
          `  NOTE ${ownerKeyPurpose('polkit')}`,
        ]);
        const written = await inputLines(kit, ['--yes'], { ownerProof: polkit(world) });
        assert.equal(written.lines.at(-1), '  PENDING owner key: teamrig owner enrol --adapter polkit --yes');
        assert.deepEqual(world.prompts, []);
      });

      it('enrols on a yes with one gesture, and a rerun finds the key on record', async () => {
        const world = ownerProofWorld();
        const kit = await teamMachine();
        const { code, lines } = await inputLines(kit, [], { stdin: 'y\ny\n', ownerProof: polkit(world) });
        assert.equal(code, EXIT.ok, lines.join('\n'));
        const asked = lines.indexOf('Enrol the owner key with polkit now? [y/N]');
        assert.equal(lines[asked - 1], `  NOTE ${ownerKeyPurpose('polkit')}`, lines.join('\n'));
        assert.match(lines.at(-1) ?? '', /^ {2}ENROLLED teamrig-owner \(ed25519\) with polkit/u);
        assert.deepEqual(world.prompts, ['enrol teamrig-owner']);
        const again = await inputLines(kit, ['--yes'], { ownerProof: polkit(world) });
        assert.equal(again.lines.at(-1), '  UNCHANGED owner key: the team has one on record');
      });

      it('leaves it PENDING on no yes and on a declined gesture, and the install goes on', async () => {
        const world = ownerProofWorld({ gesture: 'decline' });
        const kit = await teamMachine();
        const no = await inputLines(kit, [], { stdin: 'y\n\n', ownerProof: polkit(world) });
        assert.equal(no.lines.at(-1), '  PENDING owner key: teamrig owner enrol --adapter polkit --yes');
        const declined = await inputLines(kit, [], { stdin: 'y\ny\n', ownerProof: polkit(world) });
        assert.equal(declined.code, EXIT.ok, declined.lines.join('\n'));
        assert.match(declined.lines.at(-1) ?? '', /^ {2}PENDING owner key: the owner declined polkit's prompt, .*run teamrig owner enrol --adapter polkit --yes in your own terminal; or skip it: /u);
      });

      it('leaves it PENDING with the reason and the fix when the gesture fails, and the install goes on', async () => {
        const failing: OwnerProofAdapters = () => ({
          ...fakeOwnerProof(ownerProofWorld(), 'polkit'),
          enrol: () => Promise.resolve({ kind: 'unavailable', why: 'the key store is locked', fix: 'unlock it' }),
        });
        const { code, lines } = await inputLines(await teamMachine(), [], { stdin: 'y\ny\n', ownerProof: failing });
        assert.equal(code, EXIT.ok, lines.join('\n'));
        assert.match(lines.at(-1) ?? '', /^ {2}PENDING owner key: polkit made no key: the key store is locked; nothing was written; fix: unlock it, then run teamrig owner enrol --adapter polkit --yes/u);
      });

      it('fails the step when the key was made but the config changed so that it cannot be pinned', async () => {
        const kit = await teamMachine();
        const adapter = fakeOwnerProof(ownerProofWorld(), 'polkit');
        const racing: OwnerProofAdapters = () => ({
          ...adapter,
          enrol: async (keyId) => {
            await kit.files.write(teamPaths(KIT_HOME, 'app', undefined).ownerProofEnrolment, '{"v":1}\n');
            return adapter.enrol(keyId);
          },
        });
        const { code, lines } = await inputLines(kit, [], { stdin: 'y\ny\n', ownerProof: racing });
        assert.equal(code, EXIT.failed);
        assert.match(lines.at(-1) ?? '', /^ {2}FAILED an owner key was enrolled for this team before/u);
      });

      it('is PENDING with why where the system cannot make a key, n/a where it has no adapter, and noted where the config cannot take one', async () => {
        const unready = await inputLines(await teamMachine(), ['--yes'], { ownerProof: polkit(ownerProofWorld({ ready: false })) });
        assert.equal(unready.lines.at(-1), '  PENDING owner key: polkit cannot make a key on this system: the fake system is not ready; no fix is known; to try again later, run teamrig owner enrol --adapter polkit --yes in your own terminal; or skip it: teamrig works without an owner key');
        const other = await inputLines(await teamMachine(), ['--yes'], { platform: 'aix' });
        assert.equal(other.lines.at(-1), '  n/a owner key: no owner proof adapter is known on aix');
        const old = await inputLines(await teamMachine({ ...TEAM, configVersion: 1 }), ['--yes'], { ownerProof: polkit(ownerProofWorld()) });
        assert.match(old.lines.at(-1) ?? '', /^ {2}NOTE owner key: /u);
      });
    });

    it('maps each system to its own owner proof adapter', () => {
      assert.deepEqual(
        (['win32', 'darwin', 'linux', 'aix'] as const).map(ownerProofAdapterOf),
        ['windows-hello', 'touch-id', 'polkit', undefined],
      );
    });
  });
});

describe('teamrig install: the hand-off (T7022)', () => {
  /** The quiet host runs the CLI from /opt/teamrig/dist/cli/main.js, so a teamrig on PATH there is this install's. */
  const SHIM = '/opt/teamrig/bin/teamrig';
  /** A preview's closing line, after the hand-off as the last step. */
  const PREVIEW_NOTE = 'NOTE nothing written: run teamrig install --yes in your own terminal to install';

  it('lists only the new terminal where no AI CLI is on the machine', async () => {
    const kit = await machine(true, false, false);
    const result = await run(kit, [], { interactive: false });
    assert.deepEqual(stepLines(result.stdout, 'hand-off'), [
      'STEP hand-off',
      "  PREVIEW the install's own checks run once it has written, each problem named with its fix",
      '  BY HAND, in this order:',
      '    1. open a new terminal: one opened before this install keeps the PATH it had, without teamrig',
      PREVIEW_NOTE,
    ]);
  });

  it("lists the team config's one-time step last, with what its person types", async () => {
    const kit = await machine(true, true);
    await kit.files.write(join(KIT_HOME, 'teams', 'app', 'config.json'), formatConfig({ ...TEAM, configVersion: 1 }));
    const result = await run(kit, [], { interactive: false });
    assert.deepEqual(stepLines(result.stdout, 'hand-off'), [
      ...PREVIEW_HAND_OFF,
      '    5. teamrig needs to update your team settings: type /teamrig steps run config-format --yes',
      PREVIEW_NOTE,
    ]);
  });

  it('says every install check passes where doctor finds nothing', async () => {
    const kit = await machine();
    await kit.files.write(SHIM, '');
    const result = await run(kit, ['--yes'], { path: '/bin:/opt/teamrig/bin' });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(stepLines(result.stdout, 'hand-off'), ['STEP hand-off', '  OK every install check passes (teamrig doctor shows each)', ...BY_HAND]);
  });
});

describe('teamrig install: a failed step (T7631)', () => {
  const NAMES = ['prerequisites', 'kit', 'hosts', 'task UI', 'status line', 'auto mode', 'deny lines', 'git hooks', 'sandbox lines', 'tab title', 'restore', 'inputs', 'self-check', 'hand-off'];

  /** A part per name in NAMES, the one named `failing` failing; each run's name lands in `ran`. */
  function parts(failing: string, ran: string[]): readonly InstallPart[] {
    return NAMES.map((name) => ({
      name,
      run: async () => {
        ran.push(name);
        return name === failing ? EXIT.failed : EXIT.ok;
      },
      ...(NAMES.indexOf(name) > NAMES.indexOf('kit') ? { skipped: { what: `the ${name}`, why: 'it runs on the kit' } } : {}),
    }));
  }

  for (const failing of NAMES) {
    it(`stops a writing run at the ${failing} step, names each later step SKIPPED and ends on the verdict`, async () => {
      const ran: string[] = [];
      const lines: string[] = [];
      const failed = await runInOrder((line) => lines.push(line), parts(failing, ran), true);
      const after = NAMES.slice(NAMES.indexOf(failing) + 1);
      assert.deepEqual([failed, ran], [[failing], NAMES.slice(0, NAMES.indexOf(failing) + 1)]);
      assert.deepEqual(lines, after.flatMap((name) => [`STEP ${name}`, `  SKIPPED the ${name}: the install stopped at the ${failing} step, which failed`]));
      assert.deepEqual(verdictLines(failed, true), [
        `FAILED the install stopped at the ${failing} step, so teamrig is not set up: an AI CLI started now may run without teamrig. Fix the FAILED line under STEP ${failing}, then run the install again`,
      ]);
    });
  }

  it('previews on past a failed step that the kit does not need, naming each failed step last', async () => {
    const ran: string[] = [];
    const failed = await runInOrder(() => undefined, parts('status line', ran), false);
    assert.deepEqual([failed, ran], [['status line'], NAMES]);
    assert.deepEqual(verdictLines(failed, false), ['FAILED the status line step(s) would fail: fix each FAILED line above before you install']);
  });

  it('ends a passing write on PASS, and a passing preview on no verdict', () => {
    assert.deepEqual(verdictLines([], true), [`PASS teamrig ${KIT_VERSION} is installed: take the BY HAND steps above, then start a new session of your AI CLI`]);
    assert.deepEqual(verdictLines([], false), []);
  });
});
