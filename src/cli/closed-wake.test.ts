import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { CommitCharge, ProcessRow } from '../delivery/memory.ts';
import { SessionLog, type CloseRecord } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { APP, CLAUDE_SESSION, CliHarness, TEAM, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakePathProbe, FakeProcesses } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { SUB_TEAMS, teamConfigOf, teamHomeOf, teamInboxOf, treeHarness } from '../testing/team-tree.ts';
import { WakeAsks } from '../wake/asks.ts';
import { formatIdlePassState, IDLE_ACT_HOLD_MS } from './idle-pass-log.ts';
import { EXIT } from './runtime.ts';

// #1581: a wake for a session teamrig closed never prints WAKES; its reopen starts at once
// through the idle pass's own act when the host has room, else the sender is told CLOSED and why.

const LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');
const ASKS = join(TEAM_HOME, 'state', 'wake-asks');
/** Alpha, closed by the idle pass in the project folder. */
const CLOSED: CloseRecord = { kind: 'close', session: 'alpha', by: 'idle-pass', at: '2030-01-08T08:00:00.000Z', hostSession: CLAUDE_SESSION, idleMinutes: 63, freedMb: 1600, folder: APP };
const ROOM: CommitCharge = { usedMb: 40_000, limitMb: 100_700 };
const FULL: CommitCharge = { usedMb: 99_000, limitMb: 100_000 };

interface Run {
  readonly result: CliResult;
  readonly processes: FakeProcesses;
}

/** {@link TEAM} with a task due today starting a closed owner's reopen (`open.idle.reopenForDueToday`). */
const DUE_TODAY_TEAM: JsonRecord = { ...TEAM, open: { idle: { reopenForDueToday: true } } };

async function teamWithClosedAlpha(closed = true, config: JsonRecord = TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  if (closed) {
    await new SessionLog(kit.files, LOG).append(CLOSED);
  }
  return kit;
}

/** The host's process list a run reads; undefined when it cannot be listed. */
type Rows = readonly ProcessRow[] | undefined;

/** The list wrapped, so a run told the host cannot list (`rows: undefined`) is not taken for one given no list at all. */
interface Listed {
  readonly rows: Rows;
}

async function run(kit: CliHarness, argv: readonly string[], charge: CommitCharge = ROOM, processes = new FakeProcesses(), listed: Listed = { rows: [] }): Promise<Run> {
  const options: RunOptions = { processes, memory: new FakeHostMemory().lists(listed.rows, charge), probe: new FakePathProbe({ folders: [APP] }) };
  return { result: await kit.run(argv, options), processes };
}

const SESSIONS = { sessions: join(TEAM_HOME, 'state', 'sessions') };
/** Alpha's tab started by hand at 08:30, its Claude Code process started a minute before. */
const ALPHA_TAB: ProcessRow = { pid: 4100, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T08:29:00.000Z') };

async function recordAlpha(kit: CliHarness, extra: { readonly host?: string } = {}): Promise<void> {
  await new SessionRecordStore(kit.files, SESSIONS).write('alpha', { hostSession: CLAUDE_SESSION, claudePid: ALPHA_TAB.pid, at: '2030-01-08T08:30:00.000Z', ...extra });
}

/** The idle-pass reopens the run started, as `[session, team, project]`. */
function reopensStarted(processes: FakeProcesses): string[][] {
  return processes.hidden.filter((start) => start.args[1] === 'idle-open').map((start) => [start.args[2] ?? '', start.args[4] ?? '', start.args[6] ?? '']);
}

async function asksOf(kit: CliHarness): Promise<number> {
  return (await new WakeAsks(kit.files, ASKS).read('alpha')).length;
}

const WAKE_NOW = ['inbox', 'add', '--session', 'lead', '--to', 'alpha', '--text', 'Re-confirm #169 now.', '--wake', 'now'];

describe('inbox add --wake now to a session teamrig closed (#1581)', () => {
  it('closed, the host with room: posts the ask, starts its reopen at once, and says REOPENS, never WAKES', async () => {
    const kit = await teamWithClosedAlpha();
    const { result, processes } = await run(kit, WAKE_NOW);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const out = result.stdout.join('\n');
    assert.match(out, /^REOPENS alpha: it was closed, and its reopen started now for this line;/m);
    assert.doesNotMatch(out, /WAKES/);
    assert.deepEqual(reopensStarted(processes), [['alpha', 'app', APP]]);
    assert.equal(await asksOf(kit), 1, 'the ask the reopen quotes in its first prompt');
  });

  it('closed, no room on the host: says CLOSED and why, starts nothing, and keeps the ask for the next pass', async () => {
    const kit = await teamWithClosedAlpha();
    const { result, processes } = await run(kit, WAKE_NOW, FULL);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const out = result.stdout.join('\n');
    assert.match(out, /^CLOSED: alpha was not woken: no room on the host to reopen app-alpha.*; the idle pass tries again each minute, or run: teamrig open alpha$/m);
    assert.doesNotMatch(out, /WAKES|REOPENS/);
    assert.deepEqual(reopensStarted(processes), []);
    assert.equal(await asksOf(kit), 1);
  });

  it("counts a reopen, not a session that stays closed, among those that load the host (T7734)", async () => {
    const both = WAKE_NOW.map((arg) => (arg === 'alpha' ? 'alpha,bravo' : arg));
    const reopened = await run(await teamWithClosedAlpha(), both);
    assert.match(reopened.result.stdout.join('\n'), /^REOPENS alpha: [^]*^WAKES bravo [^]*^HOST CPU 100% idle, /m);
    const kept = await run(await teamWithClosedAlpha(), both, FULL);
    assert.match(kept.result.stdout.join('\n'), /^CLOSED: alpha was not woken: [^]*^WAKES bravo /m);
    assert.doesNotMatch(kept.result.stdout.join('\n'), /^HOST /m);
  });

  it('open and idle (never closed, or reopened since): WAKES as before, nothing started', async () => {
    for (const reopened of [false, true]) {
      const kit = await teamWithClosedAlpha(reopened);
      if (reopened) {
        await new SessionLog(kit.files, LOG).append({ kind: 'reopen', session: 'alpha', at: '2030-01-08T09:00:00.000Z' });
      }
      const { result, processes } = await run(kit, WAKE_NOW);
      assert.match(result.stdout.join('\n'), /^WAKES alpha if its tab is idle/m, `reopened: ${reopened}`);
      assert.deepEqual(reopensStarted(processes), []);
    }
  });

  it('a tab started by hand since the close (busy or not) counts as open: WAKES as before, nothing started', async () => {
    const kit = await teamWithClosedAlpha();
    await recordAlpha(kit);
    const { result, processes } = await run(kit, WAKE_NOW, ROOM, new FakeProcesses(), { rows: [ALPHA_TAB] });
    assert.match(result.stdout.join('\n'), /^WAKES alpha if its tab is idle/m);
    assert.deepEqual(reopensStarted(processes), []);
  });

  it('--wake-by to a closed session: the line waits for its time, said as CLOSED, nothing started now', async () => {
    const kit = await teamWithClosedAlpha();
    const { result, processes } = await run(kit, ['inbox', 'add', '--session', 'lead', '--to', 'alpha', '--text', 'Later.', '--wake-by', '2030-01-09 09:00']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stdout.join('\n'), /^CLOSED: alpha is closed, so this line waits: the idle pass reopens it for the line once it is due/m);
    assert.doesNotMatch(result.stdout.join('\n'), /WAKES/);
    assert.deepEqual(reopensStarted(processes), []);
  });

  it('with the idle pass off, a closed session is CLOSED: nothing reopens it but teamrig open', async () => {
    const kit = new CliHarness({ ...TEAM, open: { idle: { mode: 'off' } } });
    await new SessionLog(kit.files, LOG).append(CLOSED);
    const { result, processes } = await run(kit, WAKE_NOW);
    assert.match(result.stdout.join('\n'), /^CLOSED: alpha was not woken: open\.idle\.mode is off, so the idle pass reopens nothing; .* teamrig open alpha$/m);
    assert.deepEqual(reopensStarted(processes), []);
  });
});

// T6979: a session teamrig did not close whose tab is not running has nothing to take a wake ask, and the idle pass
// never reopens it, so the sender is told AWAY, never WAKES.
describe('inbox add --wake to a session with no running tab that teamrig did not close (T6979)', () => {
  it('a recorded tab no longer running: says AWAY, never WAKES, starts nothing and keeps the ask', async () => {
    for (const argv of [WAKE_NOW, ['inbox', 'add', '--session', 'lead', '--to', 'alpha', '--text', 'Later.', '--wake-by', '2030-01-09 09:00']]) {
      const kit = await teamWithClosedAlpha(false);
      await recordAlpha(kit);
      const { result, processes } = await run(kit, argv);
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      const out = result.stdout.join('\n');
      assert.match(out, /^AWAY: alpha has no running tab and teamrig did not close it, so nothing takes this wake until a tab of it starts; its line stays posted, or run: teamrig open alpha$/m, argv.join(' '));
      assert.doesNotMatch(out, /WAKES|REOPENS|CLOSED/, argv.join(' '));
      assert.deepEqual(reopensStarted(processes), []);
      assert.equal(await asksOf(kit), 1, 'the ask stays for its tab');
    }
  });

  it('its tab running, never started, or no process list: WAKES as before', async () => {
    const cases: readonly (readonly [string, boolean, Rows])[] = [
      ['running', true, [ALPHA_TAB]],
      ['never started', false, []],
      ['no process list', true, undefined],
    ];
    for (const [name, recorded, rows] of cases) {
      const kit = await teamWithClosedAlpha(false);
      if (recorded) {
        await recordAlpha(kit);
      }
      const { result } = await run(kit, WAKE_NOW, ROOM, new FakeProcesses(), { rows });
      const out = result.stdout.join('\n');
      assert.doesNotMatch(out, /AWAY/, name);
      assert.match(out, /^WAKES alpha if its tab is idle/m, name);
    }
  });

  it('a session of a hosted host (its record names one) is woken through its host program, never AWAY', async () => {
    const kit = await teamWithClosedAlpha(false);
    await recordAlpha(kit, { host: 'codex' });
    const { result } = await run(kit, WAKE_NOW);
    assert.doesNotMatch(result.stdout.join('\n'), /AWAY/);
  });

  it('its process taken by a later record of another session (a /clear onto it): AWAY', async () => {
    const kit = await teamWithClosedAlpha(false);
    await recordAlpha(kit);
    await new SessionRecordStore(kit.files, SESSIONS).write('bravo', { hostSession: CLAUDE_SESSION, claudePid: ALPHA_TAB.pid, at: '2030-01-08T08:40:00.000Z' });
    const { result } = await run(kit, WAKE_NOW, ROOM, new FakeProcesses(), { rows: [ALPHA_TAB] });
    assert.match(result.stdout.join('\n'), /^AWAY: alpha has no running tab/m);
  });
});

// T7746: a tab its launcher runs whose start hook wrote no record of it (a restore opens every tab at once) is running,
// as `open` reads it: a wake to it neither reopens a second tab beside it nor tells the sender it is away.
describe('inbox add --wake to a session whose launcher runs its tab with no record of it (T7746)', () => {
  /** Alpha's tab as its launcher runs it since 09:00, a Claude Code process its record never named. */
  const LAUNCHED: ProcessRow = { pid: 6700, parent: 20, bytes: 1, startedMs: Date.parse('2030-01-08T09:00:01.000Z') };

  function launchedAlpha(): FakeSessionProcesses {
    return new FakeSessionProcesses()
      .add({ pid: 10, parentPid: 1, name: 'WindowsTerminal.exe', commandLine: 'wt' }, Date.parse('2030-01-08T08:00:00.000Z'))
      .add({ pid: 20, parentPid: 10, name: 'node.exe', commandLine: 'node C:\\kit\\bin\\session-launch.mjs launch alpha --team app' }, Date.parse('2030-01-08T09:00:00.000Z'))
      .add({ pid: LAUNCHED.pid, parentPid: 20, name: 'claude.exe', commandLine: 'claude' }, LAUNCHED.startedMs);
  }

  async function wake(kit: CliHarness, sessionProcesses: FakeSessionProcesses): Promise<Run> {
    const processes = new FakeProcesses();
    const options: RunOptions = { processes, platform: 'win32', sessionProcesses, memory: new FakeHostMemory().lists([LAUNCHED], ROOM), probe: new FakePathProbe({ folders: [APP] }) };
    return { result: await kit.run(WAKE_NOW, options), processes };
  }

  it('closed by teamrig, then reopened by a restore whose start hook wrote nothing: WAKES, no second reopen', async () => {
    const kit = await teamWithClosedAlpha();
    const { result, processes } = await wake(kit, launchedAlpha());
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const out = result.stdout.join('\n');
    assert.match(out, /^WAKES alpha if its tab is idle/m);
    assert.doesNotMatch(out, /REOPENS|CLOSED/);
    assert.deepEqual(reopensStarted(processes), []);
  });

  it('its record names an ended Claude Code, its launcher runs a new one: WAKES, never AWAY', async () => {
    const kit = await teamWithClosedAlpha(false);
    await recordAlpha(kit);
    const { result } = await wake(kit, launchedAlpha());
    const out = result.stdout.join('\n');
    assert.match(out, /^WAKES alpha if its tab is idle/m);
    assert.doesNotMatch(out, /AWAY/);
  });

  it('no launcher runs it: a closed one still REOPENS, an ended record still says AWAY', async () => {
    const closed = await wake(await teamWithClosedAlpha(), new FakeSessionProcesses());
    assert.match(closed.result.stdout.join('\n'), /^REOPENS alpha/m);
    const away = await teamWithClosedAlpha(false);
    await recordAlpha(away);
    assert.match((await wake(away, new FakeSessionProcesses())).result.stdout.join('\n'), /^AWAY: alpha has no running tab/m);
  });
});

describe('a closed session whose reopen cannot start (#1581)', () => {
  it('says CLOSED with why when node is missing or the start fails, and keeps the ask for the next pass', async () => {
    const probe = await run(await teamWithClosedAlpha(), WAKE_NOW);
    const node = probe.processes.hidden[0]?.command ?? '';
    const outcomes = [
      [{ kind: 'missing' }, /its reopen did not start \(node was not found\)/],
      [{ kind: 'failed', error: 'spawn EACCES' }, /its reopen did not start \(spawn EACCES\)/],
    ] as const;
    for (const [outcome, why] of outcomes) {
      const kit = await teamWithClosedAlpha();
      const { result } = await run(kit, WAKE_NOW, ROOM, new FakeProcesses().onStart(node, outcome));
      const out = result.stdout.join('\n');
      assert.match(out, /^CLOSED: alpha was not woken: /m, outcome.kind);
      assert.match(out, why, outcome.kind);
      assert.doesNotMatch(out, /WAKES|REOPENS/, outcome.kind);
      assert.equal(await asksOf(kit), 1, outcome.kind);
    }
  });

  it('says CLOSED when its close names no folder, starting nothing', async () => {
    const kit = new CliHarness(TEAM);
    const { folder: _folder, ...noFolder } = CLOSED;
    await new SessionLog(kit.files, LOG).append(noFolder);
    const { result, processes } = await run(kit, WAKE_NOW);
    assert.match(result.stdout.join('\n'), /^CLOSED: alpha was not woken: its close names no folder to reopen it in;/m);
    assert.deepEqual(reopensStarted(processes), []);
  });
});

describe('a task due today handed to a session teamrig closed (#1581)', () => {
  const add = (due: string): readonly string[] => ['add', '--title', 'Re-confirm #169', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--due', due, '--session', 'lead'];

  it('posts a wake ask and starts its reopen at once, though p2 is past wake.priority', async () => {
    const kit = await teamWithClosedAlpha(true, DUE_TODAY_TEAM);
    const today = new Date(kit.clock.now()).toISOString().slice(0, 10);
    const { result, processes } = await run(kit, add(today));
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stderr.join('\n'), /^REOPENS alpha: it was closed, and its reopen started now for this line;.* \(T1 is due today\)$/m);
    assert.deepEqual(reopensStarted(processes), [['alpha', 'app', APP]]);
    assert.equal(await asksOf(kit), 1);
  });

  it('a task due a later day, or one for an open session, posts no ask and starts nothing', async () => {
    const later = await teamWithClosedAlpha(true, DUE_TODAY_TEAM);
    const tomorrow = new Date(later.clock.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const notToday = await run(later, add(tomorrow));
    assert.deepEqual([reopensStarted(notToday.processes), await asksOf(later)], [[], 0]);
    const open = await teamWithClosedAlpha(false, DUE_TODAY_TEAM);
    const today = new Date(open.clock.now()).toISOString().slice(0, 10);
    const notClosed = await run(open, add(today));
    assert.deepEqual([reopensStarted(notClosed.processes), await asksOf(open)], [[], 0]);
    assert.doesNotMatch(notClosed.result.stderr.join('\n'), /REOPENS|CLOSED/);
  });

  it('with open.idle.reopenForDueToday off, the default, posts the line alone: no ask, no reopen (#1584)', async () => {
    const kit = await teamWithClosedAlpha();
    const today = new Date(kit.clock.now()).toISOString().slice(0, 10);
    const { result, processes } = await run(kit, add(today));
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual([reopensStarted(processes), await asksOf(kit)], [[], 0]);
    assert.doesNotMatch(result.stderr.join('\n'), /REOPENS|CLOSED/);
  });

  it("from another team, reopens only for an adder inbox add --wake now lets wake the owner: a sibling team's lead, not its member (#1584)", async () => {
    const ops = { ...SUB_TEAMS['ops'], open: { idle: { reopenForDueToday: true } } };
    const closedOpsLead: CloseRecord = { ...CLOSED, session: 'lead' };
    const opsAsks = join(teamHomeOf('ops'), 'state', 'wake-asks');
    for (const [adder, wakes] of [['front', false], ['lead', true]] as const) {
      const kit = await treeHarness();
      await kit.files.write(teamConfigOf('ops'), formatConfig(ops));
      await new SessionLog(kit.files, join(teamHomeOf('ops'), 'state', 'session-log.jsonl')).append(closedOpsLead);
      const today = new Date(kit.clock.now()).toISOString().slice(0, 10);
      const argv = ['add', '--team', 'ops', '--owner', 'lead', '--title', 'Re-confirm #169', '--description', 'what and why', '--priority', 'p2', '--due', today, '--session', adder];
      const processes = new FakeProcesses();
      const options: RunOptions = { env: { TEAMRIG_TEAM: 'web' }, processes, memory: new FakeHostMemory().lists([], ROOM), probe: new FakePathProbe({ folders: [APP] }) };
      const result = await kit.run(argv, options);
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.match(kit.files.get(teamInboxOf('ops', 'lead')) ?? '', /: T1 is yours \(p2, due /, 'the line is posted');
      const stderr = result.stderr.join('\n');
      if (wakes) {
        assert.match(stderr, /^REOPENS ops\/lead: it was closed, and its reopen started now for this line;/m);
        assert.deepEqual([reopensStarted(processes).length, (await new WakeAsks(kit.files, opsAsks).read('lead')).length], [1, 1]);
      } else {
        assert.match(stderr, /^NOTE ops\/lead is closed and T1 is due today: its line is posted with no wake ask and no reopen, since web\/front may not wake it/m);
        assert.deepEqual([reopensStarted(processes), (await new WakeAsks(kit.files, opsAsks).read('lead')).length], [[], 0]);
      }
    }
  });
});

describe('right-now work handed to a session teamrig closed (T4414)', () => {
  const add = ['add', '--title', 'Fix the outage', '--description', 'what and why', '--priority', 'p0', '--owner', 'alpha', '--session', 'lead'];

  it('posts a wake ask and starts its reopen at once, with no due day and open.idle.reopenForDueToday off', async () => {
    const kit = await teamWithClosedAlpha();
    const { result, processes } = await run(kit, add);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const stderr = result.stderr.join('\n');
    assert.match(stderr, /^REOPENS alpha: it was closed, and its reopen started now for this line;.* \(T1 is a p0\)$/m);
    assert.doesNotMatch(stderr, /woken at its idle prompt/, 'a closed session has no idle prompt');
    assert.deepEqual(reopensStarted(processes), [['alpha', 'app', APP]]);
    assert.equal(await asksOf(kit), 1);
  });

  it("no room on the host: says CLOSED with its reopen first in the idle pass's line, and keeps the ask", async () => {
    const kit = await teamWithClosedAlpha();
    const { result, processes } = await run(kit, add, FULL);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stderr.join('\n'), /^CLOSED: alpha was not woken: no room on the host.*; the idle pass tries again each minute, its reopen first in the pass's line as right-now work, or run: teamrig open alpha \(T1 is a p0\)$/m);
    assert.deepEqual([reopensStarted(processes), await asksOf(kit)], [[], 1]);
  });

  it('for an open session, says the wake check wakes it at its idle prompt and starts nothing', async () => {
    const kit = await teamWithClosedAlpha(false);
    const { result, processes } = await run(kit, add);
    assert.match(result.stderr.join('\n'), /^NOTE alpha is woken at its idle prompt for T1, a p0, so no --wake now is needed$/m);
    assert.deepEqual([reopensStarted(processes), await asksOf(kit)], [[], 0]);
  });
});

describe('one reopen per closed session at a time (#1584)', () => {
  it('two wakes close together start one reopen; the second says the first is under way', async () => {
    const kit = await teamWithClosedAlpha();
    const processes = new FakeProcesses();
    const first = await run(kit, WAKE_NOW, ROOM, processes);
    kit.clock.advance(1000);
    const second = await run(kit, ['inbox', 'add', '--session', 'bravo', '--to', 'alpha', '--text', 'And #170.', '--wake', 'now'], ROOM, processes);
    assert.equal(second.result.code, EXIT.ok, second.result.stderr.join('\n'));
    assert.match(first.result.stdout.join('\n'), /^REOPENS alpha: it was closed, and its reopen started now for this line;/m);
    assert.match(second.result.stdout.join('\n'), /^REOPENS alpha: it was closed, and its reopen started a moment ago is still under way, so none started for this line;/m);
    assert.deepEqual(reopensStarted(processes), [['alpha', 'app', APP]]);
    assert.equal(await asksOf(kit), 2, 'each line keeps its ask');
  });

  it('a close the pass made a moment ago is no reopen under way: says CLOSED with why, starts none, keeps the ask', async () => {
    const kit = await teamWithClosedAlpha();
    const now = kit.clock.now();
    await kit.files.write(join(TEAM_HOME, 'state', 'idle-pass.json'), formatIdlePassState({ at: now, kinds: {}, pending: { alpha: { act: 'close', at: now - 30_000 } } }));
    const { result, processes } = await run(kit, WAKE_NOW);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const out = result.stdout.join('\n');
    assert.match(out, /^CLOSED: alpha was not woken: its close a moment ago is still settling; the idle pass tries again each minute, or run: teamrig open alpha$/m);
    assert.doesNotMatch(out, /WAKES|REOPENS/);
    assert.deepEqual(reopensStarted(processes), []);
    assert.equal(await asksOf(kit), 1);
  });

  it('starts another once the pending reopen is older than its hold, the session still closed', async () => {
    const kit = await teamWithClosedAlpha();
    const processes = new FakeProcesses();
    await run(kit, WAKE_NOW, ROOM, processes);
    kit.clock.advance(IDLE_ACT_HOLD_MS);
    await run(kit, WAKE_NOW, ROOM, processes);
    assert.equal(reopensStarted(processes).length, 2);
  });
});
