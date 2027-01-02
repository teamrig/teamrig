import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { projectTranscriptPath } from '../adapters/hosts/claude-code/transcript-layout.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { MeetingSchedule, type ScheduledMeeting } from '../meeting/schedule.ts';
import type { ProcessInfo } from '../open/session-processes.ts';
import { keepShellArgv } from '../open/tab-shell.ts';
import { bareHost } from '../testing/bare-host.ts';
import type { RestoreEntry } from '../restore/entry.ts';
import { RefreshStore } from '../refresh/store.ts';
import { RestoreRegistry, restoreSessionsDir } from '../restore/registry.ts';
import { SessionLog } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { TabHolds } from '../sessions/tab-holds.ts';
import { TabNeedStore } from '../tabs/need.ts';
import { HOLDING_BUDGET, holdAlpha } from '../testing/budget-hold.ts';
import { APP, CLAUDE_SESSION, CliHarness, KIT, TEAM, TEAM_HOME, USER_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { ok } from '../testing/hired-team.ts';
import { hostRunning, NO_PATHS_HOST } from '../testing/host.ts';
import type { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakePathProbe } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { WakeAsks } from '../wake/asks.ts';
import { formatRunRecord, RUN_RECORD_FORMAT, runRecordPathOf, type DetachedRunRecord } from '../delivery/detached-runs.ts';
import { formatIdlePassState, passedState, type WokenMark } from './idle-pass-log.ts';
import { EXIT } from './runtime.ts';

const MB = 2 ** 20;
const MINUTE_MS = 60_000;
/** The harness clock's now. */
const NOW = Date.parse('2030-01-08T10:00:00.000Z');
const SESSIONS = join(TEAM_HOME, 'state', 'sessions');
/** Alpha's transcript in the project folder, where `teamrig open` resumes it. */
const TRANSCRIPT = projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), APP, CLAUDE_SESSION);
const LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');
const LEAD_TAB = '0123abcd-0000-4000-8000-0000000000d4';
const TAB = { pid: 8000, parentPid: 7900, name: 'powershell.exe', commandLine: `powershell -NoExit -Command claude --resume ${CLAUDE_SESSION}` };
const CLAUDE = { pid: 8100, parentPid: TAB.pid, name: 'claude.exe', commandLine: `claude --resume ${CLAUDE_SESSION}` };
/** Alpha's Claude Code and an MCP server it runs: 1300 MB. */
const ROWS = [
  { pid: CLAUDE.pid, parent: TAB.pid, bytes: 1100 * MB },
  { pid: 8101, parent: CLAUDE.pid, bytes: 200 * MB },
];

/**
 * A transcript line the way Claude Code writes an assistant reply, with `tokens` of context, stamped `minutesAgo` and
 * run in folder `cwd` when given.
 */
function reply(tokens: number, minutesAgo?: number, cwd?: string): string {
  const stamp = minutesAgo === undefined ? {} : { timestamp: new Date(NOW - minutesAgo * MINUTE_MS).toISOString() };
  const ran = cwd === undefined ? {} : { cwd };
  return `${JSON.stringify({ type: 'assistant', isSidechain: false, ...stamp, ...ran, message: { role: 'assistant', usage: { input_tokens: 2, cache_read_input_tokens: tokens - 2, output_tokens: 50 } } })}\n`;
}

/** A subagent started in the background `minutesAgo`, with no notification that it ended. */
function backgroundAgent(minutesAgo: number): string {
  const call = { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: {} }] } };
  const started = {
    type: 'user',
    timestamp: new Date(NOW - minutesAgo * MINUTE_MS).toISOString(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_agent', content: 'started' }] },
    toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' },
  };
  return `${JSON.stringify(call)}\n${JSON.stringify(started)}\n`;
}

interface Alpha {
  readonly kit: CliHarness;
  readonly processes: FakeSessionProcesses;
  readonly options: RunOptions;
}

/** A process list whose first look under a process finds `spentMs` gone, as after a pass's slow earlier looks. */
class SlowLook extends FakeSessionProcesses {
  private readonly clock: FakeClock;
  private spentMs: number;

  constructor(clock: FakeClock, spentMs: number) {
    super();
    this.clock = clock;
    this.spentMs = spentMs;
  }

  override async children(pid: number): ReturnType<FakeSessionProcesses['children']> {
    const seen = await super.children(pid);
    this.clock.advance(this.spentMs);
    this.spentMs = 0;
    return seen;
  }
}

/**
 * A team (`config`) whose alpha runs in Claude Code 8100 in tab 8000 since 08:00, its transcript `transcript`, last
 * written `idleMinutes` ago: at `recorded`, the path its start recorded, else, for a record naming none, in the
 * project folder `project` (the pointer's, else alpha's own `launch.alpha.project`).
 */
async function runningAlpha(idleMinutes = 75, transcript = reply(40_000), recorded?: string, config: JsonRecord = TEAM, project = APP): Promise<Alpha> {
  const kit = new CliHarness(project === APP ? config : { ...config, launch: { alpha: { project } } });
  const record = { claudePid: CLAUDE.pid, hostSession: CLAUDE_SESSION, at: '2030-01-08T08:00:00.000Z' };
  await new SessionRecordStore(kit.files, { sessions: SESSIONS }).write('alpha', recorded === undefined ? record : { ...record, transcript: recorded });
  const path = recorded ?? projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), project, CLAUDE_SESSION);
  await kit.files.write(path, transcript);
  const processes = new FakeSessionProcesses().add(TAB).add(CLAUDE);
  const options: RunOptions = {
    platform: 'win32',
    probe: new FakePathProbe({ folders: [APP, project] }),
    memory: new FakeHostMemory().lists(ROWS),
    sessionProcesses: processes,
    transcripts: new MemoryTranscripts({ [path]: transcript }, NOW - idleMinutes * MINUTE_MS),
  };
  return { kit, processes, options };
}

/** A `teamrig launch` of alpha, as `open` writes it. */
const ALPHA_LAUNCH = ['node', 'C:\\kit\\main.js', 'launch', 'alpha', '--team', 'app'];

/** The shell `open.tabShell` keeps a tab open with (T7481), started as `pid` by `parentPid`. */
function keepShell(pid: number, parentPid: number): ProcessInfo {
  return { pid, parentPid, name: 'powershell.exe', commandLine: keepShellArgv('powershell', ALPHA_LAUNCH).join(' ') };
}

/** `alpha` with its tab as `open.tabShell` opens it: keep-shell 7900 runs launcher 8000, which runs Claude Code 8100. */
function keepShelled(alpha: Alpha): Alpha {
  const processes = new FakeSessionProcesses()
    .add(keepShell(7900, 7800))
    .add({ pid: TAB.pid, parentPid: 7900, name: 'node.exe', commandLine: ALPHA_LAUNCH.join(' ') })
    .add(CLAUDE);
  return { ...alpha, processes, options: { ...alpha.options, sessionProcesses: processes } };
}

function close(alpha: Alpha, args: readonly string[]): Promise<CliResult> {
  return alpha.kit.run(['close', ...args], alpha.options);
}

const OTHER_SESSION = '0123abcd-0000-4000-8000-0000000000e5';

/** The kit home's restore registry, holding an entry for alpha's Claude Code session and one for another session. */
async function recordedForRestore(alpha: Alpha): Promise<RestoreRegistry> {
  const registry = new RestoreRegistry(alpha.kit.files, restoreSessionsDir(KIT));
  for (const hostSession of [CLAUDE_SESSION, OTHER_SESSION]) {
    const entry: RestoreEntry = {
      hostSession,
      projectDir: APP,
      transcriptPath: undefined,
      entrypoint: 'cli',
      sessionKind: undefined,
      pid: undefined,
      team: 'app',
      session: undefined,
      state: 'ready',
      createdAt: NOW - 120 * MINUTE_MS,
      updatedAt: NOW - 75 * MINUTE_MS,
      restoreAttempts: 0,
      restoredAt: undefined,
      endedAt: undefined,
      endReason: undefined,
    };
    await registry.write(entry);
  }
  return registry;
}

/** The team's tab files: alpha's, its tab AI CLI process `pid`'s and working, and the lead's, working in its own. */
async function tabsOfAlphaAndLead(alpha: Alpha, pid: number): Promise<TabNeedStore> {
  const tabs = new TabNeedStore(alpha.kit.files, { tabs: join(TEAM_HOME, 'state', 'tabs'), tabAsks: join(TEAM_HOME, 'state', 'tab-asks.stamp') });
  const since = new Date(NOW - 75 * MINUTE_MS).toISOString();
  await tabs.record({ session: 'alpha', state: 'working', kind: null, text: null, task: null, pid, since });
  await tabs.record({ session: 'lead', state: 'working', kind: null, text: null, task: null, pid: 9100, since });
  return tabs;
}

/** The lead's tab, opened just now and still loading: one more of the team's tabs open, held on the host. */
async function leadTabLoading(alpha: Alpha): Promise<void> {
  const now = alpha.kit.clock.now();
  await new TabHolds(join(KIT, 'host.lock.tabs'), alpha.kit).add({
    id: 'lead-tab',
    team: 'app',
    session: 'lead',
    needMb: 1200,
    needCommittedMb: 2400,
    openedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 5 * MINUTE_MS).toISOString(),
  });
}

/** A refusal prints `REFUSED <why>` and exits 2. */
function assertRefused(result: CliResult, reason: RegExp): void {
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  assert.match(result.stdout.join('\n'), reason);
}

describe('teamrig close', () => {
  it("closes a second tab its launcher runs beside the recorded one, whatever its quiet, and keeps the session's own tab (T7569)", async () => {
    const alpha = await runningAlpha(1);
    alpha.processes
      .add({ pid: 20, parentPid: 10, name: 'node.exe', commandLine: 'node C:\\kit\\main.js launch alpha --team app' })
      .add({ pid: 6900, parentPid: 20, name: 'claude.exe', commandLine: 'claude' });
    const preview = await close(alpha, ['alpha', '--session', 'lead']);
    assert.deepEqual([preview.code, preview.stdout], [EXIT.ok, ['CLOSE second tab of app-alpha (session alpha): launcher 20 (AI CLI process 6900); its own tab runs on. Run again with --yes to close it']]);
    assert.deepEqual(alpha.processes.ends, [], 'the preview ends nothing');
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.deepEqual([closed.code, closed.stdout], [EXIT.ok, ['CLOSED second tab of app-alpha (session alpha): launcher 20 (AI CLI process 6900); its own tab runs on']]);
    assert.deepEqual(alpha.processes.ends, [{ pid: 20, how: 'ask' }]);
    assert.ok(alpha.processes.alive(CLAUDE.pid), "the session's own tab runs on");
  });

  it('closes a second tab open.tabShell keeps open by ending its keep-shell first, so that tab closes too (T7481)', async () => {
    const alpha = await runningAlpha(1);
    alpha.processes
      .add(keepShell(10, 5))
      .add({ pid: 20, parentPid: 10, name: 'node.exe', commandLine: ALPHA_LAUNCH.join(' ') })
      .add({ pid: 6900, parentPid: 20, name: 'claude.exe', commandLine: 'claude' });
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, EXIT.ok, closed.stdout.join('\n'));
    assert.deepEqual(alpha.processes.ends, [{ pid: 10, how: 'ask' }]);
    assert.deepEqual([10, 20, 6900].map((pid) => alpha.processes.alive(pid)), [false, false, false]);
    assert.ok(alpha.processes.alive(CLAUDE.pid), "the session's own tab runs on");
  });

  it('closes an idle session whose tab open.tabShell keeps open by ending that keep-shell, so the tab closes (T7481)', async () => {
    const alpha = keepShelled(await runningAlpha());
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, EXIT.ok, closed.stdout.join('\n'));
    assert.deepEqual(alpha.processes.ends, [{ pid: 7900, how: 'ask' }]);
    assert.deepEqual([7900, TAB.pid, CLAUDE.pid].map((pid) => alpha.processes.alive(pid)), [false, false, false]);
  });

  it('says which second tab would not end, exits failed, and keeps the AI CLI it could not reach (T7569)', async () => {
    const alpha = await runningAlpha(1);
    alpha.processes
      .add({ pid: 20, parentPid: 10, name: 'node.exe', commandLine: 'node C:\\kit\\main.js launch alpha --team app' })
      .add({ pid: 6900, parentPid: 20, name: 'claude.exe', commandLine: 'claude' })
      .failEnd(20, 'Access is denied');
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.deepEqual(
      [closed.code, closed.stdout],
      [EXIT.failed, ['FAILED second tab of app-alpha (session alpha): launcher 20 (AI CLI process 6900) was not closed: could not end process 20: Access is denied']],
    );
    assert.deepEqual(alpha.processes.ends, [{ pid: 20, how: 'ask' }]);
    assert.ok(alpha.processes.alive(6900) && alpha.processes.alive(CLAUDE.pid));
  });

  it('takes no launched tab for a second one while the processes cannot be listed, or the run cannot be told (T7569)', async () => {
    for (const blind of ['listing', 'run'] as const) {
      const alpha = await runningAlpha(1);
      alpha.processes
        .add({ pid: 20, parentPid: 10, name: 'node.exe', commandLine: 'node C:\\kit\\main.js launch alpha --team app' })
        .add({ pid: 6900, parentPid: 20, name: 'claude.exe', commandLine: 'claude' });
      if (blind === 'listing') {
        alpha.processes.hideListing();
      }
      const options = blind === 'run' ? { ...alpha.options, memory: new FakeHostMemory().lists(undefined) } : alpha.options;
      const result = await alpha.kit.run(['close', 'alpha', '--yes', '--session', 'lead'], options);
      assert.doesNotMatch(result.stdout.join('\n'), /second tab/, blind);
      assert.ok(alpha.processes.alive(20) && alpha.processes.alive(6900), `${blind}: the launched tab runs on`);
    }
  });

  it("keeps a tab its launcher alone runs, its record naming an ended Claude Code, since that record's transcript is another run's (T7746)", async () => {
    const alpha = await runningAlpha();
    alpha.processes
      .exit(CLAUDE.pid)
      .add({ pid: 20, parentPid: 10, name: 'node.exe', commandLine: 'node C:\\kit\\main.js launch alpha --team app' })
      .add({ pid: 6900, parentPid: 20, name: 'claude.exe', commandLine: 'claude' });
    const options: RunOptions = { ...alpha.options, memory: new FakeHostMemory().lists([{ pid: 6900, parent: 20, bytes: 900 * MB }]) };
    const result = await alpha.kit.run(['close', 'alpha', '--yes', '--session', 'lead'], options);
    assertRefused(result, /alpha \(session alpha\) runs in a tab its start hook recorded nothing of, so its idle time is unknown/);
    assert.deepEqual(alpha.processes.ends, []);
  });

  it('shows the close of an idle session, then with --yes ends its tab and logs what it freed', async () => {
    const alpha = await runningAlpha();
    const preview = await close(alpha, ['alpha', '--session', 'lead']);
    assert.equal(preview.code, 0, preview.stderr.join('\n'));
    assert.deepEqual(preview.stdout, [
      `CLOSE app-alpha (session alpha): quiet 75 min, its AI CLI holds 1300 MB; teamrig open app-alpha resumes Claude Code session ${CLAUDE_SESSION}. Run again with --yes to close it`,
    ]);
    assert.deepEqual(alpha.processes.ends, [], 'the preview ends nothing');
    assert.equal(alpha.kit.files.get(LOG), undefined);

    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.deepEqual(closed.stdout, ['CLOSED app-alpha (session alpha): quiet 75 min, its AI CLI holds 1300 MB, now free; teamrig open app-alpha resumes it']);
    assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }], 'it ends the tab, which ends its Claude Code');
    assert.equal(alpha.processes.alive(CLAUDE.pid), false);
    assert.deepEqual((await new SessionLog(alpha.kit.files, LOG).read()).records, [
      { kind: 'close', session: 'alpha', by: 'lead', at: new Date(alpha.kit.clock.now()).toISOString(), hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300, folder: APP },
    ]);
  });

  it('closes a session that started in a worktree, and logs that folder for its reopen to resume it in (T1408)', async () => {
    const fix = join(APP, '.claude', 'worktrees', 'fix');
    const filed = projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), fix, CLAUDE_SESSION);
    const alpha = await runningAlpha(75, reply(40_000, undefined, fix), filed);
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, [...closed.stdout, ...closed.stderr].join('\n'));
    assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
    assert.deepEqual((await new SessionLog(alpha.kit.files, LOG).read()).records, [
      { kind: 'close', session: 'alpha', by: 'lead', at: new Date(alpha.kit.clock.now()).toISOString(), hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300, folder: fix },
    ]);
  });

  it('measures a session at the transcript its start recorded, and keeps open one filed under a folder it never ran in', async () => {
    const worktree = projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), join(APP, '.worktrees', 'fix'), CLAUDE_SESSION);
    const alpha = await runningAlpha(75, reply(40_000), worktree);
    assertRefused(
      await close(alpha, ['alpha', '--yes', '--session', 'lead']),
      /alpha \(session alpha\) could not be resumed once closed \(its transcript is in \S+fix, the project folder of neither \S+ nor a folder it ran in\)/,
    );
    assert.deepEqual(alpha.processes.ends, [], 'open would not find it from any folder');
    const recorded = await close(await runningAlpha(75, reply(40_000), TRANSCRIPT), ['alpha', '--session', 'lead']);
    assert.match(recorded.stdout[0] ?? '', /^CLOSE app-alpha \(session alpha\): quiet 75 min/, [...recorded.stdout, ...recorded.stderr].join('\n'));

    // A start before records named the transcript: it is found in whatever folder Claude Code filed it.
    const unrecorded = await runningAlpha();
    await unrecorded.kit.files.write(worktree, reply(40_000));
    const elsewhere = { ...unrecorded, options: { ...unrecorded.options, transcripts: new MemoryTranscripts({ [worktree]: reply(40_000) }, NOW - 75 * MINUTE_MS) } };
    assertRefused(await close(elsewhere, ['alpha', '--yes', '--session', 'lead']), /could not be resumed once closed \(its transcript is in \S+fix,/);
    const nowhere = { ...unrecorded, options: { ...unrecorded.options, transcripts: new MemoryTranscripts() } };
    assertRefused(await close(nowhere, ['alpha', '--yes', '--session', 'lead']), /has no transcript of Claude Code session \S+ in any project folder, so its idle time is unknown/);

    const gone = { ...alpha, options: { ...alpha.options, transcripts: new MemoryTranscripts() } };
    const unknown = await close(gone, ['alpha', '--yes', '--session', 'lead']);
    assertRefused(unknown, /has no transcript of Claude Code session \S+ in any project folder, so its idle time is unknown/);
    assert.deepEqual(alpha.processes.ends, []);
  });

  it('keeps open a session measured at its recorded transcript on a host whose transcripts folder teamrig does not know', async () => {
    const alpha = await runningAlpha(75, reply(40_000), TRANSCRIPT);
    const unplaced = { ...alpha, options: { ...alpha.options, host: NO_PATHS_HOST } };
    assertRefused(
      await close(unplaced, ['alpha', '--yes', '--session', 'lead']),
      /alpha \(session alpha\) runs on a host whose transcripts folder teamrig does not know, so the folder it would be resumed in is unknown/,
    );
    assert.deepEqual(alpha.processes.ends, [], 'no Claude Code folder stands in for the folder it would be resumed in');
  });

  it('finds a session by its id once its transcript left the folder its start recorded, and resumes it where it now is (T1357)', async () => {
    const projects = join(USER_HOME, '.claude', 'projects');
    const moved = join(APP, '.claude', 'worktrees', 'moved');
    const alpha = await runningAlpha(75, reply(40_000, undefined, moved), projectTranscriptPath(projects, moved, CLAUDE_SESSION));
    const started = projectTranscriptPath(projects, join(APP, '.claude', 'worktrees', 'started'), CLAUDE_SESSION);
    await new SessionRecordStore(alpha.kit.files, { sessions: SESSIONS }).write('alpha', { claudePid: CLAUDE.pid, hostSession: CLAUDE_SESSION, at: '2030-01-08T08:00:00.000Z', transcript: started });
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, [...closed.stdout, ...closed.stderr].join('\n'));
    assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
    assert.deepEqual((await new SessionLog(alpha.kit.files, LOG).read()).records, [
      { kind: 'close', session: 'alpha', by: 'lead', at: new Date(alpha.kit.clock.now()).toISOString(), hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300, folder: moved },
    ]);
  });

  it("reads the last session from the session's own project folder", async () => {
    const own = resolve('/', 'work', 'alpha');
    const preview = await close(await runningAlpha(75, reply(40_000), undefined, TEAM, own), ['alpha', '--session', 'lead']);
    assert.equal(preview.code, 0, preview.stdout.join('\n'));
    assert.match(preview.stdout[0] ?? '', /^CLOSE app-alpha \(session alpha\): quiet 75 min, its AI CLI holds 1300 MB; /);
  });

  it('closes only for the lead, and never the lead itself or a session that does not run', async () => {
    const alpha = await runningAlpha();
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'bravo']), /only the lead closes a session/);
    assertRefused(await close(alpha, ['lead', '--yes', '--session', 'lead']), /lead \(session lead\) holds the lead role: teamrig never closes it/);
    assertRefused(await close(alpha, ['bravo', '--yes', '--session', 'lead']), /bravo \(session bravo\) is not running: nothing to close/);
    const kept = await runningAlpha(75, reply(40_000), undefined, { ...TEAM, open: { idle: { keepOpen: ['alpha'] } } });
    assertRefused(await close(kept, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) is in open\.idle\.keepOpen: teamrig never closes it/);
    assert.deepEqual(kept.processes.ends, []);
    const unlisted = await close({ ...alpha, options: { ...alpha.options, memory: new FakeHostMemory().lists(undefined) } }, ['alpha', '--yes', '--session', 'lead']);
    assertRefused(unlisted, /could not list the host's processes/);
    assert.deepEqual(alpha.processes.ends, []);
  });

  it("closes a session running in the program its host names, and none whose process no host calls a session's", async () => {
    const alpha = await runningAlpha();
    alpha.processes.add({ ...CLAUDE, name: 'agent-desk', commandLine: 'agent-desk' });
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) is not running: nothing to close/);
    assert.deepEqual(alpha.processes.ends, []);
    const told = await close({ ...alpha, options: { ...alpha.options, host: hostRunning('agent-desk') } }, ['alpha', '--session', 'lead']);
    assert.equal(told.code, 0, told.stdout.join('\n'));
    assert.match(told.stdout[0] ?? '', /^CLOSE app-alpha \(session alpha\): quiet 75 min/);
  });

  it('closes a session quiet 15 minutes when the team sets no open.headroom.closeIdleMinutes (T4588)', async () => {
    const alpha = await runningAlpha(15);
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.deepEqual(closed.stdout, ['CLOSED app-alpha (session alpha): quiet 15 min, its AI CLI holds 1300 MB, now free; teamrig open app-alpha resumes it']);
  });

  it('closes a session after the owner\'s short open.headroom.closeIdleMinutes, still read as minutes (#3768)', async () => {
    const team = { ...TEAM, open: { headroom: { closeIdleMinutes: 5 } } };
    assertRefused(await close(await runningAlpha(4, reply(40_000), undefined, team), ['alpha', '--yes', '--session', 'lead']), /quiet 4 min; it closes after 5 \(open\.headroom\.closeIdleMinutes\)/);
    const closed = await close(await runningAlpha(5, reply(40_000), undefined, team), ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.match(closed.stdout[0] ?? '', /^CLOSED app-alpha \(session alpha\): quiet 5 min/);
  });

  it('keeps open a session with work it can start, one quiet too briefly, and one running background work', async () => {
    const busy = await runningAlpha();
    const added = await busy.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    assert.equal(added.code, 0, added.stderr.join('\n'));
    assertRefused(await close(busy, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) has work it can start \(T\d+\)/);

    assertRefused(await close(await runningAlpha(14), ['alpha', '--yes', '--session', 'lead']), /quiet 14 min; it closes after 15 \(open\.headroom\.closeIdleMinutes\)/);

    // Recorded at its start, so the bare host below, which names no transcripts folder, still measures it there.
    const helping = await runningAlpha(75, `${reply(40_000)}${backgroundAgent(80)}${reply(40_000)}`, TRANSCRIPT);
    assertRefused(await close(helping, ['alpha', '--yes', '--session', 'lead']), /still runs background work its transcript shows/);

    // A host with no transcript teamrig can read hides that work: the session stays open, never closed on a guess.
    const bare: HostSource = bareHost;
    const unread = { ...helping, options: { ...helping.options, host: bare } };
    assertRefused(await close(unread, ['alpha', '--yes', '--session', 'lead']), /runs on a host whose transcript teamrig cannot read, so what it still runs is unknown/);
    for (const kept of [busy, helping]) {
      assert.deepEqual(kept.processes.ends, []);
      assert.deepEqual(kept.processes.described, [], 'a session the cheap checks keep costs no look at its process');
    }
  });

  it("measures the quiet time from the tab's last own entry, not the file, which changes with none (T1417)", async () => {
    const away = `${JSON.stringify({ type: 'system', subtype: 'away_summary', timestamp: new Date(NOW - 50 * MINUTE_MS).toISOString() })}\n`;
    const touched = await runningAlpha(2, `${reply(40_000, 75)}${away}`);
    const preview = await close(touched, ['alpha', '--session', 'lead']);
    assert.equal(preview.code, 0, [...preview.stdout, ...preview.stderr].join('\n'));
    assert.match(preview.stdout[0] ?? '', /^CLOSE app-alpha \(session alpha\): quiet 75 min, /);
    assertRefused(await close(await runningAlpha(2, `${reply(40_000, 10)}${away}`), ['alpha', '--yes', '--session', 'lead']), /quiet 10 min; it closes after 15/);
  });

  it('reads an entry stamped after the check began, as one written while it reads, as quiet 0 min, never negative (#1737)', async () => {
    const ahead = await runningAlpha(0, reply(40_000, -3));
    assertRefused(await close(ahead, ['alpha', '--yes', '--session', 'lead']), /has been quiet 0 min; it closes after 15 \(open\.headroom\.closeIdleMinutes\)/);
    assert.deepEqual(ahead.processes.ends, []);
  });

  it('weighs work as its budget lets it start it: one the budget holds closes with p1 work, and stays open for p0 (T1159)', async () => {
    const held = await runningAlpha(75, reply(40_000), undefined, { ...TEAM, budget: HOLDING_BUDGET });
    await holdAlpha(held.kit, CLAUDE_SESSION, LEAD_TAB);
    ok(await held.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']));
    const preview = await close(held, ['alpha', '--session', 'lead']);
    assert.match(preview.stdout[0] ?? '', /^CLOSE app-alpha \(session alpha\): quiet 75 min/, [...preview.stdout, ...preview.stderr].join('\n'));
    ok(await held.kit.run(['add', '--title', 'Stop the outage', '--description', 'what and why', '--priority', 'p0', '--owner', 'alpha', '--session', 'lead']));
    assertRefused(await close(held, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) has work it can start \(T2\)/);
    assert.deepEqual(held.processes.ends, []);
  });

  it('closes a session with p1 work in quiet hours that block, and keeps it open for p0 (T2504)', async () => {
    const quietHours = { startUtc: '09:00', endUtc: '11:00', action: 'block' };
    const quiet = await runningAlpha(75, reply(40_000), undefined, { ...TEAM, budget: { enabled: true, quietHours } });
    ok(await quiet.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']));
    const preview = await close(quiet, ['alpha', '--session', 'lead']);
    assert.match(preview.stdout[0] ?? '', /^CLOSE app-alpha \(session alpha\): quiet 75 min/, [...preview.stdout, ...preview.stderr].join('\n'));
    ok(await quiet.kit.run(['add', '--title', 'Stop the outage', '--description', 'what and why', '--priority', 'p0', '--owner', 'alpha', '--session', 'lead']));
    assertRefused(await close(quiet, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) has work it can start \(T2\)/);
  });

  it('closes a session with p0 work once the team is past open.headroom.maxTabs, and still keeps one at a tool call (T5479)', async () => {
    const capped = { ...TEAM, open: { headroom: { maxTabs: 1 } } };
    const alpha = await runningAlpha(75, reply(40_000), undefined, capped);
    ok(await alpha.kit.run(['add', '--title', 'Stop the outage', '--description', 'what and why', '--priority', 'p0', '--owner', 'alpha', '--session', 'lead']));
    assertRefused(await close(alpha, ['alpha', '--session', 'lead']), /alpha \(session alpha\) has work it can start \(T1\)/);

    await leadTabLoading(alpha);
    const preview = await close(alpha, ['alpha', '--session', 'lead']);
    assert.deepEqual(preview.stdout, [
      'CLOSE app-alpha (session alpha): quiet 75 min, its AI CLI holds 1300 MB, its work held: the team has 2 tabs open, over its cap of 1 ' +
        `(open.headroom.maxTabs); teamrig open app-alpha resumes Claude Code session ${CLAUDE_SESSION}. Run again with --yes to close it`,
    ]);

    const call = { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] } };
    const calling = await runningAlpha(75, `${reply(40_000)}${JSON.stringify(call)}\n`, undefined, capped);
    ok(await calling.kit.run(['add', '--title', 'Stop the outage', '--description', 'what and why', '--priority', 'p0', '--owner', 'alpha', '--session', 'lead']));
    await leadTabLoading(calling);
    assertRefused(await close(calling, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) is at a tool call/);
    assert.deepEqual(calling.processes.ends, []);
  });

  it('keeps open a session with work past open.headroom.maxTabs when the team is at its cap, not over it (T5479)', async () => {
    const alpha = await runningAlpha(75, reply(40_000), undefined, { ...TEAM, open: { headroom: { maxTabs: 2 } } });
    ok(await alpha.kit.run(['add', '--title', 'Stop the outage', '--description', 'what and why', '--priority', 'p0', '--owner', 'alpha', '--session', 'lead']));
    await leadTabLoading(alpha);
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /has work it can start \(T1\)/);
  });

  it('keeps open a session at a tool call, one that put a decision to the person, and one whose time wait ends soon', async () => {
    const call = { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] } };
    const calling = await runningAlpha(75, `${reply(40_000)}${JSON.stringify(call)}\n`);
    assertRefused(await close(calling, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) is at a tool call \(running, or waiting on a permission or an answer\)/);

    const question = { type: 'assistant', uuid: 'a1', isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text: 'Two ways.\nDecision needed: a or b?' }] } };
    const asking = await runningAlpha(75, `${reply(40_000)}${JSON.stringify(question)}\n`);
    assertRefused(await close(asking, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) put a decision to the person and waits for the answer/);

    const waiting = await runningAlpha();
    const added = await waiting.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    assert.equal(added.code, 0, added.stderr.join('\n'));
    const set = await waiting.kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'time:2030-01-08 10:20', '--note', 'after the window', '--session', 'alpha']);
    assert.equal(set.code, 0, set.stderr.join('\n'));
    assertRefused(await close(waiting, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) waits until .+ on T1, under 30 min away/);
    for (const kept of [calling, asking, waiting]) {
      assert.deepEqual(kept.processes.ends, []);
    }
  });

  it('keeps open a session too big to resume, and one whose shells the end would cut off', async () => {
    const big = await runningAlpha(75, reply(400_000));
    assertRefused(await close(big, ['alpha', '--yes', '--session', 'lead']), /could not be resumed once closed \(.+\); retire it with its handover instead/);

    const shelled = await runningAlpha();
    shelled.processes.add({ pid: 8200, parentPid: CLAUDE.pid, name: 'bash.exe', commandLine: 'bash -c npm test' });
    assertRefused(await close(shelled, ['alpha', '--yes', '--session', 'lead']), /would also end the background shells it runs \(pid 8200\)/);
    assert.deepEqual(shelled.processes.ends, []);
  });

  it("takes no second look at a session's shells past the wake check's look deadline, keeps it, and the pass still records (#2901)", async () => {
    const SHELL = { pid: 8200, parentPid: CLAUDE.pid, name: 'bash.exe', commandLine: 'bash -c npm test' };
    // The hook's lock deadline is its 30 s limit less its 3 s output margin; the look deadline is 10 s before that.
    const passAfter = async (spentMs: number): Promise<{ alpha: Alpha; processes: SlowLook; sleeps: readonly number[]; kinds: unknown }> => {
      const alpha = await runningAlpha(75, reply(40_000), undefined, { ...TEAM, open: { idle: { mode: 'dry-run' } } });
      const processes = new SlowLook(alpha.kit.clock, spentMs).add(TAB).add(CLAUDE).add(SHELL);
      // The lead's tab runs the wake check, and with it the team's pass.
      ok(await alpha.kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: LEAD_TAB } }));
      const before = alpha.kit.clock.sleeps.length;
      const checked = await alpha.kit.run(['hook', 'wake-check'], { ...alpha.options, sessionProcesses: processes, stdin: JSON.stringify({ session_id: LEAD_TAB, cwd: APP }) });
      assert.equal(checked.code, 0, [...checked.stdout, ...checked.stderr].join('\n'));
      const state: unknown = JSON.parse(alpha.kit.files.get(PASS_STATE) ?? 'null');
      return { alpha, processes, sleeps: alpha.kit.clock.sleeps.slice(before), kinds: isRecord(state) ? state['kinds'] : state };
    };
    const late = await passAfter(16_000);
    assert.equal(late.sleeps.includes(2_000), false, 'no second look 16 s in: it would end past 17 s');
    assert.ok(isRecord(late.kinds), 'the pass recorded');
    assert.equal(late.kinds['alpha'], 'keep');
    assert.match(late.alpha.kit.files.get(PASS_LOG) ?? '', /may also end the background shells it runs \(pid 8200\), and no time was left for a second look/);
    assert.deepEqual(late.processes.ends, []);

    const inTime = await passAfter(10_000);
    assert.equal(inTime.sleeps.includes(2_000), true, 'a second look 10 s in still ends by the look deadline');
    assert.match(inTime.alpha.kit.files.get(PASS_LOG) ?? '', /would also end the background shells it runs \(pid 8200\)/);
  });

  it("judges two quiet sessions' shells at once, so their second looks' waits do not add up (#2901)", async () => {
    const alpha = await runningAlpha(75, reply(40_000), undefined, { ...TEAM, open: { idle: { mode: 'dry-run' } } });
    const BRAVO_SESSION = '0123abcd-0000-4000-8000-0000000000f6';
    const bravoTab = { pid: 9000, parentPid: 7900, name: 'powershell.exe', commandLine: `powershell -NoExit -Command claude --resume ${BRAVO_SESSION}` };
    const bravoClaude = { pid: 9100, parentPid: bravoTab.pid, name: 'claude.exe', commandLine: `claude --resume ${BRAVO_SESSION}` };
    await new SessionRecordStore(alpha.kit.files, { sessions: SESSIONS }).write('bravo', { claudePid: bravoClaude.pid, hostSession: BRAVO_SESSION, at: '2030-01-08T08:00:00.000Z' });
    const bravoTranscript = projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), APP, BRAVO_SESSION);
    await alpha.kit.files.write(bravoTranscript, reply(40_000));
    // Each look at a session's shells, by its AI CLI's pid, in the order the pass takes them.
    const looks: number[] = [];
    const processes = new (class extends FakeSessionProcesses {
      override async children(pid: number): ReturnType<FakeSessionProcesses['children']> {
        looks.push(pid);
        return super.children(pid);
      }
    })()
      .add(TAB)
      .add(CLAUDE)
      .add({ pid: 8200, parentPid: CLAUDE.pid, name: 'bash.exe', commandLine: 'bash -c npm test' })
      .add(bravoTab)
      .add(bravoClaude)
      .add({ pid: 9200, parentPid: bravoClaude.pid, name: 'bash.exe', commandLine: 'bash -c npm test' });
    const transcripts = new MemoryTranscripts({ [TRANSCRIPT]: reply(40_000), [bravoTranscript]: reply(40_000) }, NOW - 75 * MINUTE_MS);
    ok(await alpha.kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: LEAD_TAB } }));
    // A session runs where the memory listing has its AI CLI.
    const memory = new FakeHostMemory().lists([...ROWS, { pid: bravoClaude.pid, parent: bravoTab.pid, bytes: 1100 * MB }]);
    const checked = await alpha.kit.run(['hook', 'wake-check'], { ...alpha.options, sessionProcesses: processes, transcripts, memory, stdin: JSON.stringify({ session_id: LEAD_TAB, cwd: APP }) });
    assert.equal(checked.code, 0, [...checked.stdout, ...checked.stderr].join('\n'));
    const alphaLooks = looks.flatMap((pid, at) => (pid === CLAUDE.pid ? [at] : []));
    const bravoLooks = looks.flatMap((pid, at) => (pid === bravoClaude.pid ? [at] : []));
    assert.equal(alphaLooks.length, 2, `alpha's shells were looked at twice: ${JSON.stringify(looks)}`);
    assert.equal(bravoLooks.length, 2, `bravo's shells were looked at twice: ${JSON.stringify(looks)}`);
    assert.ok(Math.max(alphaLooks[0] ?? Infinity, bravoLooks[0] ?? Infinity) < Math.min(alphaLooks[1] ?? -1, bravoLooks[1] ?? -1), `both first looks came before either second look: ${JSON.stringify(looks)}`);
    const state: unknown = JSON.parse(alpha.kit.files.get(PASS_STATE) ?? 'null');
    const kinds = isRecord(state) ? state['kinds'] : state;
    assert.ok(isRecord(kinds), 'the pass recorded');
    assert.deepEqual([kinds['alpha'], kinds['bravo']], ['keep', 'keep']);
    assert.deepEqual(processes.ends, []);
  });

  it('closes a session too big to resume when its refresh is ready, as its reopen starts fresh on its handover (T1248)', async () => {
    const big = await runningAlpha(75, reply(400_000));
    const store = new RefreshStore(big.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'ready', task: 'T3', at: new Date(big.kit.clock.now()).toISOString(), tokens: 400_000, noticed: true, transcript: null, claudePid: CLAUDE.pid });
    const closed = await close(big, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, [...closed.stdout, ...closed.stderr].join('\n'));
    assert.notDeepEqual(big.processes.ends, []);
  });

  it('closes a session whose refresh is ready without the quiet minutes, and says its reopen starts fresh (T6535)', async () => {
    const ready = await runningAlpha(0);
    const store = new RefreshStore(ready.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'ready', task: 'T3', at: new Date(ready.kit.clock.now()).toISOString(), tokens: 40_000, noticed: true, transcript: null, claudePid: CLAUDE.pid });
    const preview = await close(ready, ['alpha', '--session', 'lead']);
    assert.deepEqual(preview.stdout, [
      'CLOSE app-alpha (session alpha): quiet 0 min, its AI CLI holds 1300 MB; teamrig open app-alpha starts it fresh on its handover. Run again with --yes to close it',
    ]);
    const closed = await close(ready, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, [...closed.stdout, ...closed.stderr].join('\n'));
    assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet 0 min, .+; teamrig open app-alpha starts it fresh on its handover$/m);
    assert.notDeepEqual(ready.processes.ends, []);

    // Ready or not, a tab still in a turn is never cut off.
    const call = { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] } };
    const calling = await runningAlpha(0, `${reply(40_000)}${JSON.stringify(call)}\n`);
    await new RefreshStore(calling.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') }).setState('alpha', { phase: 'ready', task: 'T3', at: new Date(calling.kit.clock.now()).toISOString(), tokens: 40_000, noticed: true, transcript: null, claudePid: CLAUDE.pid });
    assertRefused(await close(calling, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) is at a tool call/);
    assert.deepEqual(calling.processes.ends, []);
  });

  it("drops the closed session's restore entry, so a reboot's restore does not reopen it, and keeps every other (T1425)", async () => {
    const alpha = await runningAlpha();
    const registry = await recordedForRestore(alpha);
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.equal(await registry.read(CLAUDE_SESSION), undefined);
    assert.equal((await registry.read(OTHER_SESSION))?.hostSession, OTHER_SESSION);
  });

  it('still closes, and warns, when the restore entry cannot be dropped (T1425)', async () => {
    const alpha = await runningAlpha();
    const registry = await recordedForRestore(alpha);
    const files = new FaultyFiles(alpha.kit.files).fail('remove', registry.pathOf(CLAUDE_SESSION), systemError('EACCES', 'EACCES: permission denied'));
    const closed = await alpha.kit.run(['close', 'alpha', '--yes', '--session', 'lead'], { ...alpha.options, files });
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.deepEqual(closed.stderr, ["WARN the restore entry of alpha was not dropped, so a reboot's restore may reopen it: EACCES: permission denied"]);
    assert.ok(alpha.kit.files.get(LOG) !== undefined, 'the close is logged');
  });

  it("drops the closed session's tab file, which its end had no time to drop, so the pane shows it closed, and keeps every other (T7746)", async () => {
    const alpha = await runningAlpha();
    const tabs = await tabsOfAlphaAndLead(alpha, CLAUDE.pid);
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.equal(await tabs.read('alpha'), undefined);
    assert.equal((await tabs.read('lead'))?.state, 'working');
  });

  it('keeps a tab file a later start of the session wrote, naming another AI CLI process (T7746)', async () => {
    const alpha = await runningAlpha();
    const tabs = await tabsOfAlphaAndLead(alpha, CLAUDE.pid + 1);
    const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.equal((await tabs.read('alpha'))?.pid, CLAUDE.pid + 1);
  });

  it('still closes, and warns, when the tab file cannot be dropped (T7746)', async () => {
    const alpha = await runningAlpha();
    const tabs = await tabsOfAlphaAndLead(alpha, CLAUDE.pid);
    const files = new FaultyFiles(alpha.kit.files).fail('remove', tabs.pathOf('alpha'), systemError('EACCES', 'EACCES: permission denied'));
    const closed = await alpha.kit.run(['close', 'alpha', '--yes', '--session', 'lead'], { ...alpha.options, files });
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.deepEqual(closed.stderr, ['WARN the tab file of alpha was not dropped, so the pane may still show it open: EACCES: permission denied']);
    assert.ok(alpha.kit.files.get(LOG) !== undefined, 'the close is logged');
  });

  it('logs nothing and keeps its restore entry when its tab outlives the end', async () => {
    const alpha = await runningAlpha();
    const registry = await recordedForRestore(alpha);
    alpha.processes.failEnd(TAB.pid, 'access denied');
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) was not closed: could not end process 8000: access denied/);
    assert.equal(alpha.kit.files.get(LOG), undefined);
    assert.equal((await registry.read(CLAUDE_SESSION))?.hostSession, CLAUDE_SESSION);
  });

  describe("the close mark the tab's launcher reads (T8281)", () => {
    const MARK = join(TEAM_HOME, 'state', 'closing', 'alpha.json');
    const DENIED = systemError('EACCES', 'EACCES: permission denied');

    /** A sweep that ends the AI CLI, then fails, as a process list that times out after the kill. */
    class EndsThenFails extends FakeSessionProcesses {
      override async end(): ReturnType<FakeSessionProcesses['end']> {
        this.exit(CLAUDE.pid);
        return { kind: 'failed', error: 'the process list timed out' };
      }
    }

    it('is on disk, saying the close, when the AI CLI ends, and gone once the close is logged', async () => {
      const alpha = await runningAlpha();
      const seen: { readonly mark: string | undefined; readonly log: string | undefined }[] = [];
      alpha.processes.whenEnded(() => seen.push({ mark: alpha.kit.files.get(MARK), log: alpha.kit.files.get(LOG) }));
      const closed = await close(alpha, ['alpha', '--yes', '--session', 'lead']);
      assert.equal(closed.code, 0, closed.stderr.join('\n'));
      const logged = alpha.kit.files.get(LOG);
      assert.ok(logged !== undefined, 'the close is logged');
      assert.deepEqual(seen[0], { mark: logged, log: undefined });
      assert.equal(alpha.kit.files.get(MARK), undefined);
    });

    it('is dropped when the end fails and the AI CLI runs on, so a later crash is no close', async () => {
      const alpha = await runningAlpha();
      alpha.processes.failEnd(TAB.pid, 'access denied');
      assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /was not closed/);
      assert.equal(alpha.kit.files.get(MARK), undefined);
    });

    it('counts an end reported failed as a close once the AI CLI is gone all the same', async () => {
      const alpha = await runningAlpha();
      const processes = new EndsThenFails().add(TAB).add(CLAUDE);
      const closed = await alpha.kit.run(['close', 'alpha', '--yes', '--session', 'lead'], { ...alpha.options, sessionProcesses: processes });
      assert.equal(closed.code, 0, [...closed.stdout, ...closed.stderr].join('\n'));
      assert.deepEqual((await new SessionLog(alpha.kit.files, LOG).read()).records.map((record) => record.kind), ['close']);
      assert.equal(alpha.kit.files.get(MARK), undefined);
    });

    it('only warns when it cannot be written or dropped: the session closes, logged', async () => {
      const cases = [
        ['write', 'WARN the close of alpha was not marked, so its tab may stay open as failed: EACCES: permission denied'],
        ['remove', 'WARN the close mark of alpha was not dropped: EACCES: permission denied'],
      ] as const;
      for (const [operation, warning] of cases) {
        const alpha = await runningAlpha();
        const files = new FaultyFiles(alpha.kit.files).fail(operation, MARK, DENIED);
        const closed = await alpha.kit.run(['close', 'alpha', '--yes', '--session', 'lead'], { ...alpha.options, files });
        assert.deepEqual([closed.code, closed.stderr], [0, [warning]]);
        assert.ok(alpha.kit.files.get(LOG) !== undefined, 'the close is logged');
      }
    });
  });
});

const PASS_LOG = join(TEAM_HOME, 'state', 'idle-pass.jsonl');
const LEAD_INBOX = join(TEAM_HOME, 'state', 'inbox', 'lead.md');
const ASKS = join(TEAM_HOME, 'state', 'wake-asks');
const MEETINGS = join(TEAM_HOME, 'state', 'meetings.jsonl');

/** A team that wakes a session for p1 work only. */
const WAKES_P1: JsonRecord = { ...TEAM, wake: { priority: 1 } };
const CHARGE = { usedMb: 85_300, limitMb: 100_700 };

/** Books the owner's meeting M1 with alpha into the team's schedule, as `meeting book` and `meeting start` leave it. */
async function bookMeeting(alpha: Alpha, fields: Pick<ScheduledMeeting, 'status' | 'changedAt'> & Partial<Pick<ScheduledMeeting, 'session' | 'with'>>): Promise<void> {
  const meeting: ScheduledMeeting = { id: 'M1', at: NOW - 70 * MINUTE_MS, minutes: 30, session: 'alpha', with: [], tasks: [], about: 'the release plan', brief: null, startedAt: fields.status === 'started' ? fields.changedAt : null, notifiedAt: null, by: 'lead', note: null, ...fields };
  await new MeetingSchedule(alpha.kit.files, MEETINGS).write(meeting, NOW);
}

function idleClose(alpha: Alpha): Promise<CliResult> {
  return alpha.kit.run(['idle-close', 'alpha', '--team', 'app', '--project', APP], alpha.options);
}

/** The pass log's act lines, without their time. */
function actsOf(alpha: Alpha): JsonRecord[] {
  return (alpha.kit.files.get(PASS_LOG) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      assert.ok(isRecord(parsed), line);
      return Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== 'at'));
    });
}

describe('teamrig idle-close', () => {
  it('ends the keep-shell of a tab open.tabShell keeps open, so the idle close closes that tab (T7481)', async () => {
    const alpha = keepShelled(await runningAlpha(75, reply(40_000), undefined, WAKES_P1));
    const closed = await idleClose(alpha);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.deepEqual(alpha.processes.ends, [{ pid: 7900, how: 'ask' }]);
    assert.deepEqual([7900, TAB.pid, CLAUDE.pid].map((pid) => alpha.processes.alive(pid)), [false, false, false]);
  });

  it('closes an idle session as the idle pass, and logs the act with the commit charge before and after', async () => {
    const alpha = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    const charged = { ...alpha, options: { ...alpha.options, memory: new FakeHostMemory().lists(ROWS, CHARGE) } };
    const closed = await idleClose(charged);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    const line = 'CLOSED app-alpha (session alpha): quiet 75 min, its AI CLI holds 1300 MB, now free';
    assert.deepEqual(closed.stdout, [line]);
    assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
    assert.deepEqual((await new SessionLog(alpha.kit.files, LOG).read()).records, [
      { kind: 'close', session: 'alpha', by: 'idle-pass', at: new Date(alpha.kit.clock.now()).toISOString(), hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300, folder: APP },
    ]);
    assert.deepEqual(actsOf(alpha), [{ v: 1, kind: 'act', mode: 'on', act: 'close', id: 'alpha', outcome: 'done', line, before: CHARGE, after: CHARGE }]);
  });

  it("drops the closed session's restore entry, as teamrig close does (T1425)", async () => {
    const alpha = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    const registry = await recordedForRestore(alpha);
    const closed = await idleClose(alpha);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.equal(await registry.read(CLAUDE_SESSION), undefined);
    assert.equal((await registry.read(OTHER_SESSION))?.hostSession, OTHER_SESSION);
  });

  it("drops the closed session's tab file, as teamrig close does (T7746)", async () => {
    const alpha = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    const tabs = await tabsOfAlphaAndLead(alpha, CLAUDE.pid);
    const closed = await idleClose(alpha);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.equal(await tabs.read('alpha'), undefined);
    assert.equal((await tabs.read('lead'))?.state, 'working');
  });

  it('tells the lead nothing of a close: no inbox line, no wake ask; the session log holds it (T1890)', async () => {
    const alpha = await runningAlpha();
    const closed = await idleClose(alpha);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet 75 min, its AI CLI holds 1300 MB, now free$/);
    assert.equal(await alpha.kit.files.read(LEAD_INBOX), undefined);
    assert.deepEqual(await new WakeAsks(alpha.kit.files, ASKS).read('lead'), []);
    assert.deepEqual(
      (await new SessionLog(alpha.kit.files, LOG).read()).records.map((record) => [record.kind, record.session, record.kind === 'close' ? record.by : undefined]),
      [['close', 'alpha', 'idle-pass']],
    );
  });

  it('keeps a tab teamrig reopened a minute ago, though its old transcript was last written 75 min ago (T6922)', async () => {
    const alpha = await runningAlpha();
    const log = new SessionLog(alpha.kit.files, LOG);
    await log.append({ kind: 'close', session: 'alpha', by: 'idle-pass', at: new Date(NOW - 3 * MINUTE_MS).toISOString(), hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300, folder: APP });
    await log.append({ kind: 'reopen', session: 'alpha', at: new Date(NOW - MINUTE_MS).toISOString(), resumed: CLAUDE_SESSION });
    const kept = await idleClose(alpha);
    assert.equal(kept.code, 0, kept.stderr.join('\n'));
    assert.match(kept.stdout.join('\n'), /^KEPT app-alpha \(session alpha\) has been quiet 1 min; it closes after 15 \(open\.headroom\.closeIdleMinutes\)$/);
    assert.deepEqual(alpha.processes.ends, []);
  });

  it('keeps a tab whose start was recorded 2 min ago, though its transcript was last written 75 min ago (T6922)', async () => {
    const alpha = await runningAlpha();
    await new SessionRecordStore(alpha.kit.files, { sessions: SESSIONS }).write('alpha', { claudePid: CLAUDE.pid, hostSession: CLAUDE_SESSION, at: new Date(NOW - 2 * MINUTE_MS).toISOString() });
    const kept = await idleClose(alpha);
    assert.equal(kept.code, 0, kept.stderr.join('\n'));
    assert.match(kept.stdout.join('\n'), /^KEPT app-alpha \(session alpha\) has been quiet 2 min; it closes after 15/);
    assert.deepEqual(alpha.processes.ends, []);
  });

  it('closes a tab reopened longer than open.headroom.closeIdleMinutes ago and quiet since, marking a resume that ran no turn (T6922, T6974)', async () => {
    const alpha = await runningAlpha(90);
    const log = new SessionLog(alpha.kit.files, LOG);
    const reopen = { kind: 'reopen', session: 'alpha', at: new Date(NOW - 70 * MINUTE_MS).toISOString(), resumed: CLAUDE_SESSION } as const;
    await log.append(reopen);
    const closed = await idleClose(alpha);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.deepEqual(closed.stdout, [`CLOSED app-alpha (session alpha): quiet 70 min, its AI CLI holds 1300 MB; its resume of ${CLAUDE_SESSION} ran no turn since its reopen, so it reopens fresh, now free`]);
    assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
    assert.deepEqual((await log.read()).records.at(-1), {
      kind: 'close', session: 'alpha', by: 'idle-pass', at: new Date(alpha.kit.clock.now()).toISOString(), hostSession: CLAUDE_SESSION, idleMinutes: 70, freedMb: 1300, folder: APP, resumeStalled: true,
    });
  });

  it('marks no stalled resume once the tab took a turn after its reopen, nor after a reopen that resumed another session (T6974)', async () => {
    for (const [lastTurn, resumed] of [[65, CLAUDE_SESSION], [90, OTHER_SESSION]] as const) {
      const alpha = await runningAlpha(lastTurn);
      const log = new SessionLog(alpha.kit.files, LOG);
      await log.append({ kind: 'reopen', session: 'alpha', at: new Date(NOW - 70 * MINUTE_MS).toISOString(), resumed });
      const closed = await idleClose(alpha);
      assert.equal(closed.code, 0, closed.stderr.join('\n'));
      assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet \d+ min, its AI CLI holds 1300 MB, now free$/);
      const close = (await log.read()).records.at(-1);
      assert.equal(close?.kind === 'close' ? close.resumeStalled : 'no close', undefined, `last turn ${lastTurn} min ago, resumed ${resumed}`);
    }
  });

  it('reads a reopen with an unreadable instant as no reopen, so the quiet time stays a number (T6974)', async () => {
    const alpha = await runningAlpha();
    await new SessionLog(alpha.kit.files, LOG).append({ kind: 'reopen', session: 'alpha', at: 'not a time', resumed: CLAUDE_SESSION });
    const closed = await idleClose(alpha);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet 75 min, its AI CLI holds 1300 MB, now free$/);
  });

  it('weighs work as the wake check does: p2 work does not keep it open where only p1 wakes, p1 work does', async () => {
    const alpha = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    const added = await alpha.kit.run(['add', '--title', 'Tidy the docs', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    assert.equal(added.code, 0, added.stderr.join('\n'));
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /has work it can start \(T1\)/);
    assert.equal((await idleClose(alpha)).code, 0);
    assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }], 'the pass closes past the wake priority');

    const urgent = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    const handed = await urgent.kit.run(['add', '--title', 'Fix the outage', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']);
    assert.equal(handed.code, 0, handed.stderr.join('\n'));
    const kept = await idleClose(urgent);
    assert.equal(kept.code, 0, kept.stderr.join('\n'));
    assert.match(kept.stdout.join('\n'), /^KEPT app-alpha \(session alpha\) has work it can start \(T1\)/);
    assert.deepEqual(urgent.processes.ends, []);
    assert.equal(urgent.kit.files.get(LOG), undefined);
    assert.deepEqual(actsOf(urgent), [{ v: 1, kind: 'act', mode: 'on', act: 'close', id: 'alpha', outcome: 'kept', line: kept.stdout[0] }]);
    assert.equal(await urgent.kit.files.read(LEAD_INBOX), undefined, 'a session kept open tells the lead nothing');
    assert.deepEqual(await new WakeAsks(urgent.kit.files, ASKS).read('lead'), []);
  });

  it('weighs work as the budget lets the session start it: held, p1 work does not keep it open, p0 work does (T1159)', async () => {
    const config = { ...WAKES_P1, budget: HOLDING_BUDGET };
    const held = await runningAlpha(75, reply(40_000), undefined, config);
    await holdAlpha(held.kit, CLAUDE_SESSION, LEAD_TAB);
    ok(await held.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']));
    const closed = await idleClose(held);
    assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet 75 min/, [...closed.stdout, ...closed.stderr].join('\n'));
    assert.deepEqual(held.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);

    const urgent = await runningAlpha(75, reply(40_000), undefined, config);
    await holdAlpha(urgent.kit, CLAUDE_SESSION, LEAD_TAB);
    ok(await urgent.kit.run(['add', '--title', 'Stop the outage', '--description', 'what and why', '--priority', 'p0', '--owner', 'alpha', '--session', 'lead']));
    const kept = await idleClose(urgent);
    assert.match(kept.stdout.join('\n'), /^KEPT app-alpha \(session alpha\) has work it can start \(T1\)/, [...kept.stdout, ...kept.stderr].join('\n'));
    assert.deepEqual(urgent.processes.ends, []);
  });

  it("keeps open, awake, a session whose p2 time wait past wake.priority ends soon, and closes it under its budget's hold (#2993)", async () => {
    const waitOn = async (alpha: Alpha): Promise<void> => {
      ok(await alpha.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']));
      ok(await alpha.kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'time:2030-01-08 10:20', '--note', 'after the window', '--session', 'alpha']));
    };
    const config = { ...WAKES_P1, budget: HOLDING_BUDGET };
    const awake = await runningAlpha(75, reply(40_000), undefined, config);
    await waitOn(awake);
    const kept = await idleClose(awake);
    assert.match(kept.stdout.join('\n'), /^KEPT app-alpha \(session alpha\) waits until .+ on T1, under 30 min away/, [...kept.stdout, ...kept.stderr].join('\n'));
    assert.deepEqual(awake.processes.ends, []);

    const held = await runningAlpha(75, reply(40_000), undefined, config);
    await holdAlpha(held.kit, CLAUDE_SESSION, LEAD_TAB);
    await waitOn(held);
    const closed = await idleClose(held);
    assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet 75 min/, [...closed.stdout, ...closed.stderr].join('\n'));
    assert.deepEqual(held.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
  });

  it('keeps open a session with an urgent line waiting to wake it, in close and the pass alike', async () => {
    const alpha = await runningAlpha();
    const asks = new WakeAsks(alpha.kit.files, ASKS);
    await asks.post('alpha', { from: 'bravo', text: 'the build broke', at: NOW - MINUTE_MS });
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) has an urgent line from bravo waiting to wake it/);
    await asks.post('alpha', { from: 'lead', text: 'look at it first', at: NOW });
    const kept = await idleClose(alpha);
    assert.equal(kept.code, 0, kept.stderr.join('\n'));
    assert.match(kept.stdout.join('\n'), /^KEPT \S+ \(session alpha\) has 2 urgent lines from bravo, lead waiting to wake it$/);
    assert.deepEqual(alpha.processes.ends, []);

    // A damaged ask wakes no one, so it keeps no one open.
    const damaged = await runningAlpha();
    await damaged.kit.files.write(join(ASKS, 'alpha', `${NOW}-0.json`), '{"v":1,"from":');
    const preview = await close(damaged, ['alpha', '--session', 'lead']);
    assert.match(preview.stdout[0] ?? '', /^CLOSE app-alpha \(session alpha\): quiet 75 min/, [...preview.stdout, ...preview.stderr].join('\n'));
  });

  it("keeps open a session in the owner's started booked meeting however long it is quiet, in close and the pass alike (T2542)", async () => {
    const alpha = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    await bookMeeting(alpha, { status: 'started', changedAt: NOW - 60 * MINUTE_MS });
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) is in the owner's open meeting M1: teamrig keeps it open until the meeting ends/);
    const kept = await idleClose(alpha);
    assert.equal(kept.code, 0, kept.stderr.join('\n'));
    assert.match(kept.stdout.join('\n'), /^KEPT app-alpha \(session alpha\) is in the owner's open meeting M1/);
    assert.deepEqual(alpha.processes.ends, []);
    assert.equal(alpha.kit.files.get(LOG), undefined);

    // One it only joins holds it as well.
    const joined = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    await bookMeeting(joined, { status: 'started', changedAt: NOW - 60 * MINUTE_MS, session: 'bravo', with: ['alpha'] });
    assert.match((await idleClose(joined)).stdout.join('\n'), /^KEPT app-alpha \(session alpha\) is in the owner's open meeting M1/);
    assert.deepEqual(joined.processes.ends, []);
  });

  it('closes a session whose booked meeting lapsed, ended or has not started (T2542)', async () => {
    for (const meeting of [
      { status: 'started', changedAt: NOW - 5 * 60 * MINUTE_MS },
      { status: 'done', changedAt: NOW - 10 * MINUTE_MS },
      { status: 'scheduled', changedAt: NOW - 60 * MINUTE_MS },
    ] as const) {
      const alpha = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
      await bookMeeting(alpha, meeting);
      const closed = await idleClose(alpha);
      assert.equal(closed.code, 0, closed.stderr.join('\n'));
      assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet 75 min/, meeting.status);
      assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }], meeting.status);
    }
  });

  it('fails, logged, when it cannot weigh the session or its tab outlives the end', async () => {
    const unlisted = await runningAlpha();
    const blind = await idleClose({ ...unlisted, options: { ...unlisted.options, memory: new FakeHostMemory().lists(undefined) } });
    assert.equal(blind.code, EXIT.failed);
    assert.deepEqual(blind.stdout, ["FAILED to weigh app-alpha (session alpha): teamrig could not list the host's processes, so it cannot tell which sessions run"]);
    assert.deepEqual(actsOf(unlisted), [{ v: 1, kind: 'act', mode: 'on', act: 'close', id: 'alpha', outcome: 'failed', line: blind.stdout[0] }]);

    const stuck = await runningAlpha();
    stuck.processes.failEnd(TAB.pid, 'access denied');
    const failed = await idleClose(stuck);
    assert.equal(failed.code, EXIT.failed);
    assert.deepEqual(failed.stdout, ['FAILED to close app-alpha (session alpha): could not end process 8000: access denied']);
    assert.equal(stuck.kit.files.get(LOG), undefined);
    assert.equal(actsOf(stuck).length, 1);
  });

  it("keeps a ready session quiet under closeIdleMinutes open: only the lead's close skips the quiet minutes (T6535)", async () => {
    const ready = await runningAlpha(0);
    const store = new RefreshStore(ready.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'ready', task: 'T3', at: new Date(ready.kit.clock.now()).toISOString(), tokens: 40_000, noticed: true, transcript: null, claudePid: CLAUDE.pid });
    const kept = await idleClose(ready);
    assert.equal(kept.code, 0, kept.stderr.join('\n'));
    assert.match(kept.stdout.join('\n'), /^KEPT app-alpha \(session alpha\) has been quiet 0 min; it closes after 15 \(open\.headroom\.closeIdleMinutes\)/);
    assert.deepEqual(ready.processes.ends, []);
  });

  it("restarts by the lead's close a ready session with urgent lines and work it can start, which its fresh start takes; the pass keeps it (T6550)", async () => {
    const busy = await runningAlpha(75, reply(40_000), undefined, WAKES_P1);
    ok(await busy.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']));
    const asks = new WakeAsks(busy.kit.files, ASKS);
    await asks.post('alpha', { from: 'bravo', text: 'the build broke', at: NOW - MINUTE_MS });
    assertRefused(await close(busy, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) has an urgent line from bravo waiting to wake it/);
    await asks.remove('alpha', await asks.read('alpha'));
    assertRefused(await close(busy, ['alpha', '--yes', '--session', 'lead']), /alpha \(session alpha\) has work it can start \(T1\)/);
    assert.deepEqual(busy.processes.ends, [], 'with no refresh ready, the lines and the work keep it open');

    await asks.post('alpha', { from: 'bravo', text: 'the build broke', at: NOW - MINUTE_MS });
    const store = new RefreshStore(busy.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'ready', task: 'T1', at: new Date(busy.kit.clock.now()).toISOString(), tokens: 40_000, noticed: true, transcript: null, claudePid: CLAUDE.pid });
    const kept = await idleClose(busy);
    assert.match(kept.stdout.join('\n'), /^KEPT \S+ \(session alpha\) has an urgent line from bravo waiting to wake it$/, 'the idle pass wakes it instead');
    assert.deepEqual(busy.processes.ends, []);

    const closed = await close(busy, ['alpha', '--yes', '--session', 'lead']);
    assert.equal(closed.code, 0, [...closed.stdout, ...closed.stderr].join('\n'));
    assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\): quiet 75 min, .+; teamrig open app-alpha starts it fresh on its handover$/m);
    assert.deepEqual(busy.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
    assert.equal((await asks.read('alpha')).length, 1, 'the line stays to wake its fresh start');
  });
});

const PASS_STATE = join(TEAM_HOME, 'state', 'idle-pass.json');
const DETACHED = join(TEAM_HOME, 'state', 'deploys', 'detached');

/** Alpha quiet 75 min with p1 work T1 where only p1 wakes, its last wake by the pass, if any, `woken`. */
async function quietWithWork(woken?: WokenMark, transcript = reply(40_000, 75)): Promise<Alpha> {
  const alpha = await runningAlpha(75, transcript, undefined, WAKES_P1);
  ok(await alpha.kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']));
  if (woken !== undefined) {
    await alpha.kit.files.write(PASS_STATE, formatIdlePassState(passedState(NOW - MINUTE_MS, [{ kind: 'keep', id: 'alpha', why: 'woken' }], {}, {}, undefined, { alpha: woken })));
  }
  return alpha;
}

describe('work it can start never keeps a quiet session for good (T1247, #1354)', () => {
  it('wakes a session quiet past the threshold with work it can start, not yet woken for it, and keeps it open for that', async () => {
    const alpha = await quietWithWork();
    const kept = await idleClose(alpha);
    assert.equal(kept.code, 0, kept.stderr.join('\n'));
    assert.deepEqual(kept.stdout, [
      'KEPT app-alpha (session alpha) has work it can start (T1) and has been quiet 75 min: the idle pass wakes it for that work, and closes it if it stays quiet 15 min after (open.headroom.closeIdleMinutes)',
    ]);
    assertRefused(await close(alpha, ['alpha', '--yes', '--session', 'lead']), /has work it can start \(T1\) and has been quiet 75 min: the idle pass wakes it/);
    assert.deepEqual(alpha.processes.ends, []);
    assert.deepEqual(alpha.processes.described, [], 'a session the pass wakes costs no look at its process');
  });

  it('closes a session quiet past the threshold, woken for its startable task and still quiet', async () => {
    const alpha = await quietWithWork({ at: NOW - 61 * MINUTE_MS, ids: ['T1'], posted: true });
    const closed = await idleClose(alpha);
    assert.equal(closed.code, 0, closed.stderr.join('\n'));
    assert.deepEqual(closed.stdout, ['CLOSED app-alpha (session alpha): quiet 75 min, its AI CLI holds 1300 MB, now free']);
    assert.deepEqual(alpha.processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
  });

  it('keeps a session woken under the threshold ago, and wakes it again for new work or after it worked on past its wake', async () => {
    const fresh = await quietWithWork({ at: NOW - 10 * MINUTE_MS, ids: ['T1'], posted: true });
    assert.deepEqual((await idleClose(fresh)).stdout, ['KEPT app-alpha (session alpha) has work it can start (T1), woken for it at 09:50 UTC: it closes at 10:05 UTC if still quiet']);

    const handed = await quietWithWork({ at: NOW - 61 * MINUTE_MS, ids: ['T1'], posted: true });
    ok(await handed.kit.run(['add', '--title', 'Fix the outage', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']));
    assert.match((await idleClose(handed)).stdout.join('\n'), /^KEPT app-alpha \(session alpha\) has work it can start \(T1, T2\) and has been quiet 75 min: the idle pass wakes it/);

    const workedOn = await quietWithWork({ at: NOW - 200 * MINUTE_MS, ids: ['T1'], posted: true });
    assert.match((await idleClose(workedOn)).stdout.join('\n'), /^KEPT app-alpha \(session alpha\) has work it can start \(T1\) and has been quiet 75 min: the idle pass wakes it/);
    for (const kept of [fresh, handed, workedOn]) {
      assert.deepEqual(kept.processes.ends, []);
    }
  });

  it('wakes again, in mode on, a session whose wake posted no line (a dry-run mark, a failed post) once it is the threshold old, never closing it', async () => {
    const fresh = await quietWithWork({ at: NOW - 10 * MINUTE_MS, ids: ['T1'], posted: false });
    assert.deepEqual((await idleClose(fresh)).stdout, ['KEPT app-alpha (session alpha) has work it can start (T1), woken for it at 09:50 UTC: it closes at 10:05 UTC if still quiet']);

    const unposted = await quietWithWork({ at: NOW - 61 * MINUTE_MS, ids: ['T1'], posted: false });
    assert.deepEqual((await idleClose(unposted)).stdout, [
      'KEPT app-alpha (session alpha) has work it can start (T1); its wake at 08:59 UTC posted no line, so the idle pass wakes it again rather than close it',
    ]);
    for (const kept of [fresh, unposted]) {
      assert.deepEqual(kept.processes.ends, []);
    }
  });

  it('closes a session whose only startable task has a run of its own queued in the host queue: the run ends it', async () => {
    const alpha = await quietWithWork();
    const id = '20300108-093000-5150';
    const run: DetachedRunRecord = { v: RUN_RECORD_FORMAT, command: 'queue', id, team: 'app', session: 'alpha', what: 'T1 ship the release', log: join(DETACHED, `${id}.log`), pid: 5150, startedAt: '2030-01-08T09:30:00.000Z' };
    await alpha.kit.files.write(runRecordPathOf(DETACHED, id), formatRunRecord(run));
    alpha.processes.add({ pid: 5150, parentPid: 1, name: 'node.exe', commandLine: 'node teamrig queue' });
    const closed = await idleClose(alpha);
    assert.deepEqual(closed.stdout, ['CLOSED app-alpha (session alpha): quiet 75 min, its AI CLI holds 1300 MB, now free'], closed.stderr.join('\n'));

    const dead = await quietWithWork();
    await dead.kit.files.write(runRecordPathOf(DETACHED, id), formatRunRecord(run));
    assert.match((await idleClose(dead)).stdout.join('\n'), /^KEPT .+ has work it can start \(T1\) and has been quiet/, 'a run whose process is gone counts for nothing');
  });

  it('keeps a session woken and still quiet whose turn has not ended', async () => {
    const call = { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }] } };
    const alpha = await quietWithWork({ at: NOW - 61 * MINUTE_MS, ids: ['T1'], posted: true }, `${reply(40_000, 75)}${JSON.stringify(call)}\n`);
    assert.match((await idleClose(alpha)).stdout.join('\n'), /^KEPT app-alpha \(session alpha\) is at a tool call/);
    assert.deepEqual(alpha.processes.ends, []);
  });
});
