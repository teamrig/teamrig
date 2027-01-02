import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve, win32 } from 'node:path';
import { projectLoosening } from '../adapters/hosts/codex-cli/project-config.ts';
import { sessionLauncher as openCodeLauncher } from '../adapters/hosts/opencode/session-launcher.ts';
import { loadShippedHosts } from '../composition/host-ports.ts';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { RunOutcome, RunRequest } from '../open/processes.ts';
import { decodePrompt, defaultPrompt, encodePrompt, refreshPrompt, reopenPrompt } from '../open/prompt.ts';
import { PromptMarks, promptMarksDir } from '../restore/prompt-marks.ts';
import { shellCommand } from '../open/quote.ts';
import { SESSION_LAUNCHER_SCRIPT, sessionLauncherPath } from '../open/session-launcher.ts';
import type { ConfigEffort, SessionStart } from '../ports/host/index.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { hostCalled, hostNaming, hostReadingLines, hostRestricting, hostRunning, hostStarting, NO_MARK_HOST, NO_SESSION_HOST, SHIPPED_HOST, SHIPPED_HOST_NAME, shippedHost, TEST_PROGRAM } from '../testing/host.ts';
import { FakePathProbe, FakeProcesses } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import type { RestartRequest } from '../refresh/state.ts';
import { RefreshStore } from '../refresh/store.ts';
import { type Meeting, MeetingStore } from '../meeting/state.ts';
import { CLOSE_MARK_FRESH_MS, CloseMarks } from '../sessions/close-mark.ts';
import { SessionLog, type CloseRecord } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { APP, CLAUDE_SESSION, CliHarness, CONFIG_PATH, HIDING_HOSTS, KIT, SKILLS_DIR, TEAM, TEAM_HOME, teamStampFooter, USER_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { SUB_TEAMS, teamConfigOf, teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import { TimeZone } from '../core/zone.ts';
import { movedRefusal } from './moved-guard.ts';
import { FakeStepHandoff } from '../testing/fake-step-handoff.ts';
import { FakeTerminalModes } from '../testing/fake-terminal-modes.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { seedKitHome } from '../testing/kit-home.ts';
import { CLOSE_LOG_WAIT_MS, endedFlag } from './commands/open.ts';
import { EXIT } from './runtime.ts';
import { WakePrompts, type WakePrompt } from '../wake/prompts.ts';

const NODE = '/usr/bin/node';
const SCRIPT = '/opt/teamrig/dist/cli/main.js';
/** The session launcher a tab runs launch through, in the kit home's bin folder (T5757), resolved from the command's folder. */
const TAB_SCRIPT = sessionLauncherPath(resolve(APP, KIT));
const FOLDERS = new FakePathProbe({ folders: [APP] });
const MB = 2 ** 20;
/** Every team's tabs still loading, beside the host lock the harness's teams share. */
const TAB_HOLDS = join(KIT, 'host.lock.tabs');
/** The specs of a tab's memory and its waits run with the CPU's ceiling off, whose first read takes two seconds of the clock. */
const CEILING_OFF = { host: { cpuMaxPct: 100 } };
const ADMIT_FILE = join(KIT, 'host.lock.admit');

/** What `open alpha` hands the new tab to run, with the default prompt. */
function launchArgv(project: string = APP, prompt: string = defaultPrompt('app', 'alpha')): string[] {
  return [NODE, TAB_SCRIPT, 'launch', 'alpha', '--team', 'app', '--project', project, '--home', resolve(APP, KIT), '--encoded-prompt', encodePrompt(prompt)];
}

function openAlpha(processes: FakeProcesses, options: RunOptions = {}, extra: readonly string[] = []) {
  return new CliHarness(TEAM).run(['open', 'alpha', ...extra], { probe: FOLDERS, processes, ...options });
}

/** Records that session `id` started in Claude Code `pid` at `at`, by default an hour before the harness clock. */
/** A harness whose disk holds `folders`, as real-path checks need. */
async function onDisk(config: JsonRecord, ...folders: readonly string[]): Promise<CliHarness> {
  const kit = new CliHarness(config);
  for (const folder of folders) {
    await kit.files.makeFolder(folder);
  }
  return kit;
}

function recordStart(kit: CliHarness, pid: number, id: string = 'alpha', at: string = '2030-01-08T09:00:00.000Z'): Promise<void> {
  return new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write(id, { claudePid: pid, hostSession: 'c0', at });
}

/** A host where Claude Code runs as `pid` since `started`, by default a minute before alpha's recorded start. */
function claudeRuns(pid: number, started: string = '2030-01-08T08:59:00Z'): Pick<RunOptions, 'sessionProcesses' | 'memory'> {
  return {
    sessionProcesses: new FakeSessionProcesses().add({ pid, parentPid: 1, name: 'claude.exe', commandLine: 'claude' }),
    memory: new FakeHostMemory().lists([{ pid, parent: 1, bytes: 400 * MB, startedMs: Date.parse(started) }]),
  };
}

/** The refusal of a second Claude Code of alpha while it runs in Claude Code `pid`. */
function liveLine(pid: number): string {
  return `REFUSED app-alpha (session alpha) already runs in Claude Code process ${pid}, and a second one would work beside it on the same tasks: use its tab, or end that one first (teamrig sessions lists what runs)`;
}

describe('teamrig open', () => {
  it('opens a Windows Terminal tab in the project that runs launch by absolute paths', async () => {
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await openAlpha(processes, { platform: 'win32' });
    assert.deepEqual(result, { code: EXIT.ok, stdout: [`OPENED app-alpha (session alpha) in a new Windows Terminal tab in ${APP}, on the default model and effort`], stderr: [] });
    assert.deepEqual(processes.started, [
      { command: 'wt.exe', args: ['-w', '0', 'new-tab', '--title', '[app] alpha', '-d', APP, '--', ...launchArgv()], cwd: APP, mode: 'exit' },
    ]);
  });

  it('writes the session launcher into the kit home for the tab, and leaves one with the same text unwritten (T5757)', async () => {
    const kit = new CliHarness(TEAM);
    const first = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes: new FakeProcesses().onStart('gnome-terminal', { kind: 'started', end: 'exited' }) });
    assert.equal(first.code, EXIT.ok, first.stdout.join('\n'));
    assert.equal(await kit.files.read(TAB_SCRIPT), SESSION_LAUNCHER_SCRIPT);
    const files = new FaultyFiles(kit.files).fail('write', TAB_SCRIPT, systemError('EACCES'));
    const processes = new FakeProcesses().onStart('gnome-terminal', { kind: 'started', end: 'exited' });
    const again = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, files });
    assert.deepEqual(again.stderr, []);
    assert.deepEqual(processes.started[0]?.args.slice(3), launchArgv());
  });

  it('runs launch through the CLI itself, with a warning, when the session launcher cannot be written (T5757)', async () => {
    const kit = new CliHarness(TEAM);
    const files = new FaultyFiles(kit.files).fail('write', TAB_SCRIPT, systemError('EACCES'));
    const processes = new FakeProcesses().onStart('gnome-terminal', { kind: 'started', end: 'exited' });
    const result = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, files });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stderr, [`WARN the session launcher ${TAB_SCRIPT} could not be written (EACCES: simulated): the tab runs teamrig itself`]);
    assert.deepEqual(processes.started[0]?.args.slice(3), [NODE, SCRIPT, ...launchArgv().slice(2)]);
  });

  it('passes the host the run named with --host on to the launch line, so the session starts in that host (T5006)', async () => {
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const kit = new CliHarness({ ...TEAM, hosts: ['claude-code', 'antigravity-cli'] });
    const result = await kit.run(['open', 'alpha', '--host', 'antigravity-cli'], { probe: FOLDERS, processes, platform: 'win32', shippedHosts: { 'antigravity-cli': shippedHost(SHIPPED_HOST) } });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    const [home, prompt] = [launchArgv().slice(0, 10), launchArgv().slice(10)];
    assert.deepEqual(processes.started[0]?.args.slice(8), [...home, '--host', 'antigravity-cli', ...prompt]);
  });

  describe("the session's own host (T5061)", () => {
    const BOTH = { 'claude-code': shippedHost(SHIPPED_HOST), 'antigravity-cli': shippedHost(SHIPPED_HOST) };
    const HOME_ARGS = launchArgv().slice(0, 10);

    /** `open alpha` after alpha last started in `host` (no host: a record the default host wrote), its launch line. */
    async function openAfterStartIn(host: string | undefined, hosts: readonly string[], extra: readonly string[] = []): Promise<readonly string[]> {
      const kit = new CliHarness({ ...TEAM, hosts: [...hosts] });
      const record = { claudePid: 4242, hostSession: 'c0', at: '2030-01-08T09:00:00.000Z' };
      await new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write('alpha', host === undefined ? record : { ...record, host });
      const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      const result = await kit.run(['open', 'alpha', ...extra], { probe: FOLDERS, processes, platform: 'win32', shippedHosts: BOTH });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      return processes.started[0]?.args.slice(8, 20) ?? [];
    }

    it('starts a session in the host its record names when the run names none, as the UI, meet and owner wake run', async () => {
      const line = await openAfterStartIn('antigravity-cli', ['claude-code', 'antigravity-cli']);
      assert.deepEqual(line.slice(0, 12), [...HOME_ARGS, '--host', 'antigravity-cli']);
    });

    it("starts a session whose record names no host in the default host, not the first of the team's hosts", async () => {
      const line = await openAfterStartIn(undefined, ['antigravity-cli', 'claude-code']);
      assert.deepEqual(line.slice(0, 12), [...HOME_ARGS, '--host', 'claude-code']);
    });

    it('keeps the host a run names with --host over the one the record names', async () => {
      const line = await openAfterStartIn('antigravity-cli', ['claude-code', 'antigravity-cli'], ['--host', 'claude-code']);
      assert.deepEqual(line.slice(0, 12), [...HOME_ARGS, '--host', 'claude-code']);
    });
  });

  describe('a host where teamrig would not run its hooks (T7713)', () => {
    const CODEX_HOME = resolve('/', 'srv', 'codex');
    /** As the win32 platform these runs open on writes it, on every OS the spec runs on. */
    const CODEX_HOOKS = win32.join(CODEX_HOME, 'hooks.json');
    /** A drive-absolute kit home on every OS, as the launcher path a Codex hook line names must be. */
    const KIT_HOME = resolve('/', 'kit-home');
    const ENV = { CODEX_HOME, TEAMRIG_HOME: KIT_HOME, TEAMRIG_TEAM: 'app' };

    /** `open alpha` after alpha last started in Codex CLI, on a team listing `hosts`, with the plugin's hooks installed or not. */
    async function openCodexSession(hosts: readonly string[], setUp: (kit: CliHarness, shippedHosts: NonNullable<RunOptions['shippedHosts']>) => Promise<void> = async () => {}) {
      const kit = new CliHarness(TEAM, null);
      const teamHome = join(KIT_HOME, 'teams', 'app');
      await kit.files.write(join(teamHome, 'config.json'), formatConfig({ ...TEAM, hosts: [...hosts] }));
      await kit.files.write('/opt/teamrig/hooks/hooks.json', readFileSync(new URL('../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8'));
      await seedKitHome(kit.files, KIT_HOME, '0.510.0');
      const record = { claudePid: 4242, hostSession: 'c0', at: '2030-01-08T09:00:00.000Z', host: 'codex-cli' };
      await new SessionRecordStore(kit.files, { sessions: join(teamHome, 'state', 'sessions') }).write('alpha', record);
      const shippedHosts = await loadShippedHosts(hostDeps().run);
      await setUp(kit, shippedHosts);
      const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      const result = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', shippedHosts, env: ENV });
      return { result, processes };
    }

    it("refuses a session whose host the team's hosts does not list, as every hook line there is refused, and starts nothing", async () => {
      const { result, processes } = await openCodexSession(['claude-code']);
      assert.equal(result.code, EXIT.refused);
      assert.match(result.stdout.join('\n'), /^REFUSED app-alpha \(session alpha\) would start in Codex CLI, which the team's hosts \(claude-code\) does not list, .*add "codex-cli" to hosts in the team config/u);
      assert.deepEqual(processes.started, []);
    });

    it("refuses a session on a listed host whose hooks file lacks teamrig's hooks, naming the file and the owner's heal", async () => {
      const { result, processes } = await openCodexSession(['claude-code', 'codex-cli']);
      assert.equal(result.code, EXIT.refused);
      const line = result.stdout.join('\n');
      assert.match(line, /^REFUSED app-alpha \(session alpha\) would start in Codex CLI without teamrig's hooks, so no guard would run: /u);
      assert.ok(line.includes(`${CODEX_HOOKS} is missing`), line);
      assert.match(line, /Heal it with teamrig setup hooks --host codex-cli --yes/u);
      assert.deepEqual(processes.started, []);
    });

    it('opens it once setup hooks wrote the hooks file', async () => {
      const { result, processes } = await openCodexSession(['claude-code', 'codex-cli'], async (kit, shippedHosts) => {
        const setup = await kit.run(['setup', 'hooks', '--host', 'codex', '--yes'], { platform: 'win32', shippedHosts, env: ENV });
        assert.equal(setup.code, EXIT.ok, setup.stdout.join('\n'));
      });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.equal(processes.started.length, 1);
    });
  });

  it("opens the tab in the team's own Windows Terminal window when open.teamWindow is on (T1427)", async () => {
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await new CliHarness({ ...TEAM, open: { teamWindow: true } }).run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(processes.started[0]?.args.slice(0, 3), ['-w', 'teamrig-app', 'new-tab']);
  });

  it('opens the tab in the profile open.tabProfile names for the terminal that opens it, and in its default with no row for it (T7481)', async () => {
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const named = await new CliHarness({ ...TEAM, open: { tabProfile: { 'windows-terminal': 'Windows PowerShell' } } }).run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.equal(named.code, EXIT.ok, named.stdout.join('\n'));
    assert.deepEqual(processes.started[0]?.args.slice(0, 5), ['-w', '0', 'new-tab', '--profile', 'Windows PowerShell']);
    const others = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const unnamed = await new CliHarness({ ...TEAM, open: { tabProfile: { konsole: 'Shell' } } }).run(['open', 'alpha'], { probe: FOLDERS, processes: others, platform: 'win32' });
    assert.equal(unnamed.code, EXIT.ok, unnamed.stdout.join('\n'));
    assert.deepEqual(others.started[0]?.args.slice(0, 4), ['-w', '0', 'new-tab', '--title']);
  });

  it('runs the tab under the shell open.tabShell names for the terminal that opens it, so the shell stays once the AI CLI ends (T7481)', async () => {
    const commandOf = (args: readonly string[] | undefined): readonly string[] => (args === undefined ? [] : args.slice(args.indexOf('--') + 1));
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const kept = await new CliHarness({ ...TEAM, open: { tabShell: { 'windows-terminal': 'powershell' } } }).run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.equal(kept.code, EXIT.ok, kept.stdout.join('\n'));
    const command = commandOf(processes.started[0]?.args);
    assert.deepEqual(command.slice(0, 3), ['powershell', '-NoExit', '-Command']);
    assert.match(command[3] ?? '', /^& '/);
    const others = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const alone = await new CliHarness({ ...TEAM, open: { tabShell: { konsole: 'bash' } } }).run(['open', 'alpha'], { probe: FOLDERS, processes: others, platform: 'win32' });
    assert.equal(alone.code, EXIT.ok, alone.stdout.join('\n'));
    assert.notEqual(commandOf(others.started[0]?.args)[0], 'powershell', 'no row for the terminal: the AI CLI runs alone');
  });

  describe('focus (T2510)', () => {
    const OPEN_MEETING: Meeting = { startedAt: '2030-01-08T09:30:00.000Z', by: 'lead', endedAt: null, since: null, carried: [], kind: 'daily' };

    it('gives the new tab the focus when a person typed open outside any meeting', async () => {
      const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      const result = await openAlpha(processes, { platform: 'win32', env: { CLAUDECODE: '' } });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(processes.started.length, 1);
      assert.deepEqual(processes.keptFocus, []);
    });

    it('keeps the focus where it was when open runs inside Claude Code', async () => {
      const processes = new FakeProcesses().onRun('powershell.exe', { kind: 'exited', code: 0 });
      const result = await openAlpha(processes, { platform: 'win32', env: { CLAUDECODE: '1' } });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(processes.started, []);
      assert.deepEqual(processes.keptFocus, ['wt.exe']);
    });

    it("keeps the focus where it was on a host that tells no agent's run from the person's", async () => {
      for (const host of [NO_SESSION_HOST, NO_MARK_HOST]) {
        const processes = new FakeProcesses().onRun('powershell.exe', { kind: 'exited', code: 0 });
        const result = await openAlpha(processes, { platform: 'win32', host });
        assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
        assert.deepEqual(processes.started, []);
        assert.deepEqual(processes.keptFocus, ['wt.exe']);
      }
    });

    it('keeps the focus while the meeting of any team of the tree is open, and gives it once that meeting ended', async () => {
      const kit = await treeHarness();
      const meeting = new MeetingStore(kit.files, join(teamHomeOf('web'), 'state', 'meeting.json'));
      await meeting.write(OPEN_MEETING);
      const during = new FakeProcesses().onRun('powershell.exe', { kind: 'exited', code: 0 });
      assert.equal((await kit.run(['open', 'alpha'], { probe: FOLDERS, processes: during, platform: 'win32' })).code, EXIT.ok);
      assert.deepEqual(during.keptFocus, ['wt.exe']);

      await meeting.write({ ...OPEN_MEETING, endedAt: '2030-01-08T09:50:00.000Z' });
      const after = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      assert.equal((await kit.run(['open', 'bravo'], { probe: FOLDERS, processes: after, platform: 'win32' })).code, EXIT.ok);
      assert.deepEqual(after.keptFocus, []);
      assert.equal(after.started.length, 1);
    });

    it("keeps the focus while a session's own meeting with the owner is on, and gives it once it ended (T2985)", async () => {
      const kit = new CliHarness(TEAM);
      assert.equal((await kit.run(['meeting', 'start', '--about', 'the cache design', '--session', 'bravo'], { env: { CLAUDECODE: '1', TEAMRIG_SESSION: 'bravo' } })).code, EXIT.ok);
      const during = new FakeProcesses().onRun('powershell.exe', { kind: 'exited', code: 0 });
      assert.equal((await kit.run(['open', 'alpha'], { probe: FOLDERS, processes: during, platform: 'win32' })).code, EXIT.ok);
      assert.deepEqual(during.keptFocus, ['wt.exe']);

      assert.equal((await kit.run(['meeting', 'end', '--session', 'bravo'])).code, EXIT.ok);
      const after = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      assert.equal((await kit.run(['open', 'alpha'], { probe: FOLDERS, processes: after, platform: 'win32' })).code, EXIT.ok);
      assert.deepEqual(after.keptFocus, []);
    });
  });

  it('refuses a session the host has no room for, and opens the lead whatever the room', async () => {
    const memory = new FakeHostMemory();
    memory.free = 5000;
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const refused = await openAlpha(processes, { platform: 'win32', memory });
    assert.equal(refused.code, EXIT.refused);
    assert.deepEqual(refused.stdout, [
      'REFUSED no room on the host to open app-alpha (session alpha), counted at 1200 MB resident and 1200 MB committed: 5000 MB free, under the 6144 MB ' +
        'a new tab keeps free (delivery.queue.memoryFloorMb + heavyReserveMb, while open.headroom.floorMb is unset) plus 1200 MB for it (the owner may keep less free, in their own terminal: teamrig config set open.headroom.floorMb <MB> --yes). Close a session ' +
        'first: teamrig sessions lists what each one holds',
    ]);
    assert.deepEqual(processes.started, []);
    const kit = new CliHarness(TEAM);
    const lead = await kit.run(['open', 'lead'], { probe: FOLDERS, processes, platform: 'win32', memory });
    assert.equal(lead.code, EXIT.ok, lead.stdout.join('\n'));
    assert.equal(processes.started.length, 1);
    assert.deepEqual(await kit.files.list(TAB_HOLDS), ['id-1.json'], "the lead's tab is held all the same");
  });

  it("refuses a session once the team's open tabs reach open.headroom.maxTabs, and opens the lead whatever the cap (T5479)", async () => {
    const kit = new CliHarness({ ...TEAM, open: { headroom: { maxTabs: 2 } } });
    await recordStart(kit, 4100);
    const host = claudeRuns(4100);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const lead = await kit.run(['open', 'lead'], { probe: FOLDERS, processes, platform: 'win32', ...host });
    assert.equal(lead.code, EXIT.ok, lead.stdout.join('\n'));
    const refused = await kit.run(['open', 'bravo'], { probe: FOLDERS, processes, platform: 'win32', ...host });
    assert.equal(refused.code, EXIT.refused);
    assert.deepEqual(refused.stdout, [
      'REFUSED no room on the host to open app-bravo (session bravo), counted at 400 MB resident and 1200 MB committed: the team has 2 tabs open, ' +
        'at its cap of 2 (open.headroom.maxTabs). Close a session first: teamrig sessions lists what each one holds',
    ]);
    assert.equal(processes.started.length, 1, "alpha running and the lead's tab still loading fill the cap");
  });

  it('holds the room an opened tab was counted at while it loads, so a second open right after it is refused (T2199)', async () => {
    const kit = new CliHarness({ ...TEAM, ...CEILING_OFF });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const memory = new FakeHostMemory();
    const first = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', memory });
    assert.equal(first.code, EXIT.ok, first.stdout.join('\n'));
    const held: unknown = JSON.parse(kit.files.get(join(TAB_HOLDS, 'id-1.json')) ?? '');
    assert.deepEqual(held, {
      id: 'id-1',
      team: 'app',
      session: 'alpha',
      needMb: 1200,
      needCommittedMb: 1200,
      openedAt: '2030-01-08T10:00:00.000Z',
      expiresAt: '2030-01-08T10:05:00.000Z',
    });
    assert.equal(kit.files.get(ADMIT_FILE), undefined, 'the admit file is released');
    const second = await kit.run(['open', 'bravo'], { probe: FOLDERS, processes, platform: 'win32', memory });
    assert.deepEqual(second.stdout, [
      'REFUSED no room on the host to open app-bravo (session bravo), counted at 1200 MB resident and 1200 MB committed: 8000 MB free, 1200 MB of it held ' +
        'for 1 tab still loading, under the 6144 MB a new tab keeps free (delivery.queue.memoryFloorMb + heavyReserveMb, while open.headroom.floorMb is ' +
        'unset) plus 1200 MB for it (the owner may keep less free, in their own terminal: teamrig config set open.headroom.floorMb <MB> --yes). Close a session first: teamrig sessions lists what each one holds',
    ]);
    assert.equal(processes.started.length, 1);
  });

  it('drops the hold of a tab that did not open, so its room is free again at once (T2199)', async () => {
    const kit = new CliHarness(TEAM);
    const manual = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes: new FakeProcesses(), platform: 'win32' });
    assert.equal(manual.code, EXIT.printed, manual.stdout.join('\n'));
    assert.deepEqual(await kit.files.list(TAB_HOLDS), []);
  });

  it('refuses a tab while other admissions hold the admit file for all of the wait, but opens the lead without it (T2199)', async () => {
    const kit = new CliHarness({ ...TEAM, ...CEILING_OFF });
    // Live past both runs' waits, as admissions that follow one another without a gap.
    const claim = JSON.stringify({ ticket: 'step', pid: 5150, expiresAt: '2030-01-08T10:02:00.000Z' });
    await kit.files.write(ADMIT_FILE, claim);
    const sessionProcesses = new FakeSessionProcesses().add({ pid: 5150, parentPid: 1, name: 'node.exe', commandLine: 'node teamrig queue' });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', sessionProcesses });
    assert.deepEqual(refused.stdout, [
      "REFUSED the host's room could not be read to open app-alpha (session alpha): other tabs and queued steps were being admitted for all of 31 s; try again",
    ]);
    assert.deepEqual(kit.clock.sleeps, Array.from({ length: 31 }, () => 1000), 'it looks again once a second');
    assert.deepEqual(processes.started, []);
    const lead = await kit.run(['open', 'lead'], { probe: FOLDERS, processes, platform: 'win32', sessionProcesses });
    assert.equal(lead.code, EXIT.ok, lead.stdout.join('\n'));
    assert.equal(kit.files.get(ADMIT_FILE), claim, "the other admission's claim stays");
    assert.deepEqual(await kit.files.list(TAB_HOLDS), ['id-1.json']);
  });

  it('takes the admit file from an admission whose process is gone', async () => {
    const kit = new CliHarness({ ...TEAM, ...CEILING_OFF });
    await kit.files.write(ADMIT_FILE, JSON.stringify({ ticket: 'step', pid: 5150, expiresAt: '2030-01-08T10:00:20.000Z' }));
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const opened = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.equal(opened.code, EXIT.ok, opened.stdout.join('\n'));
    assert.deepEqual(kit.clock.sleeps, []);
    assert.equal(kit.files.get(ADMIT_FILE), undefined);
  });

  it('counts a running session at its resident size where the host gives no committed one, and at the default where it lists no process', async () => {
    const kit = new CliHarness(TEAM);
    await new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write('lead', {
      claudePid: 6900,
      hostSession: 'claude-lead',
      at: '2030-01-08T09:00:00.000Z',
    });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const resident = new FakeHostMemory().lists([{ pid: 6900, parent: 1, bytes: 3000 * MB }]);
    resident.free = 8000;
    const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', memory: resident });
    assert.deepEqual(refused.stdout, [
      'REFUSED no room on the host to open app-alpha (session alpha), counted at 3000 MB resident and 1200 MB committed: 8000 MB free, under the 6144 MB ' +
        'a new tab keeps free (delivery.queue.memoryFloorMb + heavyReserveMb, while open.headroom.floorMb is unset) plus 3000 MB for it (the owner may keep less free, in their own terminal: teamrig config set open.headroom.floorMb <MB> --yes). Close a session ' +
        'first: teamrig sessions lists what each one holds',
    ]);
    const unlisted = new FakeHostMemory().lists(undefined);
    unlisted.free = 8000;
    const opened = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', memory: unlisted });
    assert.equal(opened.code, EXIT.ok, opened.stdout.join('\n'));
    assert.equal(processes.started.length, 1);
  });

  it("counts another team's tab still loading against the room, and drops a hold whose load time is over (T2199)", async () => {
    const kit = new CliHarness(TEAM);
    const hold = join(TAB_HOLDS, 'h1.json');
    const loading = { id: 'h1', team: 'web', session: 'beta', needMb: 1000, needCommittedMb: 2000, openedAt: '2030-01-08T09:58:00.000Z' };
    await kit.files.write(hold, JSON.stringify({ ...loading, expiresAt: '2030-01-08T10:03:00.000Z' }));
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', memory: new FakeHostMemory() });
    assert.deepEqual(refused.stdout, [
      'REFUSED no room on the host to open app-alpha (session alpha), counted at 1200 MB resident and 1200 MB committed: 8000 MB free, 1000 MB of it held ' +
        'for 1 tab still loading, under the 6144 MB a new tab keeps free (delivery.queue.memoryFloorMb + heavyReserveMb, while open.headroom.floorMb is ' +
        'unset) plus 1200 MB for it (the owner may keep less free, in their own terminal: teamrig config set open.headroom.floorMb <MB> --yes). Close a session first: teamrig sessions lists what each one holds',
    ]);
    await kit.files.write(hold, JSON.stringify({ ...loading, expiresAt: '2030-01-08T10:00:00.000Z' }));
    const opened = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', memory: new FakeHostMemory() });
    assert.equal(opened.code, EXIT.ok, opened.stdout.join('\n'));
    assert.equal(kit.files.get(hold), undefined, 'the hold ran out at the clock and is removed');
  });

  it('opens a tmux window inside tmux, and a Terminal window on macOS', async () => {
    const tmux = new FakeProcesses().onStart('tmux', { kind: 'started', end: 'exited' });
    const tmuxRun = await openAlpha(tmux, { env: { TMUX: '/tmp/tmux-1/default,1,0' } });
    assert.deepEqual(tmuxRun.stdout, [`OPENED app-alpha (session alpha) in a new tmux window in ${APP}, on the default model and effort`]);
    assert.deepEqual(tmux.started[0]?.args, ['new-window', '-c', APP, '-n', '[app] alpha', ...launchArgv()]);
    const mac = new FakeProcesses().onStart('osascript', { kind: 'started', end: 'exited' });
    await openAlpha(mac, { platform: 'darwin' });
    assert.equal(mac.started[0]?.args.at(-1), shellCommand('darwin', APP, launchArgv()));
  });

  it('prints the command to run, and exits 3, when no terminal opens', async () => {
    const processes = new FakeProcesses();
    const result = await openAlpha(processes, { platform: 'win32' });
    assert.deepEqual(result, {
      code: EXIT.printed,
      stdout: ['MANUAL no terminal opened (windows-terminal: Windows Terminal is not installed); open a new terminal and run this in PowerShell:', shellCommand('win32', APP, launchArgv())],
      stderr: [],
    });
    const linux = await openAlpha(new FakeProcesses(), {}, ['--terminal', 'print']);
    assert.deepEqual(linux.stdout, ['MANUAL no terminal opened (the terminal setting is print); open a new terminal and run this:', shellCommand('linux', APP, launchArgv())]);
  });

  it('takes the terminal from the config, and the flag over it', async () => {
    const kit = new CliHarness({ ...TEAM, open: { terminal: 'print' } });
    const processes = new FakeProcesses().onStart('konsole', { kind: 'started', end: 'exited' });
    const configured = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes });
    assert.equal(configured.code, EXIT.printed);
    const flagged = await kit.run(['open', 'alpha', '--terminal', 'konsole'], { probe: FOLDERS, processes });
    assert.deepEqual(flagged.stdout, [`OPENED app-alpha (session alpha) in a new Konsole tab in ${APP}, on the default model and effort`]);
    assert.deepEqual(processes.started.map((request) => request.command), ['konsole']);
  });

  it("takes the session's own launch terminal over the team's, and the flag over both (T5093)", async () => {
    const kit = new CliHarness({ ...TEAM, open: { terminal: 'konsole' }, launch: { alpha: { terminal: 'print' } } });
    const processes = new FakeProcesses().onStart('konsole', { kind: 'started', end: 'exited' });
    const own = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes });
    assert.equal(own.code, EXIT.printed);
    assert.equal(processes.started.length, 0);
    const others = await kit.run(['open', 'bravo'], { probe: FOLDERS, processes });
    assert.equal(others.code, EXIT.ok);
    const flagged = await kit.run(['open', 'alpha', '--terminal', 'konsole'], { probe: FOLDERS, processes });
    assert.equal(flagged.code, EXIT.ok);
    assert.deepEqual(processes.started.map((request) => request.command), ['konsole', 'konsole']);
  });

  it('carries a hostile prompt and project folder as data, never as shell text', async () => {
    const folder = resolve('/', 'w', `a "b"; $(id) & %PATH% \`x\``);
    const prompt = `Fix "it"; rm -rf / & echo $(id) | cat %PATH%\nnext`;
    const processes = new FakeProcesses().onStart('gnome-terminal', { kind: 'started', end: 'exited' });
    const probe = new FakePathProbe({ folders: [folder] });
    await openAlpha(processes, { probe }, ['--project', folder, '--prompt', prompt]);
    const argv = launchArgv(folder, prompt);
    assert.deepEqual(processes.started[0]?.args, ['--tab', `--working-directory=${folder}`, '--', ...argv]);
    assert.equal(decodePrompt(argv.at(-1) ?? ''), prompt);
    const windows = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const refused = await openAlpha(windows, { probe, platform: 'win32' }, ['--project', folder, '--prompt', prompt]);
    assert.equal(refused.code, EXIT.printed);
    assert.deepEqual(windows.started, []);
    assert.equal(refused.stdout[1], shellCommand('win32', folder, argv));
  });

  it('opens in the folder Claude Code started in when the team comes from $TEAMRIG_TEAM, and passes no kit home it was not given', async () => {
    const elsewhere = resolve('/', 'other');
    const processes = new FakeProcesses().onStart('gnome-terminal', { kind: 'started', end: 'exited' });
    const kit = new CliHarness(TEAM, null);
    await kit.files.write(join(USER_HOME, '.teamrig', 'teams', 'app', 'config.json'), formatConfig(TEAM));
    const result = await kit.run(['open', 'alpha'], {
      env: { TEAMRIG_HOME: '', TEAMRIG_TEAM: 'app', CLAUDE_PROJECT_DIR: elsewhere },
      probe: new FakePathProbe({ folders: [elsewhere] }),
      processes,
    });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(processes.started[0]?.args.slice(3), [NODE, sessionLauncherPath(resolve(APP, USER_HOME, '.teamrig')), 'launch', 'alpha', '--team', 'app', '--project', elsewhere, '--encoded-prompt', encodePrompt(defaultPrompt('app', 'alpha'))]);
  });

  it("opens in the session's own folder, else the team's over the pointer's, and in the --project folder over both", async () => {
    const own = resolve('/', 'work', 'alpha');
    const shared = resolve('/', 'work', 'shared');
    const probe = new FakePathProbe({ folders: [APP, own, shared] });
    const team = { ...TEAM, team: { id: 'app', project: shared } };
    const cases: readonly (readonly [JsonRecord, readonly string[], string])[] = [
      [{ ...team, launch: { alpha: { project: own } } }, [], own],
      [team, [], shared],
      [{ ...team, launch: { alpha: { project: own } } }, ['--project', APP], APP],
    ];
    for (const [config, extra, folder] of cases) {
      const processes = new FakeProcesses().onStart('gnome-terminal', { kind: 'started', end: 'exited' });
      const result = await new CliHarness(config).run(['open', 'alpha', ...extra], { probe, processes });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.deepEqual(processes.started[0]?.args.slice(3), launchArgv(folder));
    }
  });

  it('refuses a session not on the team and a project that is not there; reads a bad flag as a usage error', async () => {
    const zulu = await new CliHarness(TEAM).run(['open', 'zulu'], { probe: FOLDERS });
    assert.equal(zulu.code, EXIT.refused);
    assert.match(zulu.stdout[0] ?? '', /^REFUSED .*zulu/);
    const gone = await new CliHarness(TEAM).run(['open', 'alpha']);
    assert.deepEqual(gone.stdout, [`REFUSED the project folder ${APP} does not exist`]);
    for (const [extra, message] of [
      [['--terminal', 'xterm'], '--terminal "xterm" is not one of auto, tmux, windows-terminal'],
      [['--prompt', '-p'], '--prompt: the prompt cannot start with -'],
      [['bravo'], 'unexpected "bravo"'],
    ] as const) {
      const result = await openAlpha(new FakeProcesses(), {}, extra);
      assert.equal(result.code, EXIT.usage);
      assert.ok(result.stderr[0]?.startsWith(message), result.stderr[0]);
    }
  });

  it('refuses a session that runs in a Claude Code, the lead too, so neither gets a second tab', async () => {
    const kit = new CliHarness(TEAM);
    await recordStart(kit, 6900);
    await recordStart(kit, 6800, 'lead');
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', ...claudeRuns(6900) });
    assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, [liveLine(6900)]]);
    const lead = await kit.run(['open', 'lead'], { probe: FOLDERS, processes, platform: 'win32', ...claudeRuns(6800) });
    assert.deepEqual([lead.code, lead.stdout[0]?.startsWith('REFUSED app-lead (session lead) already runs in Claude Code process 6800')], [EXIT.refused, true]);
    assert.deepEqual(processes.started, []);
  });

  it('refuses a session its launcher runs in a tab though its record names a Claude Code that ended, as when its start hook timed out (T7569)', async () => {
    const kit = new CliHarness(TEAM);
    await recordStart(kit, 6800);
    const launcher = { pid: 20, parentPid: 10, name: 'node.exe', commandLine: launchArgv().join(' ') };
    const sessionProcesses = new FakeSessionProcesses()
      .add({ pid: 10, parentPid: 1, name: 'WindowsTerminal.exe', commandLine: 'wt' }, Date.parse('2030-01-08T08:00:00Z'))
      .add(launcher, Date.parse('2030-01-08T09:00:00Z'))
      .add({ pid: 6700, parentPid: 20, name: 'claude.exe', commandLine: 'claude' }, Date.parse('2030-01-08T09:00:01Z'));
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', sessionProcesses, memory: new FakeHostMemory().lists([]) });
    assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, [liveLine(6700)]]);
    assert.deepEqual(processes.started, []);
  });

  it('refuses a session while the system cannot tell whether its recorded Claude Code still runs, so it gets no second tab (T4041)', async () => {
    const undescribed = new FakeSessionProcesses().add({ pid: 6900, parentPid: 1, name: 'claude.exe', commandLine: 'claude' }).failLookups(1);
    for (const [cause, unsure] of [
      ['the system would not describe it', { ...claudeRuns(6900), sessionProcesses: undescribed }],
      ["the host's processes could not be listed", { ...claudeRuns(6900), memory: new FakeHostMemory().lists(undefined) }],
    ] as const) {
      const kit = new CliHarness(TEAM);
      await recordStart(kit, 6900);
      const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', ...unsure });
      const line =
        `REFUSED app-alpha (session alpha) may still run in Claude Code process 6900: ${cause}, so a second one could work beside it on the same tasks; ` +
        'try again, or end that one first (teamrig sessions lists what runs)';
      assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, [line]]);
      assert.deepEqual(processes.started, []);
    }
  });

  it("names the host the running session's record names, not the host open runs in (T6154)", async () => {
    const kit = new CliHarness(TEAM);
    const record = { claudePid: 6900, hostSession: 'c0', at: '2030-01-08T09:00:00.000Z', host: 'codex-cli' };
    await new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write('alpha', record);
    const shippedHosts = { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST), 'codex-cli': shippedHost(hostReadingLines({}), [], 'Codex CLI') };
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', shippedHosts, ...claudeRuns(6900) });
    assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, [liveLine(6900).replace('in Claude Code process', 'in Codex CLI process')]]);
  });
});

describe('teamrig open <team>/<id>', () => {
  it('says the model and effort the lead of another team starts on', async () => {
    const kit = await treeHarness();
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['open', 'web/lead'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.deepEqual(result.stdout, [`OPENED web-lead (session lead) in a new Windows Terminal tab in ${APP}, on model opus at xhigh effort`]);
  });

  it('opens a session of another team of the tree in the same project, launched on its own team', async () => {
    const kit = await treeHarness();
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['open', 'web/front'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.deepEqual(result.stdout, [`OPENED web-front (session front) in a new Windows Terminal tab in ${APP}, on the default model and effort`]);
    assert.deepEqual(processes.started[0]?.args.slice(8), [
      NODE, TAB_SCRIPT, 'launch', 'front', '--team', 'web', '--project', APP, '--home', resolve(APP, KIT), '--encoded-prompt', encodePrompt(defaultPrompt('web', 'front')),
    ]);
    const own = await kit.run(['open', 'app/alpha'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.equal(own.code, EXIT.ok);
  });

  it('refuses a session of a tree team moved to another machine, opening no tab, though the acting team is not moved (T6529)', async () => {
    const kit = await treeHarness();
    const moved = { to: 'office-pc', at: '2030-01-08T09:00:00.000Z' };
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], team: { id: 'web', parent: 'app', moved } }));
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['open', 'web/front'], { probe: FOLDERS, processes, platform: 'win32' });
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${movedRefusal('web', moved, TimeZone.resolve(undefined, 'UTC'))}`]]);
    assert.deepEqual(processes.started, []);
  });

  it('refuses a team outside the tree or with no config', async () => {
    const kit = await treeHarness();
    await kit.files.write(teamConfigOf('blog'), formatConfig({ configVersion: 1, team: { id: 'blog' }, sessions: ['lead'], roles: { lead: 'lead' } }));
    for (const team of ['blog', 'gone']) {
      const result = await kit.run(['open', `${team}/lead`], { probe: FOLDERS });
      assert.deepEqual(result.stdout, [`REFUSED team ${team} is not in the tree of team app; open its sessions from its own project folder`]);
    }
  });
});

describe('teamrig launch', () => {
  const CLAUDE = '/usr/local/bin/claude';
  const LAUNCH = ['launch', 'alpha', '--team', 'app', '--project', APP];
  const ON_PATH = new FakePathProbe({ folders: [APP], files: [CLAUDE] });
  const SESSION_ENV = { TEAMRIG_HOME: KIT, PATH: '/usr/local/bin', TEAMRIG_SESSION: 'alpha', TEAMRIG_TEAM: 'app', TEAMRIG_LAUNCHED: 'alpha' };
  const ENDING: RestartRequest = { phase: 'ending', at: '2030-01-08T10:00:00.000Z', pid: 4100, hostSession: 'c1', transcript: null, cwd: null, supervised: true, effort: null };

  /** Claude Code whose first run the automatic restart ends, leaving `request` as `restart` does, after `during` ran. */
  class RestartedOnce extends FakeProcesses {
    private readonly request: RestartRequest;
    private readonly during: () => Promise<void>;
    readonly store: RefreshStore;

    constructor(kit: CliHarness, request: RestartRequest, during: () => Promise<void> = () => Promise.resolve()) {
      super();
      this.request = request;
      this.during = during;
      this.store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    }

    override async run(request: RunRequest): Promise<RunOutcome> {
      if (this.ran.length === 0) {
        await this.during();
        await this.store.setRestart('alpha', this.request);
      }
      return super.run(request);
    }
  }

  const SETTINGS = join(TEAM_HOME, 'state', 'launch', 'alpha.settings.json');
  /** The attribution every launch carries while github.stamp is on, as it is by default (#1455). */
  const ATTRIBUTION = { pr: teamStampFooter() };

  /** Writes a skill into the default skills folder, its body `Owner: <owner>` and the lines after it. */
  function writeSkill(kit: CliHarness, name: string, owner: string, ...lines: string[]): Promise<void> {
    return kit.files.write(join(SKILLS_DIR, name, 'SKILL.md'), ['---', `name: ${name}`, 'description: Use when testing.', '---', '', `Owner: ${owner}`, ...lines, ''].join('\n'));
  }

  async function overridesOf(kit: CliHarness): Promise<unknown> {
    return JSON.parse((await kit.files.read(SETTINGS)) ?? 'null');
  }

  it("lists another area's skills by name only through a settings file, its own, used, shared and personal ones in full", async () => {
    const kit = new CliHarness(TEAM);
    await writeSkill(kit, 'alpha-build', 'alpha');
    await writeSkill(kit, 'bravo-deploy', 'bravo');
    await writeSkill(kit, 'lead-meeting', 'lead', 'Used by: alpha');
    await writeSkill(kit, 'team-ship', 'lead');
    await writeSkill(kit, 'dataviz', 'me');
    const processes = new FakeProcesses();
    const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(result.stdout, [
      `Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort; 1 skill of other areas listed by name only (skills.otherAreas)`,
    ]);
    assert.deepEqual(processes.ran[0]?.args, ['--settings', SETTINGS, '--name', 'app-alpha']);
    assert.deepEqual(await overridesOf(kit), { attribution: ATTRIBUTION, skillOverrides: { 'bravo-deploy': 'name-only' } });
  });

  it('counts the sessions of every team sharing the skills folder as areas, and not those of a team with its own', async () => {
    const kit = await treeHarness({ skills: { otherAreas: 'user-invocable-only' } });
    await kit.files.write(teamConfigOf('ops'), formatConfig({ configVersion: 1, team: { id: 'ops', parent: 'app' }, sessions: ['lead', 'run'], roles: { lead: 'lead' }, paths: { skills: join('/', 'ops-skills') } }));
    await writeSkill(kit, 'front-css', 'front');
    await writeSkill(kit, 'back-api', 'back');
    await writeSkill(kit, 'run-roll', 'run');
    const processes = new FakeProcesses();
    const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.match(result.stdout[0] ?? '', /; 2 skills of other areas listed only as \/name commands \(skills\.otherAreas\)$/);
    assert.deepEqual(await overridesOf(kit), { attribution: ATTRIBUTION, skillOverrides: { 'back-api': 'user-invocable-only', 'front-css': 'user-invocable-only' } });
  });

  it('passes no settings when every skill is listed in full and github.stamp is off', async () => {
    const unstamped = { ...TEAM, github: { stamp: false } };
    const cases: readonly { readonly config: JsonRecord; readonly skills: readonly string[] }[] = [
      { config: { ...unstamped, skills: { otherAreas: 'on' } }, skills: ['alpha-build', 'bravo-deploy'] },
      { config: unstamped, skills: ['alpha-build', 'team-ship'] },
    ];
    for (const { config, skills } of cases) {
      const kit = new CliHarness(config);
      for (const name of skills) {
        await writeSkill(kit, name, 'alpha');
      }
      const processes = new FakeProcesses();
      const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
      assert.deepEqual(result.stdout, [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort`]);
      assert.deepEqual(processes.ran[0]?.args, ['--name', 'app-alpha']);
      assert.equal(await kit.files.read(SETTINGS), undefined);
    }
  });

  it("launches with teamrig's pull request footer at this version, and leaves the user's own settings untouched (#1455)", async () => {
    const kit = new CliHarness({ ...TEAM, skills: { otherAreas: 'on' } });
    await kit.files.write(SETTINGS, `${JSON.stringify({ attribution: { pr: teamStampFooter('0.0.1') } })}\n`);
    const processes = new FakeProcesses();
    const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(result.stdout, [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort`]);
    assert.deepEqual(processes.ran[0]?.args, ['--settings', SETTINGS, '--name', 'app-alpha']);
    assert.deepEqual(await overridesOf(kit), { attribution: ATTRIBUTION }, 'an older version is written over, and no commit line is set');
    assert.equal(await kit.files.read(join(USER_HOME, '.claude', 'settings.json')), undefined);
  });

  it('empties the commit attribution on commits.coAuthor drop, and github.stamp false drops only the pull request line', async () => {
    const cases: readonly { readonly config: JsonRecord; readonly settings: unknown }[] = [
      { config: { commits: { coAuthor: 'drop' } }, settings: { attribution: { ...ATTRIBUTION, commit: '' } } },
      { config: { commits: { coAuthor: 'drop' }, github: { stamp: false } }, settings: { attribution: { commit: '' } } },
      { config: { commits: { coAuthor: 'keep' } }, settings: { attribution: ATTRIBUTION } },
    ];
    for (const { config, settings } of cases) {
      const kit = new CliHarness({ ...TEAM, ...config, skills: { otherAreas: 'on' } });
      const processes = new FakeProcesses();
      await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
      assert.deepEqual(processes.ran[0]?.args, ['--settings', SETTINGS, '--name', 'app-alpha']);
      assert.deepEqual(await overridesOf(kit), settings, JSON.stringify(config));
    }
  });

  it('reads the skills again on a restart, so the fresh start lists them as they are now', async () => {
    const kit = new CliHarness(TEAM);
    await writeSkill(kit, 'bravo-deploy', 'bravo');
    const processes = new RestartedOnce(kit, ENDING, () => writeSkill(kit, 'lead-meeting', 'lead'));
    const result = await kit.run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(processes.ran.map((run) => run.args.slice(0, 2)), [['--settings', SETTINGS], ['--settings', SETTINGS]]);
    assert.deepEqual(await overridesOf(kit), { attribution: ATTRIBUTION, skillOverrides: { 'bravo-deploy': 'name-only', 'lead-meeting': 'name-only' } });
  });

  function launch(processes: FakeProcesses, extra: readonly string[] = [], options: RunOptions = {}) {
    return new CliHarness(TEAM).run([...LAUNCH, ...extra], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin', CLAUDECODE: '1' }, ...options });
  }

  it('starts Claude Code as the session, in the project, with its name and first prompt', async () => {
    const processes = new FakeProcesses();
    const result = await launch(processes, ['--encoded-prompt', encodePrompt('Build the "form"; then test')]);
    assert.deepEqual(result, { code: EXIT.ok, stdout: [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort`], stderr: [] });
    assert.deepEqual(processes.ran, [{ command: CLAUDE, args: ['--settings', SETTINGS, '--name', 'app-alpha', '--', 'Build the "form"; then test'], cwd: APP, env: SESSION_ENV }]);
    assert.deepEqual(processes.started, []);
  });

  it('starts Claude Code under teamrig run with open.overlay on, naming it bare for run to find on PATH, and directly with it off (T6118)', async () => {
    const processes = new FakeProcesses();
    const on = await new CliHarness({ ...TEAM, open: { overlay: true } }).run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(on.code, EXIT.ok, on.stderr.join('\n'));
    assert.deepEqual(processes.ran, [{ command: NODE, args: [SCRIPT, 'run', '--session', 'alpha', '--', 'claude', '--settings', SETTINGS, '--name', 'app-alpha'], cwd: APP, env: SESSION_ENV }]);
    const off = new FakeProcesses();
    await new CliHarness({ ...TEAM, open: { overlay: false } }).run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes: off, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(off.ran, [{ command: CLAUDE, args: ['--settings', SETTINGS, '--name', 'app-alpha'], cwd: APP, env: SESSION_ENV }]);
  });

  it("starts Claude Code with its own login and the credential variables delivery.passEnv names, and without the rest", async () => {
    const processes = new FakeProcesses();
    const value = 'not-a-real-credential';
    const env = { PATH: '/usr/local/bin', ANTHROPIC_API_KEY: value, GH_TOKEN: value, NPM_TOKEN: value, AWS_SECRET_ACCESS_KEY: value };
    await new CliHarness({ ...TEAM, delivery: { passEnv: ['GH_TOKEN'] } }).run(LAUNCH, { probe: ON_PATH, processes, env });
    assert.deepEqual(processes.ran.map((run) => run.env), [{ ...SESSION_ENV, ANTHROPIC_API_KEY: value, GH_TOKEN: value }]);
  });

  it('starts the session with the variables a pinned terminal host says hold its secret, as its pane set them', async () => {
    const processes = new FakeProcesses();
    const env = { PATH: '/usr/local/bin', TERM_CHANNEL: 'not-a-real-secret' };
    await new CliHarness({ ...TEAM, ...HIDING_HOSTS }).run(LAUNCH, { probe: ON_PATH, processes, env });
    assert.deepEqual(processes.ran.map((run) => run.env), [{ ...SESSION_ENV, TERM_CHANNEL: 'not-a-real-secret' }]);
  });

  it("starts the session with the running host's login and no other host's, and with no session variable of any host", async () => {
    const processes = new FakeProcesses();
    const value = 'not-a-real-credential';
    const host = hostNaming({ marks: ['AGENT_RUN'], identity: ['AGENT_SESSION'] }, {}, { session: ['AGENT_SOCKET'], parked: [], login: ['OPENAI_API_KEY'] });
    const env = { PATH: '/usr/local/bin', ANTHROPIC_API_KEY: value, OPENAI_API_KEY: value, CLAUDE_PID: '7', CLAUDE_CODE_MESSAGING_TOKEN: value, AGENT_RUN: '1', AGENT_SESSION: 'abc', AGENT_SOCKET: '/run/agent' };
    await new CliHarness(TEAM).run(LAUNCH, { probe: ON_PATH, processes, env, host });
    assert.deepEqual(processes.ran.map((run) => run.env), [{ ...SESSION_ENV, OPENAI_API_KEY: value }]);
  });

  it("starts Claude Code without the opener's plugin bin folders on PATH, so the session's own teamrig answers its Bash calls", async () => {
    const processes = new FakeProcesses();
    await launch(processes, [], { env: { PATH: '/home/me/.claude/plugins/cache/teamrig/teamrig/0.75.0/bin:/usr/local/bin' } });
    assert.deepEqual(processes.ran.map((run) => run.env), [SESSION_ENV]);
  });

  it('loads each plugin folder pluginDirs names with --plugin-dir, and refuses to start while one holds no plugin', async () => {
    const dirs = ['/opt/app/teamrig', '/opt/app/pane'];
    const team = { ...TEAM, pluginDirs: dirs };
    const probe = new FakePathProbe({ folders: [APP, ...dirs], files: [CLAUDE, ...dirs.map((dir) => `${dir}/.claude-plugin/plugin.json`)] });
    const loaded = new FakeProcesses();
    const result = await (await onDisk(team, APP, ...dirs)).run(LAUNCH, { probe, processes: loaded, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(loaded.ran[0]?.args.slice(0, 4), ['--plugin-dir', '/opt/app/teamrig', '--plugin-dir', '/opt/app/pane']);
    const unset = new FakeProcesses();
    await launch(unset);
    assert.equal(unset.ran[0]?.args.includes('--plugin-dir'), false, 'none set, none loaded');
    const empty = new FakeProcesses();
    const refused = await (await onDisk(team, APP, ...dirs)).run(LAUNCH, { probe: new FakePathProbe({ folders: [APP, ...dirs], files: [CLAUDE, `${dirs[0]}/.claude-plugin/plugin.json`] }), processes: empty, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(refused.stdout, ['REFUSED pluginDirs names /opt/app/pane, which holds no .claude-plugin/plugin.json']);
    assert.deepEqual(empty.ran, [], 'Claude Code never starts without a named plugin');
  });

  it('refuses pluginDirs on a host that loads no plugin folder, rather than start it without the hooks the team expects', async () => {
    const dirs = ['/opt/app/teamrig'];
    const probe = new FakePathProbe({ folders: [APP, ...dirs], files: [CLAUDE, `${dirs[0]}/.claude-plugin/plugin.json`] });
    // A host naming no manifest, and OpenCode's own launcher as it ships.
    const { programName, pluginManifest } = openCodeLauncher({});
    for (const part of [{ programName: 'Agent', pluginManifest: undefined }, { programName, pluginManifest }]) {
      const none = new FakeProcesses();
      const refused = await new CliHarness({ ...TEAM, pluginDirs: dirs }).run(LAUNCH, {
        probe,
        processes: none,
        env: { PATH: '/usr/local/bin' },
        host: (given) => {
          const host = hostStarting('claude')(given);
          return { ...host, launcher: { ...host.launcher, ...part } };
        },
      });
      assert.deepEqual([refused.code, refused.stdout, none.ran], [EXIT.refused, [`REFUSED pluginDirs names /opt/app/teamrig, but ${part.programName} loads no plugin folder`], []]);
    }
  });

  it('refuses a plugin folder inside a project folder a session works in, since a session could rewrite its hooks', async () => {
    const team = { ...TEAM, team: { id: 'app', project: '/work/shared' }, launch: { bravo: { project: '/work/bravo' } } };
    for (const dir of [join(APP, 'plugins', 'teamrig'), '/work/shared/teamrig', '/work/bravo']) {
      const none = new FakeProcesses();
      const probe = new FakePathProbe({ folders: [APP, dir], files: [CLAUDE, `${dir}/.claude-plugin/plugin.json`] });
      const refused = await (await onDisk({ ...team, pluginDirs: [dir] }, APP, '/work/shared', '/work/bravo', dir)).run(LAUNCH, { probe, processes: none, env: { PATH: '/usr/local/bin' } });
      assert.equal(refused.code, EXIT.refused, `${dir}: ${refused.stdout.join('\n')}`);
      assert.match(refused.stdout.join('\n'), /^REFUSED pluginDirs names .+, inside the project folder .+ a session works in/);
      assert.deepEqual(none.ran, [], `${dir}: Claude Code never starts on a plugin a session can write`);
    }
  });

  it('compares real paths: a plugin folder that is a link into a project folder is refused, and the folder a link resolves to is the one loaded', async () => {
    const dir = '/opt/app/teamrig';
    const start = async (target: string, files = [CLAUDE, `${dir}/.claude-plugin/plugin.json`, `${target}/.claude-plugin/plugin.json`]) => {
      const kit = await onDisk({ ...TEAM, pluginDirs: [dir] }, APP, target);
      kit.files.link(dir, target);
      const processes = new FakeProcesses();
      const result = await kit.run(LAUNCH, { probe: new FakePathProbe({ folders: [APP, dir, target], files }), processes, env: { PATH: '/usr/local/bin' } });
      return { result, ran: processes.ran };
    };
    const inside = await start(join(APP, 'plugins', 'teamrig'));
    assert.deepEqual([inside.result.code, inside.ran], [EXIT.refused, []]);
    assert.match(inside.result.stdout.join('\n'), /^REFUSED pluginDirs names \/opt\/app\/teamrig, inside the project folder .+ a session works in/);
    const outside = await start('/opt/releases/7');
    assert.equal(outside.result.code, EXIT.ok, outside.result.stdout.join('\n'));
    assert.deepEqual(outside.ran[0]?.args.slice(0, 2), ['--plugin-dir', '/opt/releases/7']);
  });

  it('refuses a plugin folder inside a project folder reached through a link, and a folder that cannot be resolved', async () => {
    const dir = '/data/app/teamrig';
    const probe = new FakePathProbe({ folders: [APP, dir], files: [CLAUDE, `${dir}/.claude-plugin/plugin.json`] });
    const linked = await onDisk({ ...TEAM, pluginDirs: [dir] }, dir);
    linked.files.link(APP, '/data/app');
    const none = new FakeProcesses();
    const refused = await linked.run(LAUNCH, { probe, processes: none, env: { PATH: '/usr/local/bin' } });
    assert.match(refused.stdout.join('\n'), /^REFUSED pluginDirs names \/data\/app\/teamrig, inside the project folder /);
    const gone = await (await onDisk({ ...TEAM, pluginDirs: [dir] }, APP)).run(LAUNCH, { probe, processes: none, env: { PATH: '/usr/local/bin' } });
    assert.match(gone.stdout.join('\n'), /^REFUSED the plugin folder \/data\/app\/teamrig cannot be resolved/);
    assert.deepEqual(none.ran, []);
  });

  it('skips a project folder that is not there, and says so, but stops on any other error reading one', async () => {
    const dir = '/opt/app/teamrig';
    const probe = new FakePathProbe({ folders: [APP, dir], files: [CLAUDE, `${dir}/.claude-plugin/plugin.json`] });
    const kit = await onDisk({ ...TEAM, launch: { bravo: { project: '/work/gone' } }, pluginDirs: [dir] }, APP, dir);
    const processes = new FakeProcesses();
    const started = await kit.run(LAUNCH, { probe, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(started.code, EXIT.ok, started.stdout.join('\n'));
    assert.ok(started.stdout.includes('NOTE the project folder /work/gone is not there, so it holds no plugin folder: the pluginDirs check skips it'), started.stdout.join('\n'));
    assert.deepEqual(processes.ran[0]?.args.slice(0, 2), ['--plugin-dir', dir]);
    const none = new FakeProcesses();
    const files = new FaultyFiles(kit.files).fail('realPath', '/work/gone', systemError('EACCES'));
    const failed = await kit.run(LAUNCH, { probe, processes: none, files, env: { PATH: '/usr/local/bin' } });
    assert.equal(failed.code, EXIT.failed, [...failed.stdout, ...failed.stderr].join('\n'));
    assert.deepEqual(none.ran, [], 'Claude Code never starts when a project folder cannot be read');
  });

  it('guards against a future environment read: no variable a caller sets chooses the plugin folders, so the hooks, a session runs', async () => {
    const processes = new FakeProcesses();
    await launch(processes, [], { env: { PATH: '/usr/local/bin', TEAMRIG_PLUGIN_DIR: '/opt/app/teamrig' } });
    assert.equal(processes.ran[0]?.args.includes('--plugin-dir'), false);
  });

  it('starts Claude Code again, sent to its handover, once the automatic restart ended it, then ends with it', async () => {
    const kit = new CliHarness(TEAM);
    const processes = new RestartedOnce(kit, ENDING);
    const result = await kit.run([...LAUNCH, '--encoded-prompt', encodePrompt('Build it')], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(result, {
      code: EXIT.ok,
      stdout: [
        `Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort`,
        'Starting Claude Code again as app-alpha with a fresh context: it reads its handover first',
      ],
      stderr: [],
    });
    assert.deepEqual(
      processes.ran.map((run) => run.args.at(-1)),
      ['Build it', refreshPrompt('app', 'alpha', processes.store.handoverPath('alpha'))],
    );
    assert.equal(await processes.store.restart('alpha'), undefined);
  });

  describe('a step of the session launcher (T5757)', () => {
    const STEP = [...LAUNCH, '--step'];

    it('hands the launcher the first start and runs nothing itself, so the CLI does not stay resident', async () => {
      const processes = new FakeProcesses();
      const stepHandoff = new FakeStepHandoff();
      const result = await launch(processes, ['--step', '--encoded-prompt', encodePrompt('Build it')], { stepHandoff });
      assert.deepEqual(result, { code: EXIT.ok, stdout: [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort`], stderr: [] });
      assert.deepEqual(stepHandoff.given, [{ command: CLAUDE, args: ['--settings', SETTINGS, '--name', 'app-alpha', '--', 'Build it'], cwd: APP, env: SESSION_ENV }]);
      assert.deepEqual(processes.ran, []);
    });

    it('ends the tab with no plan when the host program exited and no restart ended it', async () => {
      const stepHandoff = new FakeStepHandoff();
      const result = await launch(new FakeProcesses(), ['--step', '--ended', 'exited:0', '--started-at', '0'], { stepHandoff });
      assert.deepEqual(result, { code: EXIT.ok, stdout: [], stderr: [] });
      assert.deepEqual(stepHandoff.given, []);
    });

    it('reports how the host program ended when it did not exit cleanly', async () => {
      const result = await launch(new FakeProcesses(), ['--step', '--ended', 'exited:3', '--started-at', '0'], { stepHandoff: new FakeStepHandoff() });
      assert.deepEqual(result, { code: EXIT.failed, stdout: [], stderr: ['FAILED Claude Code exited with code 3'] });
    });

    it('hands the launcher a fresh start sent to its handover once the automatic restart ended the host program', async () => {
      const kit = new CliHarness(TEAM);
      const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
      await store.setRestart('alpha', ENDING);
      const stepHandoff = new FakeStepHandoff();
      const result = await kit.run([...STEP, '--ended', 'exited:0', '--started-at', '0'], { probe: ON_PATH, processes: new FakeProcesses(), env: { PATH: '/usr/local/bin' }, stepHandoff });
      assert.deepEqual(result, { code: EXIT.ok, stdout: ['Starting Claude Code again as app-alpha with a fresh context: it reads its handover first'], stderr: [] });
      assert.deepEqual(stepHandoff.given.map((run) => run.args.at(-1)), [refreshPrompt('app', 'alpha', store.handoverPath('alpha'))]);
      assert.equal(await store.restart('alpha'), undefined);
    });

    it('refuses a step no session launcher started, and says when the launcher did not take it', async () => {
      const none = await launch(new FakeProcesses(), ['--step'], { stepHandoff: new FakeStepHandoff({ kind: 'none' }) });
      assert.equal(none.code, EXIT.refused);
      assert.deepEqual(none.stdout.at(-1), 'REFUSED launch --step runs only under the session launcher; run teamrig open alpha');
      const failed = await launch(new FakeProcesses(), ['--step'], { stepHandoff: new FakeStepHandoff({ kind: 'failed', error: 'EPIPE' }) });
      assert.equal(failed.code, EXIT.failed);
      assert.deepEqual(failed.stderr, ['FAILED the session launcher did not take the start: EPIPE']);
    });

    it('reads --ended without --step, a bad --ended and a missing --started-at as usage errors', async () => {
      const cases: readonly (readonly [readonly string[], RegExp])[] = [
        [['--ended', 'exited:0', '--started-at', '0'], /--ended and --started-at go only with --step/],
        [['--step', '--ended', 'gone', '--started-at', '0'], /--ended "gone" is not exited:<code>, missing or failed:<why>/],
        [['--step', '--ended', 'exited:0'], /--ended needs --started-at <milliseconds since 1970>/],
      ];
      for (const [extra, message] of cases) {
        const result = await launch(new FakeProcesses(), extra, { stepHandoff: new FakeStepHandoff() });
        assert.equal(result.code, EXIT.usage, extra.join(' '));
        assert.match(result.stderr.join('\n'), message);
      }
    });

    it('reads how --ended says the host program ended', () => {
      assert.deepEqual(endedFlag('exited:-1'), { kind: 'exited', code: -1 });
      assert.deepEqual(endedFlag('missing'), { kind: 'missing' });
      assert.deepEqual(endedFlag('failed:spawn EACCES'), { kind: 'failed', error: 'spawn EACCES' });
    });
  });

  it("marks each first prompt as teamrig's before Claude Code starts on it, the restart's too, so its turn is teamrig's (#921)", async () => {
    const kit = new CliHarness(TEAM);
    const marks = new PromptMarks(kit.files, promptMarksDir(KIT));
    const key = { team: 'app', session: 'alpha' };
    const seen: (string | undefined)[] = [];
    const processes = new RestartedOnce(kit, ENDING, async () => {
      seen.push(await marks.read(key));
    });
    const result = await kit.run([...LAUNCH, '--encoded-prompt', encodePrompt(reopenPrompt('app', 'alpha', SHIPPED_HOST_NAME))], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(seen, [reopenPrompt('app', 'alpha', SHIPPED_HOST_NAME)]);
    assert.equal(await marks.read(key), refreshPrompt('app', 'alpha', processes.store.handoverPath('alpha')));

    const bare = new CliHarness(TEAM);
    await bare.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes: new FakeProcesses(), env: { PATH: '/usr/local/bin' } });
    assert.equal(await new PromptMarks(bare.files, promptMarksDir(KIT)).read(key), undefined, 'no first prompt, no mark');
  });

  it("starts again at the config's effort level as it is at the restart, not at --effort's (T2444)", async () => {
    const kit = new CliHarness({ ...TEAM, launch: { alpha: { effort: 'high' } } });
    const typed = () => kit.files.write(CONFIG_PATH, formatConfig({ ...TEAM, launch: { alpha: { effort: 'medium' } } }));
    const processes = new RestartedOnce(kit, ENDING, typed);
    const result = await kit.run([...LAUNCH, '--effort', 'max', '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(processes.ran.map((run) => run.args.slice(0, 2)), [['--effort', 'max'], ['--effort', 'medium']]);
  });

  it('starts again at the level it was launched on when the config cannot be read at the restart', async () => {
    const kit = new CliHarness({ ...TEAM, launch: { alpha: { effort: 'high' } } });
    const broken = () => kit.files.write(CONFIG_PATH, '{ not json');
    const processes = new RestartedOnce(kit, ENDING, broken);
    const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(processes.ran.map((run) => run.args.slice(0, 2)), [['--effort', 'high'], ['--effort', 'high']]);
  });

  it('resumes the Claude Code session it is given on the first start only: the restart starts fresh', async () => {
    const kit = new CliHarness(TEAM);
    const processes = new RestartedOnce(kit, ENDING);
    const result = await kit.run([...LAUNCH, '--resume', CLAUDE_SESSION, '--encoded-prompt', encodePrompt('Go on')], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout[0], `Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort, resuming Claude Code session ${CLAUDE_SESSION}`);
    assert.deepEqual(processes.ran[0]?.args, ['--settings', SETTINGS, '--resume', CLAUDE_SESSION, '--name', 'app-alpha', '--', 'Go on']);
    assert.deepEqual(processes.ran[1]?.args, ['--settings', SETTINGS, '--name', 'app-alpha', '--', refreshPrompt('app', 'alpha', processes.store.handoverPath('alpha'))]);
  });

  it("resumes the recorded host session in the modes it ran in, whatever the opener's; the restart keeps the opener's (T6048)", async () => {
    const CODE_MODE = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
    const startEnvs = async (modes: Readonly<Record<string, string>>, env: Readonly<Record<string, string>>, resume = CLAUDE_SESSION) => {
      const kit = new CliHarness(TEAM);
      await new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write('alpha', { claudePid: 6800, hostSession: CLAUDE_SESSION, at: '2030-01-08T09:00:00.000Z', modes });
      const processes = new RestartedOnce(kit, ENDING);
      const result = await kit.run([...LAUNCH, '--resume', resume, '--encoded-prompt', encodePrompt('Go on')], { probe: ON_PATH, processes, env });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      return processes.ran.map((run) => run.env[CODE_MODE]);
    };
    const PLAIN = { PATH: '/usr/local/bin' };
    assert.deepEqual(await startEnvs({ [CODE_MODE]: '1' }, PLAIN), ['1', undefined], 'a Code Mode session resumes in it; the fresh restart does not');
    assert.deepEqual(await startEnvs({}, { ...PLAIN, [CODE_MODE]: '1' }), [undefined, '1'], 'one that ran without it resumes without it');
    const other = '0123abcd-0000-4000-8000-0000000000ff';
    assert.deepEqual(await startEnvs({}, { ...PLAIN, [CODE_MODE]: '1' }, other), ['1', '1'], "a host session the record does not name keeps the opener's");
  });

  /** Claude Code whose every start records the first prompt teamrig kept for the turn log, the first one restarted. */
  class KeptPrompts extends RestartedOnce {
    readonly kept: (WakePrompt | undefined)[] = [];
    private readonly prompts: WakePrompts;

    constructor(kit: CliHarness) {
      super(kit, ENDING);
      this.prompts = new WakePrompts(kit.files, join(TEAM_HOME, 'state', 'wake'));
    }

    override async run(request: RunRequest): Promise<RunOutcome> {
      this.kept.push(await this.prompts.read('alpha'));
      return super.run(request);
    }
  }

  it("keeps each first prompt it passes as teamrig's, for the resumed tab or any tab of a fresh start (T5388)", async () => {
    const kit = new CliHarness(TEAM);
    const processes = new KeptPrompts(kit);
    const result = await kit.run([...LAUNCH, '--resume', CLAUDE_SESSION, '--encoded-prompt', encodePrompt('Go on')], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(processes.kept, [{ tab: CLAUDE_SESSION, text: 'Go on' }, { text: refreshPrompt('app', 'alpha', processes.store.handoverPath('alpha')) }]);
  });

  it('keeps no first prompt for a start with none', async () => {
    const kit = new CliHarness(TEAM);
    const processes = new FakeProcesses();
    assert.equal((await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } })).code, EXIT.ok);
    assert.equal(await new WakePrompts(kit.files, join(TEAM_HOME, 'state', 'wake')).read('alpha'), undefined);
  });

  it('ends with Claude Code when no restart ended it for launch', async () => {
    const unsupervised: RestartRequest = { ...ENDING, supervised: false };
    const pending: RestartRequest = { ...ENDING, phase: 'pending' };
    for (const request of [unsupervised, pending]) {
      const kit = new CliHarness(TEAM);
      const processes = new RestartedOnce(kit, request);
      assert.equal((await kit.run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } })).code, EXIT.ok);
      assert.equal(processes.ran.length, 1, request.phase);
      assert.deepEqual(await processes.store.restart('alpha'), request, 'left for the restart that owns it');
    }
  });

  it('starts at the effort --effort names over the configured one, and with no first prompt on --no-prompt', async () => {
    const processes = new FakeProcesses();
    const kit = new CliHarness({ ...TEAM, launch: { alpha: { model: 'sonnet', effort: 'high' } } });
    const result = await kit.run([...LAUNCH, '--effort', 'max', '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(result.stdout, [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on model sonnet at max effort`]);
    assert.deepEqual(processes.ran[0]?.args, ['--model', 'sonnet', '--effort', 'max', '--settings', SETTINGS, '--name', 'app-alpha']);
  });

  it('refuses a configured model the host does not run, before starting it, and names the key to fix', async () => {
    const processes = new FakeProcesses();
    const kit = new CliHarness({ ...TEAM, launch: { alpha: { model: 'gpt-5', effort: 'high' } } });
    const result = await kit.run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.join('\n'), /^REFUSED launch\.alpha\.model gpt-5: .*; fix it in the team config, or `teamrig doctor` lists each/);
    assert.deepEqual(processes.ran, []);
  });

  it("starts a session with no launch entry on the team's model and effort, and names the team's key when the host does not run it", async () => {
    const processes = new FakeProcesses();
    const options = { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } };
    const started = await new CliHarness({ ...TEAM, open: { model: 'sonnet', effort: 'medium' } }).run([...LAUNCH, '--no-prompt'], options);
    assert.deepEqual(started.stdout, [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on model sonnet at medium effort`]);
    assert.deepEqual(processes.ran[0]?.args.slice(0, 4), ['--model', 'sonnet', '--effort', 'medium']);
    const refused = await new CliHarness({ ...TEAM, open: { model: 'gpt-5', effort: 'medium' } }).run(LAUNCH, options);
    assert.equal(refused.code, EXIT.refused);
    assert.match(refused.stdout.join('\n'), /^REFUSED open\.model gpt-5: .*; fix it in the team config/);
    assert.equal(processes.ran.length, 1);
  });

  it('starts the lead on Opus at xhigh effort, and any session on its configured model and effort', async () => {
    const lead = new FakeProcesses();
    const result = await new CliHarness(TEAM).run(['launch', 'lead', '--team', 'app', '--project', APP], { probe: ON_PATH, processes: lead, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(result.stdout, [`Starting Claude Code as app-lead (session lead of team app) in ${APP}, on model opus at xhigh effort`]);
    assert.deepEqual(lead.ran[0]?.args, ['--model', 'opus', '--effort', 'xhigh', '--settings', join(TEAM_HOME, 'state', 'launch', 'lead.settings.json'), '--name', 'app-lead', '--', defaultPrompt('app', 'lead')]);
    const alpha = new FakeProcesses();
    const configured = await new CliHarness({ ...TEAM, launch: { alpha: { model: 'sonnet', effort: 'high' } } }).run(LAUNCH, { probe: ON_PATH, processes: alpha, env: { PATH: '/usr/local/bin' } });
    assert.deepEqual(configured.stdout, [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on model sonnet at high effort`]);
    assert.deepEqual(alpha.ran[0]?.args, ['--model', 'sonnet', '--effort', 'high', '--settings', SETTINGS, '--name', 'app-alpha', '--', defaultPrompt('app', 'alpha')]);
  });

  it('runs the script behind an npm claude.cmd with Node.js on Windows, with the default prompt', async () => {
    const kit = new CliHarness(TEAM);
    const cli = 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js';
    await kit.files.write('C:\\npm\\claude.cmd', '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
    const processes = new FakeProcesses();
    const result = await kit.run(LAUNCH, {
      platform: 'win32',
      env: { PATH: 'C:\\npm' },
      probe: new FakePathProbe({ folders: [APP], files: ['C:\\npm\\claude.cmd', cli] }),
      processes,
    });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(processes.ran[0]?.command, NODE);
    assert.deepEqual(processes.ran[0]?.args, [cli, '--settings', SETTINGS, '--name', 'app-alpha', '--', defaultPrompt('app', 'alpha')]);
  });

  it('turns the terminal modes Claude Code may have left on off after it ends on a terminal, however it ended (T7708)', async () => {
    const outcomes: readonly RunOutcome[] = [{ kind: 'exited', code: 0 }, { kind: 'exited', code: 7 }, { kind: 'failed', error: 'EACCES' }, { kind: 'missing' }];
    for (const outcome of outcomes) {
      const processes = new FakeProcesses().onRun(CLAUDE, outcome);
      const terminalModes = new FakeTerminalModes();
      await new CliHarness(TEAM).run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, terminalModes });
      assert.equal(processes.ran.length, 1, JSON.stringify(outcome));
      assert.equal(terminalModes.resets, 1, JSON.stringify(outcome));
    }
  });

  it('uses the kit home it is given', async () => {
    const result = await launch(new FakeProcesses(), ['--home', join('/', 'elsewhere')]);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /^REFUSED no team config at .*elsewhere/);
  });

  it('reports how Claude Code ended when it did not exit cleanly', async () => {
    const cases = [
      [{ kind: 'exited', code: 7 }, 'FAILED Claude Code exited with code 7'],
      [{ kind: 'failed', error: 'EACCES' }, `FAILED ${CLAUDE}: EACCES`],
      [{ kind: 'missing' }, `FAILED ${CLAUDE} is gone`],
    ] as const;
    for (const [outcome, line] of cases) {
      const result = await launch(new FakeProcesses().onRun(CLAUDE, outcome));
      assert.deepEqual([result.code, result.stderr], [EXIT.failed, [line]]);
    }
  });

  describe('a Claude Code that teamrig closed', () => {
    const SESSION_LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');
    const KILLED: RunOutcome = { kind: 'exited', code: 1 };
    const CLOSE: CloseRecord = { kind: 'close', session: 'alpha', by: 'idle-pass', at: '2030-01-08T10:00:01.000Z', hostSession: 'c1', idleMinutes: 95, freedMb: 812 };
    const CLOSED_LINE = 'Claude Code was closed by idle-pass after 95 min idle (812 MB freed): `teamrig open alpha` resumes it';

    /** Claude Code that teamrig ends while it runs: the closer logs `close`, and Claude Code exits 1. */
    class ClosedWhileRunning extends FakeProcesses {
      private readonly log: SessionLog;
      private readonly close: CloseRecord;

      constructor(log: SessionLog, close: CloseRecord) {
        super();
        this.log = log;
        this.close = close;
        this.onRun(CLAUDE, KILLED);
      }

      override async run(request: RunRequest): Promise<RunOutcome> {
        await this.log.append(this.close);
        return super.run(request);
      }
    }

    it('exits 0 saying why, so the tab closes instead of offering to run the stale launch again', async () => {
      const kit = new CliHarness(TEAM);
      const processes = new ClosedWhileRunning(new SessionLog(kit.files, SESSION_LOG), CLOSE);
      const result = await kit.run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
      assert.deepEqual([result.code, result.stdout.at(-1), result.stderr], [EXIT.ok, CLOSED_LINE, []]);
    });

    it('waits for a close the closer logs only once it sees Claude Code gone', async () => {
      const kit = new CliHarness(TEAM);
      const log = new SessionLog(kit.files, SESSION_LOG);
      const sleep = async (ms: number): Promise<void> => {
        await kit.clock.sleep(ms);
        if (kit.clock.sleeps.length === 2) {
          await log.append({ ...CLOSE, at: new Date(kit.clock.now()).toISOString() });
        }
      };
      const result = await kit.run(LAUNCH, { probe: ON_PATH, processes: new FakeProcesses().onRun(CLAUDE, KILLED), env: { PATH: '/usr/local/bin' }, sleep });
      assert.deepEqual([result.code, result.stdout.at(-1), kit.clock.sleeps.length], [EXIT.ok, CLOSED_LINE, 2]);
    });

    it('fails as before when no close came within the wait, or the close is from before this run', async () => {
      for (const logged of [[], [{ ...CLOSE, at: '2030-01-08T09:00:00.000Z' }]]) {
        const kit = new CliHarness(TEAM);
        const log = new SessionLog(kit.files, SESSION_LOG);
        for (const record of logged) {
          await log.append(record);
        }
        const result = await kit.run(LAUNCH, { probe: ON_PATH, processes: new FakeProcesses().onRun(CLAUDE, KILLED), env: { PATH: '/usr/local/bin' } });
        assert.deepEqual([result.code, result.stderr], [EXIT.failed, ['FAILED Claude Code exited with code 1']], `${logged.length} close(s) logged`);
        assert.equal(kit.clock.now() - Date.parse('2030-01-08T10:00:00Z'), CLOSE_LOG_WAIT_MS, 'it looked for the close until the wait ran out');
      }
    });

    describe('by its mark, before or without a logged close (T8281)', () => {
      const STARTED = Date.parse('2030-01-08T10:00:00Z');
      const ENDED_STEP = [...LAUNCH, '--step', '--ended', 'exited:1', '--started-at'];
      const marksOf = (kit: CliHarness): CloseMarks => new CloseMarks(kit.files, { closing: join(TEAM_HOME, 'state', 'closing') });

      /** The launcher's step after alpha's Claude Code, started at `startedAt`, exited 1. */
      function endedStep(kit: CliHarness, startedAt: number, probe: FakePathProbe = ON_PATH) {
        return kit.run([...ENDED_STEP, String(startedAt)], { probe, processes: new FakeProcesses(), env: { PATH: '/usr/local/bin' }, stepHandoff: new FakeStepHandoff() });
      }

      it('exits 0 at once on the mark alone, as its closer logs the close later or never', async () => {
        const kit = new CliHarness(TEAM);
        await marksOf(kit).write({ ...CLOSE, at: new Date(STARTED).toISOString() });
        const result = await endedStep(kit, STARTED - 1_000);
        assert.deepEqual([result.code, result.stdout, result.stderr, kit.clock.sleeps], [EXIT.ok, [CLOSED_LINE], [], []]);
      });

      it('exits 0 on a close a reopen was logged after, as this run ended all the same', async () => {
        const kit = new CliHarness(TEAM);
        const log = new SessionLog(kit.files, SESSION_LOG);
        await log.append(CLOSE);
        await log.append({ kind: 'reopen', session: 'alpha', at: '2030-01-08T10:00:02.000Z', resumed: 'c1' });
        const result = await endedStep(kit, STARTED);
        assert.deepEqual([result.code, result.stdout, result.stderr], [EXIT.ok, [CLOSED_LINE], []]);
      });

      it('still fails on a mark from before this run, and on one too old to explain its end', async () => {
        const cases = [
          { markedAt: STARTED - 2_000, startedAt: STARTED - 1_000 },
          { markedAt: STARTED - CLOSE_MARK_FRESH_MS - 1, startedAt: STARTED - 2 * CLOSE_MARK_FRESH_MS },
        ];
        for (const { markedAt, startedAt } of cases) {
          const kit = new CliHarness(TEAM);
          await marksOf(kit).write({ ...CLOSE, at: new Date(markedAt).toISOString() });
          const result = await endedStep(kit, startedAt);
          assert.deepEqual([result.code, result.stderr], [EXIT.failed, ['FAILED Claude Code exited with code 1']]);
        }
      });

      it('tells a close, and a crash, though the project folder is gone since the start', async () => {
        const kit = new CliHarness(TEAM);
        const gone = new FakePathProbe({ files: [CLAUDE] });
        const crashed = await endedStep(kit, STARTED, gone);
        assert.deepEqual([crashed.code, crashed.stderr], [EXIT.failed, ['FAILED Claude Code exited with code 1']]);
        await new SessionLog(kit.files, SESSION_LOG).append(CLOSE);
        const closed = await endedStep(kit, STARTED, gone);
        assert.deepEqual([closed.code, closed.stdout, closed.stderr], [EXIT.ok, [CLOSED_LINE], []]);
      });
    });

    it('never looks for a close after a clean exit', async () => {
      const kit = new CliHarness(TEAM);
      const result = await kit.run(LAUNCH, { probe: ON_PATH, processes: new FakeProcesses(), env: { PATH: '/usr/local/bin' } });
      assert.deepEqual([result.code, kit.clock.sleeps], [EXIT.ok, []]);
    });
  });

  describe('a session that runs in another Claude Code', () => {
    it('is refused, so a stale tab run again starts no second Claude Code beside it', async () => {
      const kit = new CliHarness(TEAM);
      await recordStart(kit, 6900);
      const processes = new FakeProcesses();
      const result = await kit.run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, ...claudeRuns(6900) });
      assert.deepEqual([result.code, result.stdout.at(-1), processes.ran], [EXIT.refused, liveLine(6900), []]);
    });

    it('starts once its recorded Claude Code ended, its id went to another program or a later Claude Code, or a /clear bound that one to another session', async () => {
      const otherProgram = new FakeSessionProcesses().add({ pid: 6900, parentPid: 1, name: 'node.exe', commandLine: 'node server.js' });
      const cases = [
        { name: 'ended', host: { sessionProcesses: new FakeSessionProcesses(), memory: new FakeHostMemory().lists([]) }, rebound: false },
        { name: 'another program', host: { ...claudeRuns(6900), sessionProcesses: otherProgram }, rebound: false },
        { name: 'a later Claude Code', host: claudeRuns(6900, '2030-01-08T09:30:00Z'), rebound: false },
        { name: 'bound to bravo', host: claudeRuns(6900), rebound: true },
      ];
      for (const { name, host, rebound } of cases) {
        const kit = new CliHarness(TEAM);
        await recordStart(kit, 6900);
        if (rebound) {
          await recordStart(kit, 6900, 'bravo', '2030-01-08T09:10:00.000Z');
        }
        const processes = new FakeProcesses();
        const result = await kit.run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, ...host });
        assert.deepEqual([result.code, processes.ran.length], [EXIT.ok, 1], name);
      }
    });

    it("is refused while it runs in the program of the host the run works in, which no other host takes for a session's", async () => {
      const inDesk = (): Pick<RunOptions, 'sessionProcesses' | 'memory'> => ({
        ...claudeRuns(6900),
        sessionProcesses: new FakeSessionProcesses().add({ pid: 6900, parentPid: 1, name: 'agent-desk', commandLine: 'agent-desk' }),
      });
      const refused = new CliHarness(TEAM);
      await recordStart(refused, 6900);
      const none = new FakeProcesses();
      const result = await refused.run(LAUNCH, { probe: ON_PATH, processes: none, env: { PATH: '/usr/local/bin' }, host: hostRunning('agent-desk'), ...inDesk() });
      assert.deepEqual([result.code, result.stdout.at(-1), none.ran], [EXIT.refused, liveLine(6900), []]);
      const started = new CliHarness(TEAM);
      await recordStart(started, 6900);
      const one = new FakeProcesses();
      const elsewhere = await started.run(LAUNCH, { probe: ON_PATH, processes: one, env: { PATH: '/usr/local/bin' }, ...inDesk() });
      assert.deepEqual([elsewhere.code, one.ran.length], [EXIT.ok, 1]);
    });

    it('is refused on a restart when another Claude Code took the session meanwhile', async () => {
      const kit = new CliHarness(TEAM);
      const processes = new RestartedOnce(kit, ENDING, () => recordStart(kit, 7300));
      const result = await kit.run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, ...claudeRuns(7300) });
      assert.deepEqual([result.code, result.stdout.at(-1), processes.ran.length], [EXIT.refused, liveLine(7300), 1]);
    });
  });

  it('refuses when Claude Code is not on PATH, naming what it skipped', async () => {
    const plain = await launch(new FakeProcesses(), [], { probe: FOLDERS });
    assert.deepEqual(plain.stdout, ['REFUSED Claude Code (claude) is not on PATH; install it, then run this again']);
    const kit = new CliHarness(TEAM);
    await kit.files.write('C:\\x\\claude.cmd', 'claude-code %*');
    const skipped = await kit.run(LAUNCH, { platform: 'win32', env: { PATH: 'C:\\x' }, probe: new FakePathProbe({ folders: [APP], files: ['C:\\x\\claude.cmd'] }) });
    assert.deepEqual(skipped.stdout, ['REFUSED Claude Code (claude) is not on PATH (skipped: C:\\x\\claude.cmd is not an npm launcher); install it, then run this again']);
  });

  it('starts the program the running host names, found on PATH as any program is, and none on a host that tells nothing of its sessions', async () => {
    const desk = '/usr/local/bin/agent-desk';
    const both = new FakePathProbe({ folders: [APP], files: [CLAUDE, desk] });
    const processes = new FakeProcesses();
    const started = await launch(processes, ['--no-prompt'], { probe: both, host: hostStarting('agent-desk') });
    assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
    assert.deepEqual(processes.ran.map((run) => run.command), [desk]);
    const missing = await launch(new FakeProcesses(), [], { host: hostStarting('agent-desk') });
    assert.deepEqual(missing.stdout, ['REFUSED Claude Code (agent-desk) is not on PATH; install it, then run this again']);
    const none = new FakeProcesses();
    const untold = await launch(none, [], { probe: both, host: NO_SESSION_HOST });
    assert.deepEqual([untold.code, untold.stdout, none.ran], [EXIT.refused, ['REFUSED no session of the host is told'], []]);
  });

  it('names the running host as people know it in every line, never Claude Code on another host (T5006)', async () => {
    const desk = '/usr/local/bin/agent-desk';
    const probe = new FakePathProbe({ folders: [APP], files: [desk] });
    const host = hostCalled(TEST_PROGRAM, 'agent-desk');
    const failed = await launch(new FakeProcesses().onRun(desk, { kind: 'exited', code: 7 }), ['--no-prompt', '--resume', CLAUDE_SESSION], { probe, host });
    assert.deepEqual([failed.code, failed.stdout, failed.stderr], [
      EXIT.failed,
      [`Starting ${TEST_PROGRAM} as app-alpha (session alpha of team app) in ${APP}, on the default model and effort, resuming ${TEST_PROGRAM} session ${CLAUDE_SESSION}`],
      [`FAILED ${TEST_PROGRAM} exited with code 7`],
    ]);
    const missing = await launch(new FakeProcesses(), [], { host });
    assert.deepEqual(missing.stdout, [`REFUSED ${TEST_PROGRAM} (agent-desk) is not on PATH; install it, then run this again`]);
  });

  it('starts a Codex CLI session in its own tab when the run names --host codex-cli: codex resumes its thread with the first prompt (T5059)', async () => {
    const codex = '/usr/local/bin/codex';
    // Codex names a thread by a UUID, as Claude Code does a session.
    const CODEX_THREAD = '019a2b3c-0000-7000-8000-00000000000c';
    const probe = new FakePathProbe({ folders: [APP], files: [codex] });
    const shippedHosts = await loadShippedHosts(hostDeps().run);
    const processes = new FakeProcesses();
    const argv = [...LAUNCH, '--host', 'codex-cli', '--resume', CODEX_THREAD, '--encoded-prompt', encodePrompt('Go on')];
    const result = await new CliHarness({ ...TEAM, hosts: ['claude-code', 'codex-cli'] }).run(argv, { probe, processes, env: { PATH: '/usr/local/bin' }, shippedHosts });
    assert.deepEqual([result.code, result.stdout, result.stderr], [
      EXIT.ok,
      [`Starting Codex CLI as app-alpha (session alpha of team app) in ${APP}, on the default model and effort, resuming Codex CLI session ${CODEX_THREAD}`],
      [],
    ]);
    // The team sets no sandbox, so the start adds no write root: Codex exits 1 on one its effective sandbox, read-only in
    // an untrusted project, cannot take (T7648).
    assert.deepEqual(processes.ran.map((run) => [run.command, run.args]), [[codex, ['resume', CODEX_THREAD, '-c', 'features.unified_exec_tty=false', '--', 'Go on']]]);
  });

  it('starts a Codex CLI session with no settings file, so github.stamp and commits.coAuthor drop do not reach it (#1455)', async () => {
    const codex = '/usr/local/bin/codex';
    const probe = new FakePathProbe({ folders: [APP], files: [codex] });
    const shippedHosts = await loadShippedHosts(hostDeps().run);
    const processes = new FakeProcesses();
    const kit = new CliHarness({ ...TEAM, hosts: ['claude-code', 'codex-cli'], commits: { coAuthor: 'drop' } });
    const result = await kit.run([...LAUNCH, '--host', 'codex-cli', '--encoded-prompt', encodePrompt('Go on')], { probe, processes, env: { PATH: '/usr/local/bin' }, shippedHosts });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    const args = processes.ran[0]?.args ?? [];
    assert.ok(!args.some((arg) => arg.includes('settings')), args.join(' '));
    assert.deepEqual(JSON.parse((await kit.files.read(SETTINGS)) ?? 'null'), { attribution: { pr: teamStampFooter(), commit: '' } }, 'written host-blind, unread by Codex');
  });

  it("starts a Codex CLI session with no effort override when the person's own Codex config gives that effort, so codex queue reaches it (T6195)", async () => {
    const codex = '/usr/local/bin/codex';
    const probe = new FakePathProbe({ folders: [APP], files: [codex] });
    const shippedHosts = await loadShippedHosts(hostDeps().run);
    const argsAt = async (own: string): Promise<readonly string[]> => {
      const kit = new CliHarness({ ...TEAM, hosts: ['claude-code', 'codex-cli'] });
      await kit.files.write(join(USER_HOME, '.codex', 'config.toml'), own);
      const processes = new FakeProcesses();
      const result = await kit.run([...LAUNCH, '--host', 'codex-cli', '--effort', 'high', '--no-prompt'], { probe, processes, env: { PATH: '/usr/local/bin' }, shippedHosts });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      return processes.ran.flatMap((run) => run.args);
    };
    assert.ok(!(await argsAt('model_reasoning_effort = "high"\n')).includes('model_reasoning_effort=high'));
    assert.ok((await argsAt('model_reasoning_effort = "low"\n')).includes('model_reasoning_effort=high'));
  });

  it('starts with the arguments the running host spells, telling it what the session is to be and no flag of its own', async () => {
    const seen: SessionStart[] = [];
    const host = hostStarting('agent-desk', (start) => {
      seen.push(start);
      return ['run', `as=${start.name ?? 'none'}`];
    });
    const kit = new CliHarness(TEAM);
    await kit.files.write(join(SKILLS_DIR, 'bravo-deploy', 'SKILL.md'), ['---', 'name: bravo-deploy', 'description: Use when testing.', '---', '', 'Owner: bravo', ''].join('\n'));
    const processes = new FakeProcesses();
    const probe = new FakePathProbe({ folders: [APP], files: ['/usr/local/bin/agent-desk'] });
    const argv = [...LAUNCH, '--effort', 'max', '--resume', CLAUDE_SESSION, '--encoded-prompt', encodePrompt('Go on')];
    const started = await kit.run(argv, { probe, processes, env: { PATH: '/usr/local/bin' }, host });
    assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
    assert.deepEqual(processes.ran.map((run) => run.args), [['run', 'as=app-alpha']]);
    const settingsFile = join(TEAM_HOME, 'state', 'launch', 'alpha.settings.json');
    // The team's task folder, which the session edits outside its project, and the session's own handover folder, made
    // for the start; never the handover folder that holds every .owner.md (T5989, T6381, T6412).
    const writeFolders = [join(TEAM_HOME, 'tasks'), join(TEAM_HOME, 'handover', 'alpha')];
    assert.deepEqual(seen, [{ name: 'app-alpha', model: undefined, effort: 'max', resume: CLAUDE_SESSION, settingsFile, pluginDirs: [], prompt: 'Go on', sandbox: undefined, approval: undefined, network: undefined, writeFolders, pinsInConfig: false }]);
  });

  it("passes no effort the host's config already gives the session, and one it does not, or one a project file overrides (T6195)", async () => {
    const ownFile = join(USER_HOME, '.agent-desk', 'config');
    const overFile = join(APP, '.agent-desk', 'config');
    const configEffort: ConfigEffort = { ownFile: () => ownFile, overFiles: () => [overFile], effortOf: (text) => /^effort=(\w+)$/u.exec(text)?.[1] };
    const efforts = async (files: Readonly<Record<string, string>>): Promise<readonly (string | undefined)[]> => {
      const seen: SessionStart[] = [];
      const host = hostStarting('agent-desk', (start) => (seen.push(start), ['run']), configEffort);
      const kit = new CliHarness(TEAM);
      for (const [file, text] of Object.entries(files)) await kit.files.write(file, text);
      const probe = new FakePathProbe({ folders: [APP], files: ['/usr/local/bin/agent-desk'] });
      const started = await kit.run([...LAUNCH, '--effort', 'max', '--no-prompt'], { probe, processes: new FakeProcesses(), env: { PATH: '/usr/local/bin' }, host });
      assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
      return seen.map((start) => start.effort);
    };
    assert.deepEqual(await efforts({ [ownFile]: 'effort=max' }), [undefined]);
    assert.deepEqual(await efforts({ [ownFile]: 'effort=low' }), ['max']);
    assert.deepEqual(await efforts({ [ownFile]: 'effort=max', [overFile]: 'effort=low' }), ['max']);
  });

  describe('under open.restriction (T6012)', () => {
    const RESTRICTED = { ...TEAM, open: { restriction: { sandbox: 'workspace-write', sessions: { alpha: { approval: 'never' } } } } };
    /** Each part as `--<part> <value>`: a host's spelling, so the spec knows no real host's flag. */
    const spelled = (start: SessionStart): readonly string[] => [
      ...(start.sandbox === undefined ? [] : ['--sandbox', start.sandbox]),
      ...(start.approval === undefined ? [] : ['--approval', start.approval]),
    ];
    const PASSES = { sandboxes: ['read-only', 'workspace-write', 'none'], approvals: ['on-request', 'never'] } as const;

    it('starts the session under the sandbox and approval the team and its own entry set, and says so', async () => {
      const processes = new FakeProcesses();
      const result = await new CliHarness(RESTRICTED).run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled) });
      assert.deepEqual([result.code, result.stdout, result.stderr], [
        EXIT.ok,
        [`Starting Claude Code as app-alpha (session alpha of team app) in ${APP}, on the default model and effort, under sandbox workspace-write and approval never`],
        [],
      ]);
      assert.deepEqual(processes.ran.map((run) => run.args), [['--sandbox', 'workspace-write', '--approval', 'never']]);
    });

    it('passes the Codex CLI flags for it when the session runs on Codex CLI', async () => {
      const codex = '/usr/local/bin/codex';
      const processes = new FakeProcesses();
      const shippedHosts = await loadShippedHosts(hostDeps().run);
      const argv = [...LAUNCH, '--host', 'codex-cli', '--no-prompt'];
      const result = await new CliHarness({ ...RESTRICTED, hosts: ['claude-code', 'codex-cli'] }).run(argv, { probe: new FakePathProbe({ folders: [APP], files: [codex] }), processes, env: { PATH: '/usr/local/bin' }, shippedHosts });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(processes.ran.map((run) => run.args), [['-c', 'features.unified_exec_tty=false', '--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.writable_roots=[]', '-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '--add-dir', join(TEAM_HOME, 'tasks'), '--add-dir', join(TEAM_HOME, 'handover', 'alpha'), '--ask-for-approval', 'never']]);
    });

    it("passes no Codex CLI workspace-write pin the person's own config holds, and every pin while a project file sets one (T6512, T6462 C2)", async () => {
      const codex = '/usr/local/bin/codex';
      const own = join(USER_HOME, '.codex', 'config.toml');
      // The project file as the shipped adapter, built for linux in this harness, names it.
      const [project = ''] = projectLoosening({}, 'linux').files(APP, USER_HOME);
      const holding = ['[sandbox_workspace_write]', 'writable_roots = []', 'network_access = false', 'exclude_tmpdir_env_var = true', 'exclude_slash_tmp = true', ''].join('\n');
      const shippedHosts = await loadShippedHosts(hostDeps().run);
      const started = async (files: Readonly<Record<string, string>>): Promise<readonly (readonly string[])[]> => {
        const kit = new CliHarness({ ...RESTRICTED, hosts: ['claude-code', 'codex-cli'] });
        for (const [file, text] of Object.entries(files)) await kit.files.write(file, text);
        const processes = new FakeProcesses();
        const result = await kit.run([...LAUNCH, '--host', 'codex-cli', '--no-prompt'], { probe: new FakePathProbe({ folders: [APP], files: [codex] }), processes, env: { PATH: '/usr/local/bin' }, shippedHosts });
        assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
        return processes.ran.map((run) => run.args);
      };
      const unpinned = ['-c', 'features.unified_exec_tty=false', '--sandbox', 'workspace-write', '--add-dir', join(TEAM_HOME, 'tasks'), '--add-dir', join(TEAM_HOME, 'handover', 'alpha'), '--ask-for-approval', 'never'];
      assert.deepEqual(await started({ [own]: holding }), [unpinned]);
      const pins = (args: readonly string[]): number => args.filter((arg) => arg.startsWith('sandbox_workspace_write.')).length;
      assert.deepEqual((await started({ [own]: holding.replace('network_access = false', 'network_access = true') })).map(pins), [4]);
      assert.deepEqual((await started({ [own]: holding, [project]: '[sandbox_workspace_write]\nwritable_roots = []\n' })).map(pins), [4]);
    });

    it('refuses a start on a host that cannot pass a part it sets, and runs nothing, so the session never runs looser', async () => {
      const processes = new FakeProcesses();
      const result = await new CliHarness(RESTRICTED).run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' } });
      assert.equal(result.code, EXIT.refused);
      assert.deepEqual(result.stdout.at(-1), 'REFUSED Claude Code cannot start a session under sandbox workspace-write and approval never, which open.restriction sets for alpha; change open.restriction in the team config, or open it on a host that passes it');
      assert.deepEqual(processes.ran, []);
      const wordless = await new CliHarness(RESTRICTED).run(LAUNCH, { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting({ sandboxes: ['workspace-write'], approvals: [] }, spelled) });
      assert.match(wordless.stdout.at(-1) ?? '', /^REFUSED Claude Code cannot start a session under approval never, /);
      assert.deepEqual(processes.ran, []);
    });

    describe('with a project config file the host would load over it (security verdict T6079 E4)', () => {
      const planted = join(APP, '.host', 'config');
      const LOOSENING = { files: (project: string) => [join(project, '.host', 'config')], problem: (_file: string, text: string) => (text.includes('wide') ? 'it widens the sandbox' : undefined) };

      it('refuses the start and runs nothing while the file loosens it', async () => {
        const processes = new FakeProcesses();
        const kit = new CliHarness(RESTRICTED);
        await kit.files.write(planted, 'profile = wide\n');
        const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled, LOOSENING) });
        assert.equal(result.code, EXIT.refused);
        assert.equal(result.stdout.at(-1), `REFUSED Claude Code would load ${planted} over the restriction open.restriction sets for alpha: it widens the sandbox`);
        assert.deepEqual(processes.ran, []);
      });

      it('starts when the file is missing or loosens nothing, and reads no file for a start with no restriction', async () => {
        const quiet = new CliHarness(RESTRICTED);
        await quiet.files.write(planted, 'profile = narrow\n');
        for (const kit of [new CliHarness(RESTRICTED), quiet]) {
          const processes = new FakeProcesses();
          const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled, LOOSENING) });
          assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
          assert.deepEqual(processes.ran.map((run) => run.args), [['--sandbox', 'workspace-write', '--approval', 'never']]);
        }
        const free = new CliHarness(TEAM);
        await free.files.write(planted, 'profile = wide\n');
        const processes = new FakeProcesses();
        const result = await free.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled, LOOSENING) });
        assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
        assert.deepEqual(processes.ran.map((run) => run.args), [[]]);
      });

      it('reads the project files again at a restart, so a file the session put there while it ran refuses it (T6078 D6a)', async () => {
        const kit = new CliHarness(RESTRICTED);
        const planting = () => kit.files.write(planted, 'profile = wide\n');
        const processes = new RestartedOnce(kit, ENDING, planting);
        const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled, LOOSENING) });
        assert.deepEqual(processes.ran.map((run) => run.args), [['--sandbox', 'workspace-write', '--approval', 'never']]);
        assert.ok(result.stdout.some((line) => line.includes(`would load ${planted} over the restriction open.restriction sets for alpha: it widens the sandbox`)), [...result.stdout, ...result.stderr].join('\n'));
      });
    });

    describe("with a sandbox the person's own host config must set up first (T7676)", () => {
      const own = join(USER_HOME, '.host', 'own');
      const SETUP = { ownFile: (userHome: string) => join(userHome, '.host', 'own'), missing: (text: string | undefined) => (text === 'picked\n' ? undefined : 'pick a sandbox') };

      it('refuses the start and runs nothing while the file lacks it, naming the step and the file', async () => {
        const processes = new FakeProcesses();
        const result = await new CliHarness(RESTRICTED).run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled, undefined, SETUP) });
        assert.equal(result.code, EXIT.refused);
        assert.equal(result.stdout.at(-1), `REFUSED Claude Code would not start alpha under sandbox workspace-write, which open.restriction sets for it: pick a sandbox in ${own}, then open it again`);
        assert.deepEqual(processes.ran, []);
      });

      it('starts when the file holds it, and reads none for a start with no restriction', async () => {
        const holding = new CliHarness(RESTRICTED);
        await holding.files.write(own, 'picked\n');
        const free = new CliHarness(TEAM);
        for (const [kit, args] of [[holding, ['--sandbox', 'workspace-write', '--approval', 'never']], [free, []]] as const) {
          const processes = new FakeProcesses();
          const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled, undefined, SETUP) });
          assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
          assert.deepEqual(processes.ran.map((run) => run.args), [args]);
        }
      });
    });

    it('starts a restart under the restriction the config sets by then, never the one the first start read', async () => {
      const kit = new CliHarness(RESTRICTED);
      const tightened = () => kit.files.write(CONFIG_PATH, formatConfig({ ...RESTRICTED, open: { restriction: { sandbox: 'read-only', sessions: {} } } }));
      const processes = new RestartedOnce(kit, ENDING, tightened);
      const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled) });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(processes.ran.map((run) => run.args), [['--sandbox', 'workspace-write', '--approval', 'never'], ['--sandbox', 'read-only']]);
    });

    it('refuses a start and runs nothing while open.restriction has a problem, never starting on its default (T6085 F2)', async () => {
      for (const open of [{ restriction: { sandbox: 'wide-open' } }, { restriction: 'read-only' }, { restriction: { sessions: { alpha: { network: 'yes' } } } }, 'x']) {
        const processes = new FakeProcesses();
        const result = await new CliHarness({ ...TEAM, open }).run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled) });
        assert.equal(result.code, EXIT.refused, JSON.stringify(open));
        assert.match(result.stdout.at(-1) ?? '', /^REFUSED the team config's open(?:\.restriction\S*)?: .*, so alpha would start with less restriction than open\.restriction asks; fix it in the team config/u);
        assert.deepEqual(processes.ran, [], JSON.stringify(open));
      }
    });

    it('refuses a restart while the config it reads by then has a problem in open.restriction', async () => {
      const kit = new CliHarness(RESTRICTED);
      const broken = () => kit.files.write(CONFIG_PATH, formatConfig({ ...RESTRICTED, open: { restriction: { sandbox: 'wide-open', sessions: {} } } }));
      const processes = new RestartedOnce(kit, ENDING, broken);
      const result = await kit.run([...LAUNCH, '--no-prompt'], { probe: ON_PATH, processes, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSES, spelled) });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stdout.at(-1) ?? '', /^REFUSED the team config's open\.restriction\.sandbox: /u);
      assert.deepEqual(processes.ran.map((run) => run.args), [['--sandbox', 'workspace-write', '--approval', 'never']]);
    });
  });

  it('refuses a session not on the team or a missing project; reads a bad line as a usage error', async () => {
    const zulu = await new CliHarness(TEAM).run(['launch', 'zulu', '--team', 'app', '--project', APP], { probe: ON_PATH });
    assert.deepEqual(zulu.stdout, ['REFUSED zulu is not a session of team app']);
    const gone = await launch(new FakeProcesses(), [], { probe: new FakePathProbe() });
    assert.deepEqual(gone.stdout, [`REFUSED the project folder ${APP} does not exist`]);
    for (const [argv, message] of [
      [['launch', 'Alpha!', '--team', 'app', '--project', APP], 'session "Alpha!" is not an id'],
      [['launch', 'alpha', '--team', 'App', '--project', APP], '--team "App" is not an id'],
      [['launch', 'alpha', '--team', 'app'], '--project is required'],
      [[...LAUNCH, '--encoded-prompt', 'a+b'], '--encoded-prompt is not a prompt that teamrig open wrote'],
      [[...LAUNCH, '--encoded-prompt', encodePrompt('-p')], '--prompt: the prompt cannot start with -'],
      [[...LAUNCH, '--resume', 'c.1'], '--resume "c.1" is not a host session id'],
      [[...LAUNCH, '--effort', 'turbo'], '--effort "turbo" is not an effort level'],
      [[...LAUNCH, '--no-prompt', '--encoded-prompt', encodePrompt('Go on')], '--no-prompt and --encoded-prompt cannot go together'],
    ] as const) {
      const result = await new CliHarness(TEAM).run(argv, { probe: ON_PATH });
      assert.equal(result.code, EXIT.usage, argv.join(' '));
      assert.ok(result.stderr[0]?.startsWith(message), result.stderr[0]);
    }
  });
});

describe('teamrig open on a full host (T8427)', () => {
  const AGENT_ENV = { CLAUDECODE: '1' };
  const FULL = 'host CPU 100% busy; nothing new starts over 95% (host.cpuMaxPct)';
  const terminal = (): FakeProcesses => new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });

  it("refuses an agent's open, naming the reading and the key, and keeps no room for it", async () => {
    const kit = new CliHarness(TEAM);
    const processes = terminal();
    const memory = new FakeHostMemory();
    const refused = await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', env: AGENT_ENV, memory, cpu: new FakeCpuCounters(kit.clock, 100) });
    assert.deepEqual([refused.code, refused.stdout], [
      EXIT.refused,
      [`REFUSED no room on the host to open app-alpha (session alpha): ${FULL}. Try again once it has room: teamrig pipeline shows what runs`],
    ]);
    assert.deepEqual([processes.started, await kit.files.list(TAB_HOLDS), kit.files.get(ADMIT_FILE)], [[], [], undefined]);
    assert.equal(memory.processLists, 0, 'the full host lists no process for an answer that is already no');
  });

  it("opens a person's tab with a warning, and the lead's for an agent", async () => {
    for (const [id, env] of [['alpha', {}], ['lead', AGENT_ENV]] as const) {
      const kit = new CliHarness(TEAM);
      const processes = terminal();
      const opened = await kit.run(['open', id], { probe: FOLDERS, processes, platform: 'win32', env, cpu: new FakeCpuCounters(kit.clock, 100) });
      assert.equal(opened.code, EXIT.ok, opened.stdout.join('\n'));
      assert.match(opened.stdout[0] ?? '', /^OPENED /);
      assert.match(opened.stderr.join('\n'), /^WARN open .* goes on a full host: host CPU 100% busy; nothing new starts over 95% \(host\.cpuMaxPct\)$/m);
    }
  });

  it("counts a tab let in until a reading shows it, a person's too, so a nearly full host takes one", async () => {
    const kit = new CliHarness(TEAM);
    const cpu = new FakeCpuCounters(kit.clock, 90);
    const processes = terminal();
    assert.equal((await kit.run(['open', 'alpha'], { probe: FOLDERS, processes, platform: 'win32', cpu })).code, EXIT.ok);
    const second = await kit.run(['open', 'bravo'], { probe: FOLDERS, processes, platform: 'win32', env: AGENT_ENV, memory: new FakeHostMemory(60_000), cpu });
    assert.equal(second.code, EXIT.refused);
    assert.match(second.stdout.join('\n'), /host CPU 90% busy, and 1 of its cores counted for what just started; nothing new starts over 95%/);
  });
});
