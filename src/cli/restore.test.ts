import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { encodePrompt } from '../open/prompt.ts';
import { shellCommand } from '../open/quote.ts';
import { sessionLauncherPath } from '../open/session-launcher.ts';
import type { RestoreChoice } from '../restore/countdown.ts';
import type { RestoreEntry } from '../restore/entry.ts';
import { continuePrompt, HUNG_AFTER_MS } from '../restore/plan.ts';
import { RestoreRegistry, restoreLogPath, restoreSessionsDir } from '../restore/registry.ts';
import { ROOM_POLL_MS, TAB_STAGGER_MS } from '../restore/run.ts';
import { APP, CliHarness, KIT, TEAM, TEAM_HOME, USER_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { FakePathProbe, FakeProcesses, NO_POWERSHELL } from '../testing/fake-processes.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakeStepHandoff } from '../testing/fake-step-handoff.ts';
import { FakeTerminalModes } from '../testing/fake-terminal-modes.ts';
import type { RunOutcome } from '../open/processes.ts';
import type { ConfigEffort, SessionStart } from '../ports/host/index.ts';
import { hostNaming, hostStarting, NO_SESSION_HOST, SHIPPED_HOST, SHIPPED_REPO_GLOBS, shippedHost } from '../testing/host.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { FakeCountdown, FakeShutdownLog, FakeStopWatch, quietRestore } from '../testing/fake-restore.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryPathProbe } from '../testing/memory-files.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { RESTORE_TAB_TITLE, TAB_CLOSE_DELAY_MS, TAB_SETTLE_MS } from './commands/restore.ts';
import { EXIT } from './runtime.ts';

const NODE = '/usr/bin/node';
const SCRIPT = '/opt/teamrig/dist/cli/main.js';
const HOME_ARGS = ['--home', resolve(APP, KIT)];
/** The session launcher a tab runs launch through, in the kit home's bin folder (T5757). */
const TAB_SCRIPT = sessionLauncherPath(resolve(APP, KIT));
const SHUTDOWN = Date.parse('2030-01-08T09:50:00Z');
const ALPHA = '10000000-2222-4333-8444-555555555555';
const NOTES = '20000000-2222-4333-8444-555555555555';
const LIVE = '30000000-2222-4333-8444-555555555555';
const TRANSCRIPTS = join('/', 't');
const LIVE_PID = 9100;
const REUSED_PID = 9200;

const turn = (effort: string): string => JSON.stringify({ type: 'assistant', effort, message: { model: 'claude-opus-5-5' } });
const transcriptOf = (id: string): string => join(TRANSCRIPTS, `${id}.jsonl`);

function entry(hostSession: string, createdAt: number, overrides: Partial<RestoreEntry> = {}): RestoreEntry {
  return {
    hostSession,
    projectDir: APP,
    transcriptPath: transcriptOf(hostSession),
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: undefined,
    team: undefined,
    session: undefined,
    state: 'ready',
    createdAt,
    updatedAt: SHUTDOWN - 60_000,
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
    ...overrides,
  };
}

/**
 * Team `app` with three sessions the shutdown met: alpha, which `launch` ran, idle at high effort; `notes`, outside
 * any team, mid-turn, whose pid the system gave another program since; and one whose Claude Code still runs.
 */
async function restoreKit(
  entries: readonly RestoreEntry[] = [entry(ALPHA, 1, { team: 'app', session: 'alpha' }), entry(NOTES, 2, { state: 'working', pid: REUSED_PID }), entry(LIVE, 3, { pid: LIVE_PID })],
  config: JsonRecord = { ...TEAM, ...CEILING_OFF },
): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(transcriptOf(ALPHA), `${turn('high')}\n`);
  await kit.files.write(transcriptOf(NOTES), `${JSON.stringify({ type: 'custom-title', customTitle: 'notes', sessionId: NOTES })}\n`);
  await kit.files.write(transcriptOf(LIVE), `${turn('low')}\n`);
  const registry = new RestoreRegistry(kit.files, restoreSessionsDir(KIT));
  for (const recorded of entries) {
    await registry.write(recorded);
  }
  return kit;
}

/** Free memory with room for every tab the tests reopen, each held while it loads. */
const ROOMY_MB = 20_000;
const TAB_HOLDS = join(KIT, 'host.lock.tabs');
/** The specs of a restore's waits run with the CPU's ceiling off, whose first read takes two seconds of the clock. */
const CEILING_OFF = { host: { cpuMaxPct: 100 } };

function machine(
  kit: CliHarness,
  processes: FakeProcesses,
  choice: RestoreChoice = 'go',
  memory: FakeHostMemory = new FakeHostMemory(ROOMY_MB),
): RunOptions & { readonly countdown: FakeCountdown; readonly sessionProcesses: FakeSessionProcesses } {
  const countdown = new FakeCountdown(choice);
  // No Windows PowerShell on this machine: the restored tabs, which keep the focus (T2510), start plainly, args seen.
  processes.onRun('powershell.exe', NO_POWERSHELL);
  const sessionProcesses = new FakeSessionProcesses()
    .add({ pid: LIVE_PID, parentPid: 1, name: 'claude.exe', commandLine: 'claude' })
    .add({ pid: REUSED_PID, parentPid: 1, name: 'notepad.exe', commandLine: 'notepad.exe' });
  return { platform: 'win32', processes, memory, probe: new MemoryPathProbe(kit.files), sessionProcesses, restore: { ...quietRestore(), shutdowns: new FakeShutdownLog({ start: SHUTDOWN, end: SHUTDOWN + 60_000 }), countdown, stops: new FakeStopWatch() }, countdown };
}

function windowsTab(title: string, folder: string, argv: readonly string[]): string[] {
  return ['-w', '0', 'new-tab', '--title', title, '-d', folder, '--', ...argv];
}

const ALPHA_LAUNCH = [NODE, TAB_SCRIPT, 'launch', 'alpha', '--team', 'app', '--project', APP, ...HOME_ARGS, '--resume', ALPHA, '--effort', 'high', '--no-prompt'];
const NOTES_RESUME = [NODE, TAB_SCRIPT, 'restore', 'resume', NOTES, '--project', APP, ...HOME_ARGS, '--encoded-prompt', encodePrompt(continuePrompt({ cause: 'shutdown', apiError: undefined }, { background: 0, crons: 0, wake: false }, undefined))];

async function logOf(kit: CliHarness): Promise<string> {
  return (await kit.files.read(restoreLogPath(KIT))) ?? '';
}

function okResult(result: CliResult): void {
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
}

describe('teamrig restore', () => {
  it('shows what a restore would do with each session, a reused pid not taken for Claude Code, and changes nothing', async () => {
    const kit = await restoreKit();
    const result = await kit.run(['restore'], machine(kit, new FakeProcesses()));
    assert.deepEqual(result, {
      code: EXIT.ok,
      stdout: [
        `RESTORE  ${ALPHA}  app-alpha  killed without exiting; idle; effort high (last run)  ${APP}`,
        `RESTORE  ${NOTES}  notes  killed without exiting; continue: mid-turn; effort default  ${APP}`,
        `KEEP     ${LIVE}  still running  ${APP}`,
      ],
      stderr: [],
    });
    assert.equal((await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).list()).length, 3);
    assert.equal(await logOf(kit), '');
  });

  it("leaves a team's session closed while its newest session-log record is teamrig's close, and restores it once reopened (#767)", async () => {
    const kit = await restoreKit();
    const log = join(TEAM_HOME, 'state', 'session-log.jsonl');
    const close = { v: 1, kind: 'close', session: 'alpha', by: 'idle-pass', at: '2030-01-08T09:00:00.000Z', claudeSession: ALPHA, idleMinutes: 90, freedMb: 400 };
    await kit.files.write(log, `${JSON.stringify(close)}\n`);
    const closed = await kit.run(['restore'], machine(kit, new FakeProcesses()));
    assert.deepEqual(closed.stdout, [
      `RESTORE  ${NOTES}  notes  killed without exiting; continue: mid-turn; effort default  ${APP}`,
      `KEEP     ${LIVE}  still running  ${APP}`,
      `DISCARD  ${ALPHA}  closed by teamrig  ${APP}`,
    ]);
    await kit.files.append(log, `${JSON.stringify({ v: 1, kind: 'reopen', session: 'alpha', at: '2030-01-08T09:30:00.000Z' })}\n`);
    const reopened = await kit.run(['restore'], machine(kit, new FakeProcesses()));
    assert.ok(reopened.stdout.includes(`RESTORE  ${ALPHA}  app-alpha  killed without exiting; idle; effort high (last run)  ${APP}`), reopened.stdout.join('\n'));
  });

  it('shows a team session coming back on the effort its config sets, not the level it last ran at (T2440)', async () => {
    const kit = await restoreKit(undefined, { ...TEAM, launch: { alpha: { effort: 'medium' } } });
    const result = await kit.run(['restore'], machine(kit, new FakeProcesses()));
    okResult(result);
    assert.equal(result.stdout[0], `RESTORE  ${ALPHA}  app-alpha  killed without exiting; idle; effort medium (config)  ${APP}`);
  });

  it("keeps a session with no effort of its own on the level it last ran at, over the team's default", async () => {
    const kit = await restoreKit(undefined, { ...TEAM, open: { effort: 'medium' } });
    const result = await kit.run(['restore'], machine(kit, new FakeProcesses()));
    okResult(result);
    assert.equal(result.stdout[0], `RESTORE  ${ALPHA}  app-alpha  killed without exiting; idle; effort high (last run)  ${APP}`);
  });
});

describe('teamrig restore check', () => {
  const RUN = [NODE, SCRIPT, 'restore', 'run', '--since', '2030-01-08T10:00:00.000Z', '--tab', ...HOME_ARGS];

  it('opens a tab that runs the restore for the sessions the shutdown killed', async () => {
    const kit = await restoreKit();
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['restore', 'check'], machine(kit, processes));
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['OPENED the restore of 2 AI CLI sessions in a new Windows Terminal tab'], stderr: [] });
    assert.deepEqual(processes.started[0]?.args, windowsTab(RESTORE_TAB_TITLE, USER_HOME, RUN));
    assert.deepEqual(processes.keptFocus, ['wt.exe'], 'the restore tab opened at login never takes the focus (T2510)');
    assert.equal(await logOf(kit), [
      '2030-01-08T10:00:00.000Z check: started',
      '2030-01-08T10:00:00.000Z check: 2 to restore, 1 kept, 0 closed, 0 hung',
      '2030-01-08T10:00:00.000Z check: opened the restore tab; windows-terminal opened it',
      '',
    ].join('\n'));
  });

  it('prints the command to run, and exits 3, when no terminal opens', async () => {
    const kit = await restoreKit();
    const result = await kit.run(['restore', 'check'], machine(kit, new FakeProcesses()));
    assert.equal(result.code, EXIT.printed);
    assert.deepEqual(result.stdout, ['MANUAL no terminal opened (windows-terminal: Windows Terminal is not installed); open a new terminal and run this in PowerShell:', shellCommand('win32', USER_HOME, RUN)]);
  });

  it('logs that it started before a bad flag stops it (T1705)', async () => {
    const kit = await restoreKit();
    const result = await kit.run(['restore', 'check', '--terminal', 'nope'], machine(kit, new FakeProcesses()));
    assert.equal(result.code, EXIT.usage);
    assert.equal(await logOf(kit), '2030-01-08T10:00:00.000Z check: started\n');
  });

  it('opens nothing when no session needs a restore', async () => {
    const kit = await restoreKit([entry(LIVE, 3, { pid: LIVE_PID })]);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['restore', 'check'], machine(kit, processes));
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['No AI CLI sessions to restore.'], stderr: [] });
    assert.deepEqual(processes.started, []);
  });

  it('reopens no live tab the system would not describe, as on a host at full CPU (T3496)', async () => {
    const kit = await restoreKit([entry(LIVE, 3, { pid: LIVE_PID })]);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const options = machine(kit, processes);
    options.sessionProcesses.failLookups(1);
    const result = await kit.run(['restore', 'check'], options);
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['No AI CLI sessions to restore.'], stderr: [] });
    assert.deepEqual(processes.started, []);
  });
});

describe('teamrig restore run', () => {
  it('with k ends the Claude Code of a live tab hung mid-turn for 3 h at once, then resumes it (T1744)', async () => {
    const kit = await restoreKit();
    kit.clock.advance(HUNG_AFTER_MS);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const options = machine(kit, processes, 'kill');
    const result = await kit.run(['restore', 'run'], options);
    okResult(result);
    assert.ok(result.stdout.includes('Still running but hung mid-turn (1), ended and reopened only with [k]:'), result.stdout.join('\n'));
    assert.deepEqual(options.sessionProcesses.ends, [{ pid: LIVE_PID, how: 'force' }]);
    assert.equal(processes.started.length, 3);
    assert.match(await logOf(kit), new RegExp(`run: ended hung ${LIVE} \\(ended\\)\n`));
  });

  it('with k ends no hung tab the system would not describe, as on a host at full CPU (T3496)', async () => {
    const kit = await restoreKit();
    kit.clock.advance(HUNG_AFTER_MS);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const options = machine(kit, processes, 'kill');
    options.sessionProcesses.failLookups(Number.MAX_SAFE_INTEGER);
    await kit.run(['restore', 'run'], options);
    assert.deepEqual(options.sessionProcesses.ends, []);
    assert.match(await logOf(kit), new RegExp(`run: failed ${LIVE} \\(could not end its hung process: the system would not describe process ${LIVE_PID}, so it is not ended\\)\n`));
  });

  it('reopens a launched team session through launch and any other through restore resume, each at its last effort', async () => {
    const kit = await restoreKit();
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const options = machine(kit, processes);
    const result = await kit.run(['restore', 'run'], options);
    okResult(result);
    assert.deepEqual(options.countdown.counted, [60]);
    assert.deepEqual(
      processes.started.map((request) => request.args),
      [windowsTab('[app] alpha', APP, ALPHA_LAUNCH), windowsTab('notes', APP, NOTES_RESUME)],
    );
    assert.deepEqual(processes.keptFocus, ['wt.exe', 'wt.exe'], 'restored tabs never take the focus (T2510)');
    assert.deepEqual(kit.clock.sleeps, [TAB_STAGGER_MS]);
    assert.ok(result.stdout.includes('Opened app-alpha (idle)'));
    assert.ok(result.stdout.includes('Opened notes (continue: mid-turn)'));
    assert.equal((await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).read(ALPHA))?.restoreAttempts, 1);
    assert.match(await logOf(kit), new RegExp(`run: opened ${ALPHA} \\(idle\\) at effort high \\(last run\\); windows-terminal opened it\n`));
    assert.doesNotMatch(await logOf(kit), /tab opened/, 'a run by hand is not in its tab');
  });

  it('reopens each session in the host it ran in, its launch and resume lines naming it (T5059)', async () => {
    const codex = { host: 'codex-cli' };
    const kit = await restoreKit([entry(ALPHA, 1, { team: 'app', session: 'alpha', ...codex }), entry(NOTES, 2, { state: 'working', pid: REUSED_PID, ...codex })]);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    // A codex-cli stand-in whose transcripts read like the shipped host's, so each session is judged and reopened.
    const shippedHosts = { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST, SHIPPED_REPO_GLOBS), 'codex-cli': shippedHost(SHIPPED_HOST, [], 'Codex CLI') };
    okResult(await kit.run(['restore', 'run'], { ...machine(kit, processes), shippedHosts }));
    const hosted = (argv: readonly string[]): string[] => {
      const at = argv.indexOf('--project') + 2 + HOME_ARGS.length;
      return [...argv.slice(0, at), '--host', 'codex-cli', ...argv.slice(at)];
    };
    assert.deepEqual(
      processes.started.map((request) => request.args),
      [windowsTab('[app] alpha', APP, hosted(ALPHA_LAUNCH)), windowsTab('notes', APP, hosted(NOTES_RESUME))],
    );
  });

  it("keeps, never reopens, a session whose host's transcripts teamrig does not read, and reopens the rest (T6195)", async () => {
    const kit = await restoreKit([entry(ALPHA, 1, { team: 'app', session: 'alpha', host: 'codex-cli' }), entry(NOTES, 2, { state: 'working', pid: REUSED_PID })]);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    okResult(await kit.run(['restore', 'run'], machine(kit, processes)));
    assert.deepEqual(
      processes.started.map((request) => request.args),
      [windowsTab('notes', APP, NOTES_RESUME)],
    );
    assert.ok(await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).read(ALPHA), 'the kept entry stays for a restore that reads its host');
  });

  it("finds a session's transcript through its host's transcript files once the stored path is stale, a renamed project's (T6195)", async () => {
    const kit = await restoreKit([entry(NOTES, 2, { state: 'working', pid: REUSED_PID, transcriptPath: join('/', 'gone', `${NOTES}.jsonl`) })]);
    const moved = join(USER_HOME, '.claude', 'projects', 'C--work-renamed', `${NOTES}.jsonl`);
    const titled = `${JSON.stringify({ type: 'custom-title', customTitle: 'renamed notes', sessionId: NOTES })}\n`;
    await kit.files.write(moved, titled);
    const result = await kit.run(['restore'], { ...machine(kit, new FakeProcesses()), transcripts: new MemoryTranscripts({ [moved]: titled }) });
    okResult(result);
    assert.deepEqual(result.stdout, [`RESTORE  ${NOTES}  renamed notes  killed without exiting; continue: mid-turn; effort default  ${APP}`]);
  });

  it('reopens a tab opened by hand through restore resume after a session read its inbox there, as a tab of no launch (#820)', async () => {
    const kit = await restoreKit([]);
    okResult(await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: NOTES } }));
    const stop = JSON.stringify({ hook_event_name: 'Stop', session_id: NOTES, cwd: APP, transcript_path: transcriptOf(NOTES), stop_hook_active: false });
    okResult(await kit.run(['hook', 'restore-track'], { stdin: stop, env: { CLAUDE_PROJECT_DIR: APP, CLAUDE_CODE_ENTRYPOINT: 'cli' } }));
    // As the shutdown left it: its last event before the shutdown, its Claude Code gone.
    const registry = new RestoreRegistry(kit.files, restoreSessionsDir(KIT));
    const tracked = await registry.read(NOTES);
    assert.ok(tracked !== undefined, 'the hook wrote its entry');
    await registry.write({ ...tracked, pid: undefined, updatedAt: SHUTDOWN - 60_000 });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    okResult(await kit.run(['restore', 'run'], machine(kit, processes)));
    const [args = []] = processes.started.map((request) => request.args);
    assert.deepEqual(args.slice(args.indexOf(TAB_SCRIPT) + 1, args.indexOf(TAB_SCRIPT) + 3), ['restore', 'resume'], args.join(' '));
    assert.ok(!args.includes('launch'), args.join(' '));
  });

  it('reopens a team session on the effort its config sets after a config change, so the restore never brings back the old level (T2440)', async () => {
    const kit = await restoreKit(undefined, { ...TEAM, launch: { alpha: { effort: 'medium' } } });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    okResult(await kit.run(['restore', 'run'], machine(kit, processes)));
    const medium = ALPHA_LAUNCH.map((arg) => (arg === 'high' ? 'medium' : arg));
    assert.deepEqual(
      processes.started.map((request) => request.args),
      [windowsTab('[app] alpha', APP, medium), windowsTab('notes', APP, NOTES_RESUME)],
    );
    assert.match(await logOf(kit), new RegExp(`run: opened ${ALPHA} \\(idle\\) at effort medium \\(config\\); windows-terminal opened it\n`));
  });

  it("reopens a team's session in the team's own Windows Terminal window when open.teamWindow is on, and one outside any team as before (T1427)", async () => {
    const kit = await restoreKit(undefined, { ...TEAM, open: { teamWindow: true } });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    okResult(await kit.run(['restore', 'run'], machine(kit, processes)));
    assert.deepEqual(
      processes.started.map((request) => request.args.slice(0, 2)),
      [
        ['-w', 'teamrig-app'],
        ['-w', '0'],
      ],
    );
  });

  it("reopens a team's session in the profile open.tabProfile names, and one outside any team in the default (T7481)", async () => {
    const kit = await restoreKit(undefined, { ...TEAM, open: { tabProfile: { 'windows-terminal': 'Windows PowerShell' } } });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    okResult(await kit.run(['restore', 'run'], machine(kit, processes)));
    assert.deepEqual(
      processes.started.map((request) => request.args[3]),
      ['--profile', '--title'],
    );
    assert.equal(processes.started[0]?.args[4], 'Windows PowerShell');
  });

  it("reopens a team's session under the shell open.tabShell names, and one outside any team with its AI CLI alone (T7481)", async () => {
    const kit = await restoreKit(undefined, { ...TEAM, open: { tabShell: { 'windows-terminal': 'powershell' } } });
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    okResult(await kit.run(['restore', 'run'], machine(kit, processes)));
    const commandOf = (args: readonly string[]): string | undefined => args[args.indexOf('--') + 1];
    assert.deepEqual(
      processes.started.map((request) => commandOf(request.args) === 'powershell'),
      [true, false],
    );
  });

  it('in its own tab, stays a moment once all are open and longer, exiting 1, when one did not open', async () => {
    const opened = await restoreKit();
    okResult(await opened.run(['restore', 'run', '--tab'], machine(opened, new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' }))));
    assert.deepEqual(opened.clock.sleeps, [TAB_STAGGER_MS, TAB_SETTLE_MS]);
    assert.match(await logOf(opened), /^\S+ run: tab opened\n\S+ run: started, 2 to reopen\n/);
    const failed = await restoreKit();
    const result = await failed.run(['restore', 'run', '--tab'], machine(failed, new FakeProcesses()));
    assert.equal(result.code, EXIT.failed);
    assert.ok(result.stdout.includes(`FAILED to reopen app-alpha: no terminal opened (windows-terminal: Windows Terminal is not installed); run: ${shellCommand('win32', APP, ALPHA_LAUNCH)}`));
    assert.equal(result.stdout.at(-1), `This tab closes in ${TAB_CLOSE_DELAY_MS / 1_000} s.`);
    assert.deepEqual(failed.clock.sleeps, [TAB_CLOSE_DELAY_MS]);
    assert.equal((await new RestoreRegistry(failed.files, restoreSessionsDir(KIT)).read(ALPHA))?.restoreAttempts, 0);
  });

  it('reopens the lead whatever the room and holds back a session the host has no room for, its tab never opened (T2283)', async () => {
    const LEAD = '40000000-2222-4333-8444-555555555555';
    const kit = await restoreKit([entry(LEAD, 1, { team: 'app', session: 'lead' }), entry(ALPHA, 2, { team: 'app', session: 'alpha' })]);
    await kit.files.write(transcriptOf(LEAD), `${turn('high')}\n`);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['restore', 'run'], machine(kit, processes, 'go', new FakeHostMemory(5000)));
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(
      processes.started.map((request) => request.args[4]),
      ['[app] lead'],
    );
    // The lead's tab is held while it loads, so alpha's first look counts it.
    const noRoom =
      'no room on the host to reopen app-alpha, counted at 1200 MB resident and 1200 MB committed: 5000 MB free, 1200 MB of it held for 1 tab still ' +
      'loading, under the 6144 MB a new tab keeps free (delivery.queue.memoryFloorMb + heavyReserveMb, while open.headroom.floorMb is unset) plus 1200 MB ' +
      'for it (the owner may keep less free, in their own terminal: teamrig config set open.headroom.floorMb <MB> --yes). Close a session first: teamrig sessions lists what each one holds';
    assert.ok(result.stdout.includes(`Waiting up to 5 min for room to reopen app-alpha: ${noRoom}`), result.stdout.join('\n'));
    assert.ok(result.stdout.some((line) => line.startsWith('HELD app-alpha: no room on the host to reopen app-alpha')), result.stdout.join('\n'));
    assert.equal((await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).read(ALPHA))?.restoreAttempts, 0);
    assert.deepEqual(await kit.files.list(TAB_HOLDS), [], 'alpha was never held, and the lead has loaded');
  });

  it("counts a reopened tab's room while it loads, so the next waits until it has loaded, then opens (T2283)", async () => {
    const kit = await restoreKit();
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    okResult(await kit.run(['restore', 'run'], machine(kit, processes, 'go', new FakeHostMemory(8000))));
    assert.deepEqual(
      processes.started.map((request) => request.args[4]),
      ['[app] alpha', 'notes'],
    );
    // alpha's hold runs out 5 min after it opened; notes, first refused 4 s after, looks again every 15 s until then.
    assert.deepEqual(kit.clock.sleeps, [TAB_STAGGER_MS, ...Array<number>(20).fill(ROOM_POLL_MS)]);
  });

  it('drops the hold of a restored tab that did not open, so its room is free again at once (T2283)', async () => {
    const kit = await restoreKit();
    const result = await kit.run(['restore', 'run'], machine(kit, new FakeProcesses(), 'go', new FakeHostMemory(8000)));
    assert.equal(result.code, EXIT.failed);
    assert.ok(result.stdout.some((line) => line.startsWith('FAILED to reopen notes: no terminal opened')), result.stdout.join('\n'));
    assert.deepEqual(kit.clock.sleeps, [], 'notes found the room alpha was held at free again');
  });

  it('opens the lead on a full CPU and holds the other tabs back, saying why (T8427)', async () => {
    const LEAD = '40000000-2222-4333-8444-555555555555';
    const kit = await restoreKit([entry(LEAD, 1, { team: 'app', session: 'lead' }), entry(ALPHA, 2, { team: 'app', session: 'alpha' })], TEAM);
    await kit.files.write(transcriptOf(LEAD), `${turn('high')}\n`);
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['restore', 'run'], { ...machine(kit, processes), cpu: new FakeCpuCounters(kit.clock, 100) });
    assert.deepEqual(
      processes.started.map((request) => request.args[4]),
      ['[app] lead'],
    );
    assert.ok(result.stdout.some((line) => line.startsWith('HELD app-alpha: no room on the host to reopen app-alpha: host CPU 100% busy')), result.stdout.join('\n'));
  });

  it('leaves alone the sessions active since --since, and refuses a --since that is not a time', async () => {
    const kit = await restoreKit();
    const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(['restore', 'run', '--since', '2030-01-08T09:00:00Z'], machine(kit, processes));
    assert.deepEqual(result.stdout, ['No AI CLI sessions to restore.']);
    assert.deepEqual(processes.started, []);
    assert.equal((await kit.run(['restore', 'run', '--since', 'soon'], machine(kit, processes))).code, EXIT.usage);
  });
});

describe('teamrig restore resume', () => {
  const CLAUDE = '/usr/local/bin/claude';
  const ON_PATH = new FakePathProbe({ folders: [APP], files: [CLAUDE] });
  const OPENER_ENV = { PATH: '/usr/local/bin', TEAMRIG_SESSION: 'lead', TEAMRIG_TEAM: 'app', TEAMRIG_LAUNCHED: 'lead', CLAUDECODE: '1' };

  it('resumes the session in its folder at its effort with its prompt, as none of the opener sessions', async () => {
    const processes = new FakeProcesses();
    const result = await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP, '--effort', 'high', '--encoded-prompt', encodePrompt('Go on')], { probe: ON_PATH, processes, env: OPENER_ENV });
    assert.deepEqual(result, { code: EXIT.ok, stdout: [`Resuming Claude Code session ${NOTES} in ${APP} at high effort`], stderr: [] });
    assert.deepEqual(processes.ran, [{ command: CLAUDE, args: ['--effort', 'high', '--resume', NOTES, '--', 'Go on'], cwd: APP, env: { TEAMRIG_HOME: KIT, PATH: '/usr/local/bin' } }]);
  });

  it('turns the terminal modes the resumed session may have left on off after it ends, killed or failed too (T7708)', async () => {
    const outcomes: readonly RunOutcome[] = [{ kind: 'exited', code: 0 }, { kind: 'exited', code: 137 }, { kind: 'failed', error: 'EACCES' }];
    for (const outcome of outcomes) {
      const processes = new FakeProcesses().onRun(CLAUDE, outcome);
      const terminalModes = new FakeTerminalModes();
      await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP], { probe: ON_PATH, processes, env: OPENER_ENV, terminalModes });
      assert.equal(processes.ran.length, 1, JSON.stringify(outcome));
      assert.equal(terminalModes.resets, 1, JSON.stringify(outcome));
    }
  });

  it('resumes with the arguments the running host spells, telling it the session, effort and prompt and no flag of its own', async () => {
    const seen: SessionStart[] = [];
    const host = hostStarting('agent-desk', (start) => {
      seen.push(start);
      return ['continue', start.resume ?? 'none'];
    });
    const processes = new FakeProcesses();
    const probe = new FakePathProbe({ folders: [APP], files: ['/usr/local/bin/agent-desk'] });
    okResult(await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP, '--effort', 'high', '--encoded-prompt', encodePrompt('Go on')], { probe, processes, env: OPENER_ENV, host }));
    assert.deepEqual(processes.ran.map((run) => run.args), [['continue', NOTES]]);
    // A session outside any team has no open.restriction: the host keeps its own sandbox and approval.
    assert.deepEqual(seen, [{ name: undefined, model: undefined, effort: 'high', resume: NOTES, settingsFile: undefined, pluginDirs: [], prompt: 'Go on', sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [] }]);
  });

  it("passes no effort the host's config already gives the session, and one it does not (T6195)", async () => {
    const ownFile = join(USER_HOME, '.agent-desk', 'config');
    const configEffort: ConfigEffort = { ownFile: () => ownFile, overFiles: () => [], effortOf: (text) => /^effort=(\w+)$/u.exec(text)?.[1] };
    const efforts = async (own: string): Promise<readonly (string | undefined)[]> => {
      const seen: SessionStart[] = [];
      const host = hostStarting('agent-desk', (start) => (seen.push(start), ['continue']), configEffort);
      const kit = new CliHarness(TEAM);
      await kit.files.write(ownFile, own);
      const probe = new FakePathProbe({ folders: [APP], files: ['/usr/local/bin/agent-desk'] });
      okResult(await kit.run(['restore', 'resume', NOTES, '--project', APP, '--effort', 'high'], { probe, processes: new FakeProcesses(), env: OPENER_ENV, host }));
      return seen.map((start) => start.effort);
    };
    assert.deepEqual(await efforts('effort=high'), [undefined]);
    assert.deepEqual(await efforts('effort=low'), ['high']);
  });

  it("resumes with no session variable of any host: the shipped host's and those the running host names", async () => {
    const processes = new FakeProcesses();
    const host = hostNaming({ marks: ['AGENT_RUN'], identity: ['AGENT_SESSION'] }, {}, { session: ['AGENT_SOCKET'], parked: [], login: [] });
    const env = { ...OPENER_ENV, CLAUDE_CODE_MESSAGING_TOKEN: 't', AGENT_RUN: '1', AGENT_SESSION: 'abc', AGENT_SOCKET: '/run/agent', AGENT_EFFORT: 'high' };
    okResult(await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP], { probe: ON_PATH, processes, env, host }));
    assert.deepEqual(processes.ran.map((run) => run.env), [{ TEAMRIG_HOME: KIT, PATH: '/usr/local/bin', AGENT_EFFORT: 'high' }]);
  });

  it("resumes in the host modes the session ran in, whatever the opener's, and in the opener's when none are kept (T6048)", async () => {
    const CODE_MODE = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
    const resumedEnv = async (modes: RestoreEntry['modes'], env: Readonly<Record<string, string>>) => {
      const kit = await restoreKit(modes === undefined ? [] : [entry(NOTES, 2, { modes })]);
      const processes = new FakeProcesses();
      okResult(await kit.run(['restore', 'resume', NOTES, '--project', APP], { probe: ON_PATH, processes, env }));
      return processes.ran[0]?.env[CODE_MODE];
    };
    assert.equal(await resumedEnv({ [CODE_MODE]: '1' }, OPENER_ENV), '1', 'a Code Mode session resumes in it');
    assert.equal(await resumedEnv({}, { ...OPENER_ENV, [CODE_MODE]: '1' }), undefined, 'one that ran without it resumes without it');
    assert.equal(await resumedEnv(undefined, { ...OPENER_ENV, [CODE_MODE]: '1' }), '1', "an entry keeping none leaves the opener's");
  });

  it('resumes idle on the kit home it is given', async () => {
    const processes = new FakeProcesses();
    okResult(await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP, '--home', '/other/kit'], { probe: ON_PATH, processes, env: OPENER_ENV }));
    assert.deepEqual(processes.ran[0]?.args, ['--resume', NOTES]);
    assert.equal(processes.ran[0]?.env['TEAMRIG_HOME'], '/other/kit');
  });

  it("resumes without the opener's plugin bin folders on PATH", async () => {
    const processes = new FakeProcesses();
    const env = { ...OPENER_ENV, PATH: '/home/me/.claude/plugins/cache/teamrig/teamrig/0.75.0/bin:/usr/local/bin' };
    okResult(await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP], { probe: ON_PATH, processes, env }));
    assert.equal(processes.ran[0]?.env['PATH'], '/usr/local/bin');
  });

  it('resumes in the program the running host names, and runs none on a host that tells nothing of its sessions', async () => {
    const desk = '/usr/local/bin/agent-desk';
    const both = new FakePathProbe({ folders: [APP], files: [CLAUDE, desk] });
    const processes = new FakeProcesses();
    okResult(await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP], { probe: both, processes, env: OPENER_ENV, host: hostStarting('agent-desk') }));
    assert.deepEqual(processes.ran.map((run) => run.command), [desk]);
    const none = new FakeProcesses();
    const untold = await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP], { probe: both, processes: none, env: OPENER_ENV, host: NO_SESSION_HOST });
    assert.deepEqual([untold.code, untold.stdout, none.ran], [EXIT.refused, ['REFUSED no session of the host is told'], []]);
  });

  it('refuses a folder that is gone and anything but a host session id', async () => {
    const kit = new CliHarness(TEAM);
    assert.equal((await kit.run(['restore', 'resume', NOTES, '--project', '/gone'], { probe: ON_PATH })).code, EXIT.refused);
    assert.equal((await kit.run(['restore', 'resume', 'not.an.id', '--project', APP], { probe: ON_PATH })).code, EXIT.usage);
  });

  it('with --step hands the session launcher the resume to run and runs nothing itself, so the CLI does not stay in the tab (T5759)', async () => {
    const processes = new FakeProcesses();
    const stepHandoff = new FakeStepHandoff();
    const result = await new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP, '--effort', 'high', '--step'], { probe: ON_PATH, processes, env: OPENER_ENV, stepHandoff });
    assert.deepEqual(result, { code: EXIT.ok, stdout: [`Resuming Claude Code session ${NOTES} in ${APP} at high effort`], stderr: [] });
    assert.deepEqual(stepHandoff.given, [{ command: CLAUDE, args: ['--effort', 'high', '--resume', NOTES], cwd: APP, env: { TEAMRIG_HOME: KIT, PATH: '/usr/local/bin' } }]);
    assert.deepEqual(processes.ran, []);
  });

  it('with --ended ends the tab on the program exit, never resuming it again, as a session outside a team has no restart', async () => {
    const stepHandoff = new FakeStepHandoff();
    const resume = (ended: string): Promise<CliResult> =>
      new CliHarness(TEAM).run(['restore', 'resume', NOTES, '--project', APP, '--step', '--ended', ended, '--started-at', '0'], { probe: ON_PATH, processes: new FakeProcesses(), env: OPENER_ENV, stepHandoff });
    assert.deepEqual(await resume('exited:0'), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual((await resume('exited:3')).code, EXIT.failed);
    assert.deepEqual(stepHandoff.given, []);
  });

  it('refuses a --step no session launcher started, and reads --ended without --step as a usage error', async () => {
    const kit = new CliHarness(TEAM);
    const none = await kit.run(['restore', 'resume', NOTES, '--project', APP, '--step'], { probe: ON_PATH, processes: new FakeProcesses(), env: OPENER_ENV, stepHandoff: new FakeStepHandoff({ kind: 'none' }) });
    assert.deepEqual([none.code, none.stdout.at(-1)], [EXIT.refused, `REFUSED restore resume --step runs only under the session launcher; run teamrig restore resume ${NOTES} --project ${APP}`]);
    const bare = await kit.run(['restore', 'resume', NOTES, '--project', APP, '--ended', 'exited:0', '--started-at', '0'], { probe: ON_PATH, processes: new FakeProcesses(), env: OPENER_ENV });
    assert.equal(bare.code, EXIT.usage);
  });
});
