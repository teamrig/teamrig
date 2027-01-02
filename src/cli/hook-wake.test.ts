import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { Burst } from '../budget/burst-record.ts';
import { BurstLog } from '../budget/burst-log.ts';
import { projectTranscriptPath } from '../adapters/hosts/claude-code/transcript-layout.ts';
import { MeterLog } from '../budget/calibration.ts';
import { defaultSnapshotDir, formatSnapshot } from '../budget/snapshot.ts';
import type { RateLimits } from '../ports/host/index.ts';
import { formatConfig } from '../config/load.ts';
import type { Files } from '../core/files.ts';
import { formatRunRecord, RUN_RECORD_FORMAT, runRecordPathOf } from '../delivery/detached-runs.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { ENV } from '../core/home.ts';
import { toJsonlLine } from '../core/jsonl.ts';
import { inboxLineOf } from '../inbox/inbox.ts';
import { lineHash } from '../inbox/line-hash.ts';
import type { RunRequest } from '../open/processes.ts';
import { LastTypedStore } from '../sessions/last-typed.ts';
import { SessionLog } from '../sessions/log.ts';
import { formatTabNeed } from '../tabs/need.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { LookSchedule } from '../mod/look-schedule.ts';
import { FakePathProbe, FakeProcesses } from '../testing/fake-processes.ts';
import { EXIT } from './runtime.ts';
import { formatIdlePassState, IDLE_PASS_LOG_EVERY_MS, passedState, TREE_PASS_AFTER_MS } from './idle-pass-log.ts';
import { HELD_LOOK_MS } from './commands/hook-restart.ts';
import { DAY_PROBE_RECHECK_MS, RESTART_NEXT_LINE, RESTART_RECHECK_MS, RESTART_WAKE_GRACE_MS } from './commands/hook-wake.ts';
import { GIVE_UP_MS } from '../refresh/restart.ts';
import type { RefreshState, RestartRequest } from '../refresh/state.ts';
import { RefreshStore } from '../refresh/store.ts';
import { formatLoginMarker, LOGIN_PROBE_STALE_MS, LOGIN_RETRY_GAP_MS, loginMarkerPath, parseLoginMarker, type LoginMarker } from '../restore/login.ts';
import { dayProbePath, formatDayProbe, parseDayProbe, type DayProbe } from '../restore/day-probe.ts';
import type { RestoreEntry } from '../restore/entry.ts';
import { RestoreRegistry, restoreLogPath, restoreSessionsDir, sessionFileIn } from '../restore/registry.ts';
import { HOLDING_BUDGET, holdAlpha, meterDearDay, meterToday, PACE_HOLD_BUDGET, runAheadOfPace, stopTheWeek, storeTaskSpend } from '../testing/budget-hold.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { APP, AUTO_RESTART_TEAM, CliHarness, EVENTS_PATH, KIT, TEAM, TEAM_HOME, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { holdFileLock } from '../testing/held-file-lock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { steplessHost } from '../testing/shipped-steps.ts';
import { testPaths } from '../testing/host.ts';
import { teamConfigOf, teamHomeOf, teamInboxOf } from '../testing/team-tree.ts';
import { recordingRunner, WAKING_HOST, WAKING_PROGRAM, wakingHosts } from '../testing/waking-host.ts';
import { PUT_BACK_GRACE_MS, WakeAsks } from '../wake/asks.ts';
import { WakePrompts, type WakePrompt } from '../wake/prompts.ts';
import type { ProgramRequest } from '../core/program-runner.ts';
import { PromptMarks, promptMarksDir } from '../restore/prompt-marks.ts';

const ALPHA_TAB = '0123abcd-0000-4000-8000-0000000000a1';
const OTHER_TAB = '0123abcd-0000-4000-8000-0000000000b9';
const LEAD_TAB = '0123abcd-0000-4000-8000-0000000000d4';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const WAKE_LOG = join(TEAM_HOME, 'state', 'wakes.jsonl');
const ALPHA_LOCK = join(TEAM_HOME, 'state', 'wake', 'alpha.lock');
const ASKS = join(TEAM_HOME, 'state', 'wake-asks');
const RESTART_LOG = join(TEAM_HOME, 'state', 'refresh', 'restarts.jsonl');
/** What a waiting tab of the session watches: the register, and the session's asks folder. */
const watchOf = (id = 'alpha'): readonly string[] => [EVENTS_PATH, join(ASKS, id), join(KIT, 'host.lock.held-wakes', `app.${id}.go`)];

function payload(extra: JsonRecord = {}, tab = ALPHA_TAB): string {
  return JSON.stringify({ session_id: tab, cwd: APP, ...extra });
}

function answerOf(result: CliResult): unknown {
  assert.equal(result.code, 0);
  assert.equal(result.stdout.length, 1);
  return JSON.parse(result.stdout[0] ?? '');
}

/** What wakes a tab is told apart from whether the host has CPU for it, whose first read takes two seconds of the clock: 'hook wake-check on a full host' has the ceiling on. */
const CEILING_OFF: JsonRecord = { host: { cpuMaxPct: 100 } };

/** A team whose `alpha` read its inbox from ALPHA_TAB, so that tab is alpha. */
async function teamWithAlphaTab(config: JsonRecord = TEAM): Promise<CliHarness> {
  const kit = new CliHarness({ ...CEILING_OFF, ...config });
  await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } });
  return kit;
}

function hand(kit: CliHarness, title: string, priority: string, by = 'lead'): Promise<CliResult> {
  return kit.run(['add', '--title', title, '--description', 'what and why', '--priority', priority, '--owner', 'alpha', '--session', by]);
}

function check(kit: CliHarness, transcripts = new MemoryTranscripts()): Promise<CliResult> {
  return kit.run(['hook', 'wake-check'], { stdin: payload(), transcripts });
}

/** Alpha with its handover written, waiting for its fresh start. */
const READY: RefreshState = { phase: 'ready', task: 'T1', at: '2026-01-01T00:00:00.000Z', tokens: 300_000, noticed: true, transcript: null, claudePid: 4100 };

/** The check (pid 7000) run through a shell by Claude Code (6900). */
const UNDER_CLAUDE = (): FakeSessionProcesses =>
  new FakeSessionProcesses(7000)
    .add({ pid: 7000, parentPid: 6900, name: 'bash.exe', commandLine: 'bash -c "node main.js hook wake-check"' })
    .add({ pid: 6900, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });

/**
 * A team whose alpha has p1 work handed after its last check while its restart, asked for `request`'s tab twice the
 * give-up window ago, never came: the runner died. `ready`: alpha still waits for that fresh start.
 */
async function deadRestart(config: JsonRecord, request: Partial<RestartRequest> = {}, ready = true): Promise<{ readonly kit: CliHarness; readonly store: RefreshStore }> {
  const kit = await teamWithAlphaTab({ ...config, wake: { batchSeconds: 0 } });
  const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
  await check(kit);
  const left = new Date(kit.clock.now() - 2 * GIVE_UP_MS).toISOString();
  await store.setRestart('alpha', { phase: 'pending', at: left, pid: 4100, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: true, effort: null, ...request });
  await store.setState('alpha', ready ? READY : { phase: 'refreshed', task: 'T1', at: left });
  await hand(kit, 'Fix the login', 'p1');
  return { kit, store };
}

function checkUnder(kit: CliHarness, processes: FakeProcesses, sessionProcesses = UNDER_CLAUDE()): Promise<CliResult> {
  return kit.run(['hook', 'wake-check'], { stdin: payload(), transcripts: new MemoryTranscripts(), processes, sessionProcesses });
}

/** The automatic restart on, and work woken for as soon as it is handed. */
const PARKED_TEAM: JsonRecord = { ...AUTO_RESTART_TEAM, wake: { batchSeconds: 0 } };

/**
 * A team whose alpha, past its first check, wrote its handover with no work to follow, so its Stop hook held the
 * restart back for work in `tab` (T1383). `ready`: alpha still waits for that fresh start.
 */
async function parkedRestart(config: JsonRecord, tab = ALPHA_TAB, ready = true): Promise<{ readonly kit: CliHarness; readonly store: RefreshStore }> {
  const kit = await teamWithAlphaTab(config);
  const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
  await check(kit);
  const at = new Date(kit.clock.now()).toISOString();
  await store.setParked('alpha', { at, hostSession: tab, transcript: null, cwd: null, supervised: true, effort: null });
  await store.setState('alpha', ready ? READY : { phase: 'refreshed', task: 'T1', at });
  return { kit, store };
}

/** Files where `path` is removed right after its first read, as by a prompt's hook running beside the check. */
class DroppedAfterFirstRead extends FaultyFiles {
  private readonly disk: Files;
  private readonly dropped: string;

  constructor(disk: Files, dropped: string) {
    super(disk);
    this.disk = disk;
    this.dropped = dropped;
  }

  override async read(path: string): Promise<string | undefined> {
    const text = await super.read(path);
    if (path === this.dropped && text !== undefined) {
      await this.disk.remove(path);
    }
    return text;
  }
}

/** The wake prompt kept for alpha's turn log (src/wake/prompts.ts). */
function keptPrompt(kit: CliHarness): Promise<WakePrompt | undefined> {
  return new WakePrompts(kit.files, join(TEAM_HOME, 'state', 'wake')).read('alpha');
}

async function logLines(kit: CliHarness, path = WAKE_LOG): Promise<unknown[]> {
  const text = (await kit.files.read(path)) ?? '';
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line));
}

describe('hook wake-check', () => {
  it('takes what is there at the first check, then wakes once for p1 work handed meanwhile, after the batch', async () => {
    const kit = await teamWithAlphaTab();
    await hand(kit, 'Old work', 'p1');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
    await hand(kit, 'Fix the login', 'p1');
    const start = kit.clock.now();
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: start + 120 * SECOND });
    kit.clock.advance(120 * SECOND);
    const transcripts = new MemoryTranscripts();
    transcripts.set(join(USER_HOME, '.claude', 'projects', 'work-app', `${ALPHA_TAB}.jsonl`), '{}\n', kit.clock.now() - 5 * MINUTE);
    const text =
      'New work was handed to you while this tab was idle: T2 "Fix the login" (p1). ' +
      'Start a work block (`teamrig start --session alpha`) and work your list in plan order. This wake costs at least about 27k W for the first call, warm cache; whole turns usually cost more.';
    assert.deepEqual(answerOf(await check(kit, transcripts)), { kind: 'wake', ids: ['T2'], text, toast: 'teamrig woke this tab for T2 (at least about 27k W for the first call, warm cache; whole turns usually cost more)' });
    assert.deepEqual(await logLines(kit), [
      { v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: ['T2'], w: 27_000, cold: false },
    ]);
    assert.deepEqual(await keptPrompt(kit), { tab: ALPHA_TAB, text }, 'kept for the turn log');
    kit.clock.advance(60 * MINUTE);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'never twice for one task');
  });

  it("keeps the wake prompt with turnLog off too, so the last-typed mark does not move to it (T5388), a restart it cancels is logged as its (#706), and marks it as teamrig's for its tab (#921)", async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, turnLog: { enabled: false } });
    await check(kit);
    await hand(kit, 'Fix the login', 'p1');
    await check(kit);
    kit.clock.advance(120 * SECOND);
    const woke = answerOf(await check(kit));
    assert.ok(isRecord(woke) && woke['kind'] === 'wake', 'it woke');
    assert.deepEqual(await keptPrompt(kit), { tab: ALPHA_TAB, text: woke['text'] });
    const prompted = await kit.run(['hook', 'inbox-reminder'], { env: { TEAMRIG_SESSION: 'alpha' }, stdin: JSON.stringify({ session_id: ALPHA_TAB, cwd: APP, prompt: woke['text'] }) });
    assert.equal(prompted.code, EXIT.ok, prompted.stderr.join('\n'));
    assert.equal(await new LastTypedStore(kit.files, KIT).read(), undefined, "teamrig's wake leaves the last-typed record as it was");
    assert.equal(await new PromptMarks(kit.files, promptMarksDir(KIT)).read({ tab: ALPHA_TAB }), woke['text']);
  });

  it('never wakes for less urgent work by default, and wakes for p2 when wake.priority is 2, costed cold with no transcript', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 2, batchSeconds: 0 }, budget: { weeklyLimitW: 1_000_000_000 } });
    await check(kit);
    await hand(kit, 'Tidy the docs', 'p3');
    await hand(kit, 'Ship the page', 'p2');
    const woke = answerOf(await check(kit));
    assert.ok(typeof woke === 'object' && woke !== null && 'toast' in woke);
    assert.equal(woke.toast, 'teamrig woke this tab for T2 (at least about 210k W for the first call, cold, 0.02% of the week; whole turns usually cost more)');
    assert.deepEqual(await logLines(kit), [
      { v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: ['T2'], w: 210_000, cold: true, weekPct: 0.021 },
    ]);
  });

  it('costs the wake at the W per percent learned from the meter log, ahead of budget.weeklyLimitW', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 2, batchSeconds: 0 }, budget: { weeklyLimitW: 1_000_000_000 } });
    const now = kit.clock.now();
    const log = new MeterLog(kit.files, join(TEAM_HOME, 'state', 'usage', 'meter-log.jsonl'));
    const period = { start: now - 24 * 60 * MINUTE, end: now + 6 * 24 * 60 * MINUTE, forecastPct: undefined };
    await log.append({ ...period, at: now - 120 * MINUTE, usedPct: 5, w: 100_000_000 }, now);
    await log.append({ ...period, at: now - 60 * MINUTE, usedPct: 15, w: 300_000_000 }, now);
    await check(kit);
    await hand(kit, 'Ship the page', 'p2');
    const woke = answerOf(await check(kit));
    assert.ok(typeof woke === 'object' && woke !== null && 'toast' in woke);
    assert.equal(woke.toast, 'teamrig woke this tab for T1 (at least about 210k W for the first call, cold, 0.01% of the week; whole turns usually cost more)');
    assert.deepEqual(await logLines(kit), [
      { v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: ['T1'], w: 210_000, cold: true, weekPct: 0.0105 },
    ]);
  });

  it("costs the wake at its own team's lines of the meter log, never another team's on the account (T1669)", async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 2, batchSeconds: 0 }, budget: { weeklyLimitW: 1_000_000_000 } });
    const now = kit.clock.now();
    const log = new MeterLog(kit.files, join(TEAM_HOME, 'state', 'usage', 'meter-log.jsonl'));
    const period = { start: now - 24 * 60 * MINUTE, end: now + 6 * 24 * 60 * MINUTE, forecastPct: undefined };
    for (const [team, wPerPct] of [['web', 5_000_000], ['app', 20_000_000]] as const) {
      await log.append({ ...period, team, at: now - 120 * MINUTE, usedPct: 5, w: 5 * wPerPct }, now);
      await log.append({ ...period, team, at: now - 60 * MINUTE, usedPct: 15, w: 15 * wPerPct }, now);
    }
    await check(kit);
    await hand(kit, 'Ship the page', 'p2');
    const woke = answerOf(await check(kit));
    assert.ok(typeof woke === 'object' && woke !== null && 'toast' in woke);
    assert.equal(woke.toast, 'teamrig woke this tab for T1 (at least about 210k W for the first call, cold, 0.01% of the week; whole turns usually cost more)', "web's 5M W per percent would say 0.04%");
  });

  it("costs the wake at today's W per percent, as the budget table prices today's rows, on a day dearer than its week (T1138)", async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 2, batchSeconds: 0 }, budget: { weeklyLimitW: 1_000_000_000 } });
    await meterDearDay(kit, 'alpha', ALPHA_TAB);
    await check(kit);
    await hand(kit, 'Ship the page', 'p2');
    const woke = answerOf(await check(kit));
    assert.ok(typeof woke === 'object' && woke !== null && 'toast' in woke);
    assert.equal(woke.toast, 'teamrig woke this tab for T1 (at least about 210k W for the first call, cold, 0.04% of the week; whole turns usually cost more)', 'the week rate would say 0.02%');
    assert.deepEqual(await logLines(kit), [
      { v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: ['T1'], w: 210_000, cold: true, weekPct: 0.042 },
    ]);
  });

  it('wakes for p1 only in quiet hours, whatever wake.priority says', async () => {
    const budget = { enabled: true, overAction: 'ask', quietHours: { startUtc: '09:00', endUtc: '11:00', action: 'ask' } };
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 2, batchSeconds: 0 }, budget });
    await check(kit);
    await hand(kit, 'Ship the page', 'p2');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
    await hand(kit, 'Fix the outage', 'p1');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T2"]'), true);
  });

  it('wakes once for a pile of wake.pileUpTasks p2 tasks below wake.priority, and not for one fewer (T6895)', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 1, batchSeconds: 0, pileUpTasks: 3, pileUpHours: 0 } });
    await check(kit);
    await hand(kit, 'Tidy the page', 'p2');
    await hand(kit, 'Tidy the menu', 'p2');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
    await hand(kit, 'Tidy the footer', 'p2');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1","T2","T3"]'), true);
  });

  it('wakes for no pile below wake.priority in quiet hours, where only urgent work wakes (T6895)', async () => {
    const budget = { enabled: true, overAction: 'ask', quietHours: { startUtc: '09:00', endUtc: '11:00', action: 'ask' } };
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 1, batchSeconds: 0, pileUpTasks: 3, pileUpHours: 0 }, budget });
    await check(kit);
    for (const title of ['Tidy the page', 'Tidy the menu', 'Tidy the footer']) {
      await hand(kit, title, 'p2');
    }
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
  });

  it('wakes for p0 only in quiet hours that block, since a woken p1 turn chain would run on until the morning (T2504)', async () => {
    const budget = { enabled: true, overAction: 'ask', quietHours: { startUtc: '09:00', endUtc: '11:00', action: 'block' } };
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 2, batchSeconds: 0 }, budget });
    await check(kit);
    await hand(kit, 'Fix the outage', 'p1');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
    await hand(kit, 'Stop the outage', 'p0');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T2"]'), true);
  });

  it('wakes for p0 only while its budget holds it, and for the work held back once the hold ends (T1159)', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 }, budget: HOLDING_BUDGET });
    await holdAlpha(kit, ALPHA_TAB, LEAD_TAB);
    await check(kit);
    await hand(kit, 'Ship the page', 'p1');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'the budget stop lets only p0 go on');
    await hand(kit, 'Stop the outage', 'p0');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T2"]'), true);
    kit.clock.advance(24 * 60 * MINUTE);
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true, "a new day's budget ends the hold");
  });

  it('wakes for p0 only under the pace hold, and for the work held back once the line catches up the same day (T8400)', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 }, budget: PACE_HOLD_BUDGET });
    await runAheadOfPace(kit);
    await check(kit);
    await hand(kit, 'Ship the page', 'p1');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'the pace hold lets only p0 go on, even with overAction warn');
    await hand(kit, 'Stop the outage', 'p0');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T2"]'), true);
    kit.clock.advance(3 * 60 * MINUTE);
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake"'), false, 'still more than endPts ahead');
    kit.clock.advance(2 * 60 * MINUTE);
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true, 'the line came within endPts');
  });

  it("wakes for blocker work alone under the week's stop, a p0 waiting for the reset (T5393)", async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 }, budget: { enabled: true, weeklyLimitW: 1_000_000_000, overAction: 'warn' } });
    await stopTheWeek(kit);
    await check(kit);
    await hand(kit, 'Stop the outage', 'p0');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'the week stop holds a p0, even with overAction warn');
    await hand(kit, 'Unblock the release', 'blocker');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T2"]'), true);
  });

  it("holds a p0 under the week's stop from a whole-percent status line below the next percent (T6258)", async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 }, budget: { enabled: true, weeklyLimitW: 1_000_000_000, overAction: 'warn' } });
    // The status line shows 99: the use may be anywhere below 100, so a stop line at 99.5 holds while nothing reads it closer.
    await stopTheWeek(kit, 99);
    await check(kit);
    await hand(kit, 'Stop the outage', 'p0');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
  });

  it('wakes for p0 below the week stop, under an overAction warn that holds nothing else (T5393)', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 }, budget: { enabled: true, weeklyLimitW: 1_000_000_000, overAction: 'warn' } });
    await check(kit);
    await hand(kit, 'Stop the outage', 'p0');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
  });

  it("holds a session whose daily budget the wake's own turn would pass, though it spent nothing today (T1322)", async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 }, budget: { ...HOLDING_BUDGET, sessions: { alpha: { share: 0 } } } });
    await meterToday(kit, [{ id: 'lead', tab: LEAD_TAB, w: 150_000_000 }]);
    await check(kit);
    await hand(kit, 'Ship the page', 'p1');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'its budget of 0 has no room for the cold wake');
    kit.clock.advance(24 * 60 * MINUTE);
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true, "a new day's room ends the hold");
  });

  it('wakes the owner once when the time wait of a task below wake.priority passes, the wait being its own appointment (#2993)', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 1, batchSeconds: 0 } });
    await hand(kit, 'Ship the page', 'p2');
    assert.equal((await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'time:2030-01-08 10:20', '--note', 'after the window', '--session', 'alpha'])).code, EXIT.ok);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
    kit.clock.advance(30 * MINUTE);
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
    kit.clock.advance(30 * MINUTE);
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake"'), false, 'one cleared wait wakes it once');
  });

  it('keeps quiet hours over a cleared wait below their cap (#2993)', async () => {
    const budget = { enabled: true, overAction: 'ask', quietHours: { startUtc: '09:00', endUtc: '11:00', action: 'ask' } };
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { priority: 1, batchSeconds: 0 }, budget });
    await hand(kit, 'Ship the page', 'p2');
    await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'time:2030-01-08 10:20', '--note', 'after the window', '--session', 'alpha']);
    await check(kit);
    kit.clock.advance(30 * MINUTE);
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake"'), false);
  });

  it("ignores the session's own task and work that waits on an unfinished task", async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 } });
    await check(kit);
    await hand(kit, 'My own idea', 'p1', 'alpha');
    await hand(kit, 'First step', 'p2');
    await kit.run(['add', '--title', 'Second step', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--after', 'T2', '--session', 'lead']);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
  });

  it("never wakes the lead while the owner's daily meeting is open, and wakes it for the work handed meanwhile after", async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } });
    const leadCheck = () => kit.run(['hook', 'wake-check'], { stdin: payload() });
    await leadCheck();
    assert.equal((await kit.run(['meeting', 'start', '--session', 'lead'])).code, EXIT.ok);
    await kit.run(['add', '--title', 'Decide the outage fix', '--description', 'what and why', '--priority', 'p1', '--owner', 'lead', '--session', 'alpha']);
    kit.clock.advance(10 * MINUTE);
    assert.deepEqual(answerOf(await leadCheck()), { kind: 'wait', watch: watchOf('lead'), asks: join(ASKS, 'lead'), recheckAt: null });
    assert.equal((await kit.run(['meeting', 'end', '--session', 'lead'])).code, EXIT.ok);
    const start = kit.clock.now();
    assert.deepEqual(answerOf(await leadCheck()), { kind: 'wait', watch: watchOf('lead'), asks: join(ASKS, 'lead'), recheckAt: start + 120 * SECOND });
    kit.clock.advance(120 * SECOND);
    assert.equal((await leadCheck()).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
  });

  it('never wakes a session while its automatic restart may act, whose prompt would cancel it, and wakes it for the work after (T980)', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 } });
    const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    const request: RestartRequest = { phase: 'pending', at: new Date(kit.clock.now()).toISOString(), pid: 4100, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: false, effort: null };
    await check(kit);
    await store.setRestart('alpha', request);
    await hand(kit, 'Fix the login', 'p1');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS });
    await store.setRestart('alpha', { ...request, phase: 'ending' });
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS }, 'ending too');
    await store.clearRestart('alpha');
    const woke = answerOf(await check(kit));
    assert.ok(isRecord(woke) && woke['kind'] === 'wake' && typeof woke['text'] === 'string');
    assert.deepEqual(woke['ids'], ['T1']);
    assert.equal(woke['text'].includes(RESTART_NEXT_LINE), false, 'a plain wake says no restart comes next');
    assert.deepEqual(await keptPrompt(kit), { tab: ALPHA_TAB, text: woke['text'] });
  });

  it('wakes through a restart still pending past the grace, its prompt marked to keep the restart; inside the grace or while ending it holds (#2996)', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 } });
    const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    const request: RestartRequest = { phase: 'pending', at: new Date(kit.clock.now()).toISOString(), pid: 4100, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: false, effort: null };
    await check(kit);
    await store.setRestart('alpha', request);
    await hand(kit, 'Fix the login', 'p0');
    kit.clock.advance(RESTART_WAKE_GRACE_MS - SECOND);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS }, 'inside the grace');
    kit.clock.advance(SECOND);
    await store.setRestart('alpha', { ...request, phase: 'ending' });
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS }, 'ending the session');
    await store.setRestart('alpha', request);
    const woke = answerOf(await check(kit));
    assert.ok(isRecord(woke) && woke['kind'] === 'wake' && typeof woke['text'] === 'string', 'past the grace it wakes');
    assert.deepEqual(woke['ids'], ['T1']);
    assert.ok(woke['text'].endsWith(`\n${RESTART_NEXT_LINE}`), 'it tells the woken turn its restart runs when the turn ends');
    assert.deepEqual(await keptPrompt(kit), { tab: ALPHA_TAB, text: woke['text'], throughRestart: request.at }, 'marked as sent through the restart, the line kept too');
    const prompted = await kit.run(['hook', 'inbox-reminder'], { env: { TEAMRIG_SESSION: 'alpha' }, stdin: JSON.stringify({ session_id: ALPHA_TAB, cwd: APP, prompt: woke['text'] }) });
    assert.equal(prompted.code, EXIT.ok, prompted.stderr.join('\n'));
    assert.deepEqual(await store.restart('alpha'), request, 'its prompt leaves the restart pending, to act after the turn');
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'one wake');
  });

  it('wakes a session whose restart request is older than any restart that could act on it, with the automatic restart off', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 } });
    const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await check(kit);
    const left = new Date(kit.clock.now() - 2 * GIVE_UP_MS).toISOString();
    await store.setRestart('alpha', { phase: 'pending', at: left, pid: 4100, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: false, effort: null });
    await store.setState('alpha', READY);
    await hand(kit, 'Fix the login', 'p1');
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
  });

  it('wakes for an urgent line once it is a batch old, then logs and removes it', async () => {
    const kit = await teamWithAlphaTab();
    const asks = new WakeAsks(kit.files, ASKS);
    await check(kit);
    await asks.post('alpha', { from: 'teamrig', text: 'The idle pass closed bravo.', at: kit.clock.now() });
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + 120 * SECOND });
    kit.clock.advance(120 * SECOND);
    const woke = answerOf(await check(kit));
    assert.ok(typeof woke === 'object' && woke !== null && 'text' in woke && 'toast' in woke && 'ids' in woke);
    assert.deepEqual(woke.ids, []);
    assert.match(String(woke.text), /^Urgent lines were posted for you while this tab was idle; act on each now:\n- \d\d:\d\d \w+ teamrig: The idle pass closed bravo\.\nThis wake costs at least about 210k W for the first call, cold; whole turns usually cost more\.$/);
    assert.equal(woke.toast, 'teamrig woke this tab for an urgent line from teamrig (at least about 210k W for the first call, cold; whole turns usually cost more)');
    assert.deepEqual(await logLines(kit), [{ v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: [], w: 210_000, cold: true, asks: 1 }]);
    assert.deepEqual(await asks.read('alpha'), []);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'never twice for one line');
  });

  it("spends the idle pass's quiet line once its tab ran a turn after it, and wakes for one the tab sat quiet through (T7657)", async () => {
    for (const turned of [false, true]) {
      const kit = await teamWithAlphaTab();
      await check(kit);
      const asks = new WakeAsks(kit.files, ASKS);
      const at = kit.clock.now();
      await asks.post('alpha', { from: 'teamrig', text: 'The idle pass found you quiet with work you can start: T1.', at, quiet: true });
      kit.clock.advance(120 * SECOND);
      // A refreshed tab starts on its handover, not a prompt, so only its transcript says it worked meanwhile.
      const transcripts = new MemoryTranscripts();
      transcripts.set(join(USER_HOME, '.claude', 'projects', 'work-app', `${ALPHA_TAB}.jsonl`), '{}\n', turned ? at + MINUTE : at - MINUTE);
      const answer = answerOf(await check(kit, transcripts));
      if (turned) {
        assert.deepEqual(answer, { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
      } else {
        assert.ok(typeof answer === 'object' && answer !== null && 'text' in answer);
        assert.match(String(answer.text), /teamrig: The idle pass found you quiet with work you can start: T1\./);
      }
      assert.deepEqual(await asks.read('alpha'), [], `turned: ${turned}`);
    }
  });

  it('wakes for an unread urgent line, but never lists one already read through the inbox', async () => {
    for (const read of [false, true]) {
      const kit = await teamWithAlphaTab();
      await check(kit);
      const asks = new WakeAsks(kit.files, ASKS);
      // Several urgent lines posted as `inbox add --wake now` does: the inbox line, then a plain ask.
      for (const text of ['Merge T6.', 'Deploy T7.']) {
        assert.equal((await kit.run(['inbox', 'add', '--to', 'alpha', '--text', text, '--session', 'bravo'])).code, EXIT.ok);
        await asks.post('alpha', { from: 'bravo', text, at: kit.clock.now() });
        kit.clock.advance(MINUTE);
      }
      if (read) {
        // Read in an earlier turn; the session is then resumed, and only the idle wake is evaluated.
        assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'])).code, EXIT.ok);
      }
      kit.clock.advance(120 * SECOND);
      const answer = answerOf(await check(kit));
      if (read) {
        assert.deepEqual(answer, { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
      } else {
        assert.ok(typeof answer === 'object' && answer !== null && 'text' in answer);
        assert.match(String(answer.text), /bravo: Merge T6\.\n- \d\d:\d\d \w+ bravo: Deploy T7\./);
      }
      assert.deepEqual(await asks.read('alpha'), [], `read: ${read}`);
    }
  });

  it('wakes for an urgent line and the work handed with it in one wake, and for the next line with no gap since', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 } });
    await check(kit);
    await hand(kit, 'Fix the login', 'p1');
    await new WakeAsks(kit.files, ASKS).post('alpha', { from: 'teamrig', text: 'The idle pass closed bravo.', at: kit.clock.now() });
    const woke = answerOf(await check(kit));
    assert.ok(typeof woke === 'object' && woke !== null && 'text' in woke && 'toast' in woke && 'ids' in woke);
    assert.deepEqual(woke.ids, ['T1']);
    assert.match(String(woke.text), /teamrig: The idle pass closed bravo\.\nNew work was handed to you while this tab was idle: T1 "Fix the login" \(p1\)\./);
    assert.equal(woke.toast, 'teamrig woke this tab for T1 and an urgent line from teamrig (at least about 210k W for the first call, cold; whole turns usually cost more)');
    await new WakeAsks(kit.files, ASKS).post('alpha', { from: 'bravo', text: 'Bravo has a reply waiting.', at: kit.clock.now() });
    assert.equal((await check(kit)).stdout[0]?.includes('"toast":"teamrig woke this tab for an urgent line from bravo'), true, 'wake.minGapMinutes holds no line');
  });

  it('wakes for a --wake-by line at its time while it is unseen, looking again then, and drops one read before', async () => {
    for (const read of [false, true]) {
      const kit = await teamWithAlphaTab();
      await check(kit);
      const text = 'Answer on T7.';
      assert.equal((await kit.run(['inbox', 'add', '--to', 'alpha', '--text', text, '--session', 'bravo'])).code, EXIT.ok);
      const at = kit.clock.now();
      const asks = new WakeAsks(kit.files, ASKS);
      await asks.post('alpha', { from: 'bravo', text, at, by: { at: at + 10 * MINUTE, line: lineHash(inboxLineOf(new Date(at), 'bravo', text)) } });
      assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: at + 10 * MINUTE });
      if (read) {
        assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'])).code, EXIT.ok);
      }
      kit.clock.advance(10 * MINUTE);
      const answer = answerOf(await check(kit));
      if (read) {
        assert.deepEqual(answer, { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
      } else {
        assert.ok(typeof answer === 'object' && answer !== null && 'toast' in answer);
        assert.equal(answer.toast, 'teamrig woke this tab for an urgent line from bravo (at least about 210k W for the first call, cold; whole turns usually cost more)');
      }
      assert.deepEqual(await asks.read('alpha'), [], `read: ${read}`);
    }
  });

  it("keeps an urgent line for the lead while the owner's daily meeting is open, and removes a damaged one", async () => {
    const kit = new CliHarness({ ...TEAM, wake: { batchSeconds: 0 } });
    await kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } });
    const asks = new WakeAsks(kit.files, ASKS);
    await asks.post('lead', { from: 'teamrig', text: 'The idle pass closed bravo.', at: kit.clock.now() });
    assert.equal((await kit.run(['meeting', 'start', '--session', 'lead'])).code, EXIT.ok);
    assert.deepEqual(answerOf(await kit.run(['hook', 'wake-check'], { stdin: payload() })), { kind: 'wait', watch: watchOf('lead'), asks: join(ASKS, 'lead'), recheckAt: null });
    assert.equal((await asks.read('lead')).length, 1);
    await kit.files.write(join(ASKS, 'lead', '1-0.json'), '{"v":1,"from":"teamrig"');
    assert.equal((await kit.run(['meeting', 'end', '--session', 'lead'])).code, EXIT.ok);
    assert.equal((await kit.run(['hook', 'wake-check'], { stdin: payload() })).stdout[0]?.includes('"toast":"teamrig woke this tab for an urgent line from teamrig'), true);
    assert.deepEqual(await asks.read('lead'), [], 'the damaged one goes with the ones the wake took');
  });

  it('starts a restart whose runner died again from its tab, for the Claude Code the check runs under, holding the wake (T1088)', async () => {
    const { kit, store } = await deadRestart(AUTO_RESTART_TEAM);
    const processes = new FakeProcesses();
    const underClaude = UNDER_CLAUDE();
    assert.deepEqual(answerOf(await checkUnder(kit, processes, underClaude)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS });
    const at = new Date(kit.clock.now()).toISOString();
    assert.deepEqual(await store.restart('alpha'), { phase: 'pending', at, pid: 6900, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: true, effort: null });
    assert.deepEqual(underClaude.lineages, [7000], 'the Claude Code process looked up once');
    const runners = (): string[][] => processes.hidden.filter((run) => run.args[1] === 'restart').map((run) => [run.command, run.cwd, ...run.args]);
    // The request names no folder, so the new tab opens in the one the tab's check runs in.
    assert.deepEqual(runners(), [['/usr/bin/node', APP, '/opt/teamrig/dist/cli/main.js', 'restart', 'alpha', '--team', 'app', '--at', at, '--project', APP]]);

    kit.clock.advance(RESTART_RECHECK_MS);
    assert.deepEqual(answerOf(await checkUnder(kit, processes)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS }, 'held by the new runner');
    assert.equal(runners().length, 1, 'started once');
  });

  it('leaves a restart whose runner died alone for another tab or a session no longer waiting for its fresh start, and wakes it', async () => {
    const cases: readonly { readonly name: string; readonly request: Partial<RestartRequest>; readonly ready: boolean }[] = [
      { name: 'asked for another tab', request: { hostSession: OTHER_TAB }, ready: true },
      { name: 'the session refreshed since', request: {}, ready: false },
    ];
    for (const { name, request, ready } of cases) {
      const { kit, store } = await deadRestart(AUTO_RESTART_TEAM, request, ready);
      const processes = new FakeProcesses();
      const underClaude = UNDER_CLAUDE();
      assert.equal((await checkUnder(kit, processes, underClaude)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true, name);
      assert.deepEqual([processes.hidden, underClaude.lineages], [[], []], `${name}: nothing started or looked up`);
      assert.equal((await store.restart('alpha'))?.at, new Date(kit.clock.now() - 2 * GIVE_UP_MS).toISOString(), `${name}: left as it was`);
    }
  });

  it('starts no second runner beside one its helpers hold past the hour, and starts one once that one stopped', async () => {
    const { kit, store } = await deadRestart(AUTO_RESTART_TEAM);
    const at = (await store.restart('alpha'))?.at ?? '';
    // The longest quiet delay, 10 minutes: the runner's next word may be that far off.
    const aliveUntil = kit.clock.now() + 35 * 60 * SECOND;
    await store.setHold('alpha', { at, hostSession: ALPHA_TAB, aliveUntil: new Date(aliveUntil).toISOString(), helpers: { since: 1, why: 'a helper' }, toldOf: null });
    const processes = new FakeProcesses();
    assert.equal((await checkUnder(kit, processes)).stdout[0]?.includes('"kind":"wake"'), true, 'a wake goes through the held restart, as within the hour');
    assert.deepEqual([processes.hidden, (await store.restart('alpha'))?.at], [[], at]);
    kit.clock.advance(aliveUntil - kit.clock.now());
    await hand(kit, 'Fix the logout', 'p1');
    await checkUnder(kit, processes);
    assert.equal(processes.hidden.length, 1);
    assert.notEqual((await store.restart('alpha'))?.at, at);
  });

  it('clears a restart whose runner died when it cannot start again, and wakes the session (T1088)', async () => {
    const failing = await deadRestart(AUTO_RESTART_TEAM);
    const missing = new FakeProcesses().onStart('/usr/bin/node', { kind: 'missing' });
    assert.equal((await checkUnder(failing.kit, missing)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
    assert.deepEqual([await failing.store.restart('alpha'), missing.hidden.length], [undefined, 1]);

    const unseen = await deadRestart(AUTO_RESTART_TEAM);
    const processes = new FakeProcesses();
    assert.equal((await checkUnder(unseen.kit, processes, new FakeSessionProcesses(7000))).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true, 'no Claude Code found');
    assert.deepEqual([await unseen.store.restart('alpha'), processes.hidden], [undefined, []]);
    assert.equal(await unseen.kit.files.read(RESTART_LOG), undefined, 'a lookup that worked and found none logs no failure');

    // #706: a failed lookup leaves a row saying why the re-arm stopped.
    const blind = await deadRestart(AUTO_RESTART_TEAM);
    const hidden = UNDER_CLAUDE().hideLineage('ps exited with code 1: ps: cannot read /proc');
    assert.equal((await checkUnder(blind.kit, new FakeProcesses(), hidden)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
    assert.equal(await blind.store.restart('alpha'), undefined);
    const row: unknown = JSON.parse((await blind.kit.files.read(RESTART_LOG)) ?? '');
    assert.ok(isRecord(row));
    assert.deepEqual(
      [row['session'], row['result'], row['lookupFailure']],
      ['alpha', { kind: 'failed', why: "its session's process could not be looked up, so no restart was armed" }, 'ps exited with code 1: ps: cannot read /proc'],
    );
  });

  it('starts a session whose restart waits for work fresh once work is handed, the work left to wake the fresh session (T1383)', async () => {
    const { kit, store } = await parkedRestart(PARKED_TEAM);
    const processes = new FakeProcesses();
    assert.deepEqual(answerOf(await checkUnder(kit, processes)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'no work: it waits');
    assert.deepEqual([processes.hidden, (await store.parked('alpha'))?.hostSession], [[], ALPHA_TAB]);
    await hand(kit, 'Fix the login', 'p1');
    const underClaude = UNDER_CLAUDE();
    assert.deepEqual(answerOf(await checkUnder(kit, processes, underClaude)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS });
    const at = new Date(kit.clock.now()).toISOString();
    assert.deepEqual(await store.restart('alpha'), { phase: 'pending', at, pid: 6900, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: true, effort: null });
    assert.deepEqual([await store.parked('alpha'), underClaude.lineages, await logLines(kit)], [undefined, [7000], []], 'armed once, no wake logged');
    const runners = processes.hidden.filter((run) => run.args[1] === 'restart').map((run) => [run.command, run.cwd, ...run.args]);
    assert.deepEqual(runners, [['/usr/bin/node', APP, '/opt/teamrig/dist/cli/main.js', 'restart', 'alpha', '--team', 'app', '--at', at, '--project', APP]]);

    // The restart's /clear: the fresh session is woken for the work.
    await store.clearRestart('alpha');
    await store.setState('alpha', { phase: 'refreshed', task: 'T1', at });
    assert.equal((await check(kit)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
  });

  it('keeps an urgent line for the fresh start of a session whose restart waits for work (T1383)', async () => {
    const { kit, store } = await parkedRestart(PARKED_TEAM);
    const asks = new WakeAsks(kit.files, ASKS);
    await asks.post('alpha', { from: 'teamrig', text: 'The idle pass closed bravo.', at: kit.clock.now() });
    assert.deepEqual(answerOf(await checkUnder(kit, new FakeProcesses())), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() + RESTART_RECHECK_MS });
    assert.deepEqual([(await store.restart('alpha'))?.phase, (await asks.read('alpha')).length], ['pending', 1]);
  });

  it('leaves a restart held back for work alone for another tab or with the automatic restart off, drops it once the session refreshed, and wakes it (T1383)', async () => {
    const cases: readonly { readonly name: string; readonly config: JsonRecord; readonly tab: string; readonly ready: boolean; readonly left: boolean }[] = [
      { name: 'held back for another tab', config: PARKED_TEAM, tab: OTHER_TAB, ready: true, left: true },
      { name: 'the automatic restart off', config: { ...TEAM, wake: { batchSeconds: 0 } }, tab: ALPHA_TAB, ready: true, left: true },
      { name: 'the session refreshed since', config: PARKED_TEAM, tab: ALPHA_TAB, ready: false, left: false },
    ];
    for (const { name, config, tab, ready, left } of cases) {
      const { kit, store } = await parkedRestart(config, tab, ready);
      await hand(kit, 'Fix the login', 'p1');
      const processes = new FakeProcesses();
      const underClaude = UNDER_CLAUDE();
      assert.equal((await checkUnder(kit, processes, underClaude)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true, name);
      assert.deepEqual([processes.hidden, underClaude.lineages], [[], []], `${name}: nothing started or looked up`);
      assert.equal((await store.parked('alpha')) !== undefined, left, `${name}: ${left ? 'left' : 'dropped'}`);
    }
  });

  it('wakes the session for the work with its context when the restart held back for work cannot start (T1383)', async () => {
    const { kit, store } = await parkedRestart(PARKED_TEAM);
    await hand(kit, 'Fix the login', 'p1');
    const missing = new FakeProcesses().onStart('/usr/bin/node', { kind: 'missing' });
    assert.equal((await checkUnder(kit, missing)).stdout[0]?.includes('"kind":"wake","ids":["T1"]'), true);
    assert.deepEqual([await store.restart('alpha'), await store.parked('alpha'), missing.hidden.length], [undefined, undefined, 1]);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'woken once');
  });

  describe('a restart parked while the rest held its work (T8399)', () => {
    /** Quiet hours that end five minutes after the harness clock, before the next look at the hold is due. */
    const QUIET_ENDS: JsonRecord = { ...PARKED_TEAM, budget: { enabled: true, overAction: 'ask', quietHours: { startUtc: '09:00', endUtc: '10:05', action: 'ask' } } };
    const BUDGET_HOLDS: JsonRecord = { ...PARKED_TEAM, budget: HOLDING_BUDGET };
    /** Alpha idle with p2 work it knows, its restart parked at the harness clock because `rest` holds that work. */
    const heldRestart = async (config: JsonRecord, rest: (kit: CliHarness) => Promise<void> = async () => {}): Promise<{ readonly kit: CliHarness; readonly store: RefreshStore }> => {
      const kit = await teamWithAlphaTab(config);
      await hand(kit, 'Ship the page', 'p2');
      await rest(kit);
      await check(kit);
      const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
      const at = new Date(kit.clock.now()).toISOString();
      await store.setParked('alpha', { at, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: true, effort: null, heldAt: at });
      await store.setState('alpha', READY);
      return { kit, store };
    };
    const waitUntil = (recheckAt: number | null) => ({ kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt });

    it('is armed at the first look after the hold ends, with no work handed, and looked at only every ten minutes', async () => {
      const { kit, store } = await heldRestart(QUIET_ENDS);
      const parkedAt = kit.clock.now();
      const processes = new FakeProcesses();
      assert.deepEqual(answerOf(await checkUnder(kit, processes)), waitUntil(parkedAt + HELD_LOOK_MS));
      kit.clock.advance(6 * MINUTE);
      assert.deepEqual(answerOf(await checkUnder(kit, processes)), waitUntil(parkedAt + HELD_LOOK_MS), 'the hold is over, its look not yet due');
      assert.deepEqual([processes.hidden, await store.restart('alpha')], [[], undefined]);
      kit.clock.advance(4 * MINUTE);
      assert.deepEqual(answerOf(await checkUnder(kit, processes)), waitUntil(kit.clock.now() + RESTART_RECHECK_MS));
      const at = new Date(kit.clock.now()).toISOString();
      assert.deepEqual(await store.restart('alpha'), { phase: 'pending', at, pid: 6900, hostSession: ALPHA_TAB, transcript: null, cwd: null, supervised: true, effort: null });
      assert.doesNotMatch((await kit.files.read(join(TEAM_HOME, 'state', 'refresh', 'alpha.restart.json'))) ?? '', /heldAt/, 'the request keeps the tab alone');
      assert.deepEqual([await store.parked('alpha'), processes.hidden.filter((run) => run.args[1] === 'restart').length, await logLines(kit)], [undefined, 1, []]);
    });

    it('is armed for each of many sessions on its own ten minutes, never all at the end of the hold they share', async () => {
      const ids = ['web', 'api', 'docs', 'build', 'data', 'infra'];
      const tabOf = (id: string): string => `0123abcd-0000-4000-8000-0000000001a${ids.indexOf(id)}`;
      const kit = new CliHarness({ ...QUIET_ENDS, sessions: ['lead', ...ids] });
      const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
      const checkOf = (id: string): Promise<CliResult> =>
        kit.run(['hook', 'wake-check'], { stdin: payload({}, tabOf(id)), transcripts: new MemoryTranscripts(), processes: new FakeProcesses(), sessionProcesses: UNDER_CLAUDE() });
      for (const id of ids) {
        await kit.run(['inbox', 'read', '--session', id], { env: { CLAUDE_CODE_SESSION_ID: tabOf(id) } });
        const added = await kit.run(['add', '--title', `Ship ${id}`, '--description', 'what and why', '--priority', 'p2', '--owner', id, '--session', 'lead']);
        assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
        await checkOf(id);
      }
      const armedAt = new Map<string, number>();
      for (let minute = 0; minute <= 16; minute += 1) {
        const parking = ids[minute];
        if (parking !== undefined) {
          const at = new Date(kit.clock.now()).toISOString();
          await store.setParked(parking, { at, hostSession: tabOf(parking), transcript: null, cwd: null, supervised: true, effort: null, heldAt: at });
          await store.setState(parking, READY);
        }
        for (const id of ids.slice(0, minute + 1).filter((each) => !armedAt.has(each))) {
          answerOf(await checkOf(id));
          if ((await store.restart(id)) !== undefined) {
            armedAt.set(id, minute);
          }
        }
        kit.clock.advance(MINUTE);
      }
      assert.deepEqual([...armedAt], ids.map((id, parkedAt) => [id, parkedAt + 10]), 'the hold ended at minute 5 for all of them');
    });

    it('stays parked while the budget still holds, the look kept, and is armed once the lead lifts it the same day', async () => {
      const { kit, store } = await heldRestart(BUDGET_HOLDS, (team) => holdAlpha(team, ALPHA_TAB, LEAD_TAB));
      kit.clock.advance(HELD_LOOK_MS);
      const lookedAt = kit.clock.now();
      assert.deepEqual(answerOf(await checkUnder(kit, new FakeProcesses())), waitUntil(lookedAt + HELD_LOOK_MS));
      assert.deepEqual([(await store.parked('alpha'))?.heldAt, await store.restart('alpha')], [new Date(lookedAt).toISOString(), undefined]);
      const lifted = await kit.run(['budget', 'lift', 'alpha', '--part', '60', '--stop-pct', '97', '--reason', 'release', '--session', 'lead']);
      assert.equal(lifted.code, EXIT.ok, lifted.stderr.join('\n'));
      kit.clock.advance(HELD_LOOK_MS);
      assert.deepEqual(answerOf(await checkUnder(kit, new FakeProcesses())), waitUntil(kit.clock.now() + RESTART_RECHECK_MS));
      assert.deepEqual([await store.parked('alpha'), (await store.restart('alpha'))?.phase], [undefined, 'pending']);
    });

    it('waits for work alone once the held work is gone, and is looked at no more', async () => {
      const { kit, store } = await heldRestart(QUIET_ENDS);
      const dropped = await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'alpha']);
      assert.equal(dropped.code, EXIT.ok, [...dropped.stdout, ...dropped.stderr].join('\n'));
      kit.clock.advance(HELD_LOOK_MS);
      assert.deepEqual(answerOf(await checkUnder(kit, new FakeProcesses())), waitUntil(null));
      const parked = await store.parked('alpha');
      assert.deepEqual([parked?.hostSession, parked?.heldAt, await store.restart('alpha')], [ALPHA_TAB, undefined, undefined]);
    });

    it('is left alone when a prompt drops it while the hold is looked at', async () => {
      const cases: readonly { readonly name: string; readonly config: JsonRecord; readonly rest?: (kit: CliHarness) => Promise<void> }[] = [
        { name: 'the hold over', config: QUIET_ENDS },
        { name: 'the hold on', config: BUDGET_HOLDS, rest: (team) => holdAlpha(team, ALPHA_TAB, LEAD_TAB) },
      ];
      for (const { name, config, rest } of cases) {
        const { kit, store } = await heldRestart(config, rest);
        kit.clock.advance(HELD_LOOK_MS);
        // The check reads the record first; the prompt hook has removed it by the look's own read after the budget's.
        const files = new DroppedAfterFirstRead(kit.files, join(TEAM_HOME, 'state', 'refresh', 'alpha.parked.json'));
        const processes = new FakeProcesses();
        const result = await kit.run(['hook', 'wake-check'], { stdin: payload(), transcripts: new MemoryTranscripts(), processes, sessionProcesses: UNDER_CLAUDE(), files });
        assert.deepEqual(answerOf(result), waitUntil(null), name);
        assert.deepEqual([await store.parked('alpha'), await store.restart('alpha'), processes.hidden], [undefined, undefined, []], name);
      }
    });

    it('is given up when it cannot start, the session left waiting', async () => {
      const { kit, store } = await heldRestart(QUIET_ENDS);
      kit.clock.advance(HELD_LOOK_MS);
      const missing = new FakeProcesses().onStart('/usr/bin/node', { kind: 'missing' });
      assert.deepEqual(answerOf(await checkUnder(kit, missing)), waitUntil(null));
      assert.deepEqual([await store.restart('alpha'), await store.parked('alpha')], [undefined, undefined]);
    });
  });

  it('answers a recheck now while another tab of the session holds its lock', async () => {
    const kit = await teamWithAlphaTab();
    await holdFileLock(kit, ALPHA_LOCK);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() });
  });

  it("still wakes when the mark cannot be written, saying so: the turn then reads as the owner's (#921)", async () => {
    const kit = await teamWithAlphaTab();
    await check(kit);
    await hand(kit, 'Fix the login', 'p1');
    await check(kit);
    kit.clock.advance(120 * SECOND);
    const files = new FaultyFiles(kit.files).fail('write', sessionFileIn(promptMarksDir(KIT), ALPHA_TAB), systemError('ENOSPC'));
    const result = await kit.run(['hook', 'wake-check'], { stdin: payload(), files });
    assert.equal(result.code, EXIT.ok);
    const woke = answerOf(result);
    assert.ok(isRecord(woke) && woke['kind'] === 'wake', 'the wake is not lost');
    assert.match(result.stderr.join('\n'), /^WARN the wake was not marked as teamrig's, so its turn reads as the owner's: ENOSPC/);
    assert.equal(await new PromptMarks(kit.files, promptMarksDir(KIT)).read({ tab: ALPHA_TAB }), undefined);
  });

  it('fails on any other error under the lock', async () => {
    const kit = await teamWithAlphaTab();
    const files = new FaultyFiles(kit.files).fail('write', join(TEAM_HOME, 'state', 'wake', 'alpha.json'), systemError('EACCES'));
    const failed = await kit.run(['hook', 'wake-check'], { stdin: payload(), files });
    assert.equal(failed.code, EXIT.failed);
    assert.deepEqual(failed.stdout, []);
    assert.equal(await kit.files.read(ALPHA_LOCK), undefined, 'the lock is let go');
  });

  it('is off outside a team, with wake off, for a tab that is no team session, and with no session id', async () => {
    const off = (why: string) => ({ kind: 'off', why });
    assert.deepEqual(answerOf(await check(new CliHarness(TEAM, null))), off('not in a team'));
    assert.deepEqual(answerOf(await check(new CliHarness('{"sessions":'))), off('the team config does not load'));
    assert.deepEqual(answerOf(await check(await teamWithAlphaTab({ ...TEAM, wake: { enabled: false } }))), off('wake.enabled is false'));
    const kit = await teamWithAlphaTab();
    assert.deepEqual(answerOf(await kit.run(['hook', 'wake-check'], { stdin: payload({}, OTHER_TAB) })), off('this tab is not a team session'));
    assert.deepEqual(answerOf(await kit.run(['hook', 'wake-check'], { stdin: '{}' })), off('no session id'));
  });
});

describe('hook wake-check at the day start and a burst', () => {
  const DAY = 24 * 60 * MINUTE;
  const DAY_START = { ...TEAM, wake: { dayStartUtc: '06:00' } };
  const BURSTS = join(TEAM_HOME, 'state', 'usage', 'bursts.jsonl');
  const ALPHA_TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'work-app', `${ALPHA_TAB}.jsonl`);
  /** The harness's clock starts at 2030-01-08 10:00 UTC, so today's 06:00 has passed: the next day start is tomorrow's. */
  const TOMORROW_SIX = Date.parse('2030-01-09T06:00:00.000Z');
  const waitTill = (recheckAt: number | null) => ({ kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt });

  function turnAt(at: number): MemoryTranscripts {
    const transcripts = new MemoryTranscripts();
    transcripts.set(ALPHA_TRANSCRIPT, '{}\n', at);
    return transcripts;
  }

  function startBurst(kit: CliHarness, sessions: readonly string[]): Promise<void> {
    const at = kit.clock.now();
    const burst: Burst = { kind: 'surplus', sessions, helpers: 2, hires: 0, dailyPct: 2.5, stopPct: 99.5, endsAt: at + DAY, tasks: [], reason: 'surplus', by: 'lead', at };
    return new BurstLog(kit.files, BURSTS).append(burst);
  }

  it('wakes an idle session once at the day start for work of any priority, never again that day in any tab, and again the next day', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    await hand(kit, 'Tidy the docs', 'p3');
    assert.deepEqual(answerOf(await check(kit)), {
      kind: 'wake',
      ids: ['T1'],
      text:
        'The day started at 06:00 UTC and this tab has had no turn since. Work you can start: T1 "Tidy the docs" (p3). ' +
        'Start a work block (`teamrig start --session alpha`) and work your list in plan order. This wake costs at least about 210k W for the first call, cold; whole turns usually cost more.',
      toast: 'teamrig woke this tab for the day start: T1 (at least about 210k W for the first call, cold; whole turns usually cost more)',
    });
    assert.deepEqual(await logLines(kit), [
      { v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: ['T1'], w: 210_000, cold: true, moments: ['day-start'] },
    ]);
    kit.clock.advance(60 * MINUTE);
    assert.deepEqual(answerOf(await check(kit)), waitTill(TOMORROW_SIX), 'never twice a day');
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: OTHER_TAB } });
    const otherCheck = () => kit.run(['hook', 'wake-check'], { stdin: payload({}, OTHER_TAB) });
    assert.deepEqual(answerOf(await otherCheck()), waitTill(TOMORROW_SIX), 'nor in a new tab of the session');
    kit.clock.advance(TOMORROW_SIX - kit.clock.now());
    assert.match((await otherCheck()).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 \(at least about 210k W for the first call, cold; whole turns usually cost more\)"/);
  });

  it('starts a session whose restart waits for work fresh at the day start, the day start left to wake the fresh session (T1383)', async () => {
    const { kit, store } = await parkedRestart({ ...DAY_START, refresh: { autoRestart: true } });
    await hand(kit, 'Tidy the docs', 'p3');
    assert.deepEqual(answerOf(await checkUnder(kit, new FakeProcesses())), waitTill(kit.clock.now() + RESTART_RECHECK_MS));
    assert.equal((await store.restart('alpha'))?.phase, 'pending');
    await store.clearRestart('alpha');
    await store.setState('alpha', { phase: 'refreshed', task: 'T1', at: new Date(kit.clock.now()).toISOString() });
    assert.match((await check(kit)).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 /);
  });

  it('wakes no session at the day start for work the WIP rule holds at its start, a class past its share under the fixed policy (T6549)', async () => {
    // Work-conserving, the default (#2769), lets a session with nothing else borrow the share: only fixed holds T1.
    const kit = await teamWithAlphaTab({ ...DAY_START, budget: { weeklyLimitW: 1_000_000_000 }, priorities: { allocationPolicy: 'fixed' } });
    await hand(kit, 'Tidy the docs', 'p3');
    await storeTaskSpend(kit, 'alpha', 'T1', 150_000_000);
    assert.deepEqual(answerOf(await check(kit)), waitTill(TOMORROW_SIX), 'T1 is Improvements work, and Improvements has spent its 15%');
    assert.deepEqual(await logLines(kit), []);
  });

  it('settles the day start with no wake for a tab that had a turn after it', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    await hand(kit, 'Ship the page', 'p2');
    assert.deepEqual(answerOf(await check(kit, turnAt(kit.clock.now() - 60 * MINUTE))), waitTill(TOMORROW_SIX));
    assert.deepEqual(answerOf(await check(kit)), waitTill(TOMORROW_SIX), 'settled for the day');
    assert.deepEqual(await logLines(kit), []);
  });

  it('keeps the day start due while the session has no work it can start, and wakes it once it has some', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    assert.deepEqual(answerOf(await check(kit)), waitTill(TOMORROW_SIX));
    await hand(kit, 'Ship the page', 'p2');
    assert.match((await check(kit)).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 /);
  });

  it('keeps the day start due through quiet hours and wakes once they end', async () => {
    const budget = { enabled: true, overAction: 'ask', quietHours: { startUtc: '09:30', endUtc: '11:00', action: 'ask' } };
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { dayStartUtc: '09:00' }, budget });
    await hand(kit, 'Ship the page', 'p2');
    assert.deepEqual(answerOf(await check(kit)), waitTill(Date.parse('2030-01-09T09:00:00.000Z')));
    kit.clock.advance(60 * MINUTE);
    assert.match((await check(kit)).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 /);
  });

  it('wakes a session in a burst once the burst starts, and not one outside it', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    await hand(kit, 'Ship the page', 'p2');
    const turned = turnAt(kit.clock.now() - 60 * MINUTE);
    assert.deepEqual(answerOf(await check(kit, turned)), waitTill(TOMORROW_SIX));
    await startBurst(kit, ['bravo']);
    assert.deepEqual(answerOf(await check(kit, turned)), waitTill(TOMORROW_SIX));
    kit.clock.advance(MINUTE);
    await startBurst(kit, ['alpha', 'bravo']);
    const woke = (await check(kit, turned)).stdout[0] ?? '';
    assert.match(woke, /"text":"The lead started a surplus burst until .*: app-alpha's daily budget is at least 2\.5%, up to 2 helpers at once\. Work you can start: T1/);
    assert.match(woke, /"toast":"teamrig woke this tab for the burst: T1 \(at least about 210k W for the first call, cold; whole turns usually cost more\)"/);
    kit.clock.advance(60 * MINUTE);
    assert.deepEqual(answerOf(await check(kit)), waitTill(TOMORROW_SIX), 'once per burst');
  });

  it("leaves the day start due for a session whose budget the wake's own turn would pass, and wakes it on a day with room (T1322)", async () => {
    const kit = await teamWithAlphaTab({ ...DAY_START, budget: { ...HOLDING_BUDGET, sessions: { alpha: { share: 0 } } } });
    // The lead used 15% of the week today, past the team's in-day pace of 5.2%: no room; alpha used nothing.
    await meterToday(kit, [{ id: 'lead', tab: LEAD_TAB, w: 150_000_000 }]);
    await hand(kit, 'Ship the page', 'p2');
    assert.deepEqual(answerOf(await check(kit)), waitTill(TOMORROW_SIX), 'held: a budget of 0 has no room for the cold wake');
    assert.deepEqual(await logLines(kit), []);
    kit.clock.advance(TOMORROW_SIX - kit.clock.now());
    assert.match((await check(kit)).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 /, "a new day's room ends the hold");
  });

  it('lets a wake for handed work go first, then waits out the gap before the day start', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { dayStartUtc: '06:00', batchSeconds: 0 } });
    await check(kit);
    await hand(kit, 'Fix the outage', 'p1');
    assert.match((await check(kit)).stdout[0] ?? '', /"text":"New work was handed to you while this tab was idle: T1/);
    assert.deepEqual(answerOf(await check(kit)), waitTill(kit.clock.now() + 15 * MINUTE));
  });
});

describe('hook wake-check rush poke (T2865)', () => {
  const BURSTS = join(TEAM_HOME, 'state', 'usage', 'bursts.jsonl');
  const LEDGER = join(TEAM_HOME, 'state', 'deploys', 'ledger.jsonl');
  const ALPHA_TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'work-app', `${ALPHA_TAB}.jsonl`);
  const waitTill = (recheckAt: number | null) => ({ kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt });

  function turnAt(at: number): MemoryTranscripts {
    const transcripts = new MemoryTranscripts();
    transcripts.set(ALPHA_TRANSCRIPT, '{}\n', at);
    return transcripts;
  }

  function startRush(kit: CliHarness, sessions: readonly string[], kind: 'rush' | 'surplus' = 'rush'): Promise<void> {
    const at = kit.clock.now();
    const burst: Burst = { kind, sessions, helpers: 2, hires: 0, dailyPct: 5, stopPct: 99, endsAt: at + 4 * 60 * MINUTE, tasks: [], ...(kind === 'rush' ? { goal: 'PROD' } : {}), reason: 'ship PROD', by: 'lead', at };
    return new BurstLog(kit.files, BURSTS).append(burst);
  }

  /** Alpha with p2 work, which no handed-work wake takes, in a rush on PROD. */
  async function rushingAlpha(config: JsonRecord = TEAM, sessions: readonly string[] = ['alpha']): Promise<CliHarness> {
    const kit = await teamWithAlphaTab(config);
    await hand(kit, 'Ship the page', 'p2');
    await startRush(kit, sessions);
    return kit;
  }

  it('pokes a tab idle 5 minutes with work left, once per idle stretch, and again after a new turn', async () => {
    const kit = await rushingAlpha();
    const turned = kit.clock.now() - 2 * MINUTE;
    assert.deepEqual(answerOf(await check(kit, turnAt(turned))), waitTill(turned + 5 * MINUTE));
    kit.clock.advance(3 * MINUTE);
    const poked = answerOf(await check(kit, turnAt(turned)));
    assert.ok(isRecord(poked));
    assert.equal(poked['kind'], 'wake');
    assert.deepEqual(poked['ids'], ['T1']);
    assert.match(String(poked['text']), /^Rush on PROD: this tab sat idle 5 min with work left .*Start or continue T1 \(Ship the page\) now/);
    assert.match(String(poked['toast']), /^teamrig poked this tab \(rush on PROD, idle 5 min\): T1 \(/);
    assert.deepEqual(await logLines(kit), [
      { v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: ['T1'], w: 27_000, cold: false, poke: true },
    ]);
    kit.clock.advance(10 * MINUTE);
    assert.deepEqual(answerOf(await check(kit, turnAt(turned))), waitTill(null), 'one poke per idle stretch');
    const again = kit.clock.now() - MINUTE;
    assert.deepEqual(answerOf(await check(kit, turnAt(again))), waitTill(again + 5 * MINUTE), 'a new turn opens a new stretch');
  });

  it('pokes a tab that answered a poke with no change no more, however many idle spans pass, and once more after a change (T3407)', async () => {
    const kit = await rushingAlpha();
    const poke = /"toast":"teamrig poked this tab \(rush on PROD/;
    assert.match((await check(kit, turnAt(kit.clock.now() - 30 * MINUTE))).stdout[0] ?? '', poke);
    const answered = kit.clock.now() + MINUTE;
    kit.clock.advance(MINUTE);
    const posted = await kit.run(['set', 'T1', '--session', 'alpha', '--status', 'in-progress', '--note', 'nothing can move yet']);
    assert.equal(posted.code, EXIT.ok, posted.stderr.join('\n'));
    for (const span of [6, 30, 90]) {
      kit.clock.advance(span * MINUTE);
      assert.deepEqual(answerOf(await check(kit, turnAt(answered))), waitTill(null), `no change, ${span} min on`);
    }
    assert.equal((await logLines(kit)).length, 1);
    assert.equal((await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'the route is open now', '--session', 'bravo'])).code, EXIT.ok);
    assert.match((await check(kit, turnAt(answered))).stdout[0] ?? '', poke, 'a new inbox line re-arms one poke');
    const second = kit.clock.now() + MINUTE;
    kit.clock.advance(10 * MINUTE);
    assert.deepEqual(answerOf(await check(kit, turnAt(second))), waitTill(null), 'and only one');
    const lead = await kit.run(['add', '--title', 'Check the page', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    assert.equal(lead.code, EXIT.ok, lead.stderr.join('\n'));
    assert.match((await check(kit, turnAt(second))).stdout[0] ?? '', poke, 'a task handed by another session re-arms one poke');
  });

  it('pokes no tab for work the WIP rule holds at its start, a class past its share under the fixed policy (T6549)', async () => {
    const kit = await rushingAlpha({ ...TEAM, budget: { weeklyLimitW: 1_000_000_000 }, priorities: { allocationPolicy: 'fixed' } });
    await storeTaskSpend(kit, 'alpha', 'T1', 150_000_000);
    const answer = answerOf(await check(kit, turnAt(kit.clock.now() - 30 * MINUTE)));
    assert.ok(isRecord(answer));
    assert.equal(answer['kind'], 'wait', 'T1 is Improvements work, and Improvements has spent its 15%');
    assert.deepEqual(await logLines(kit), []);
  });

  it('pokes no one outside a rush, in a burst that is no rush, nor the lead', async () => {
    const surplus = await teamWithAlphaTab();
    await hand(surplus, 'Ship the page', 'p2');
    const idle = turnAt(surplus.clock.now() - 30 * MINUTE);
    assert.deepEqual(answerOf(await check(surplus, idle)), waitTill(null), 'no rush');
    await startRush(surplus, ['alpha'], 'surplus');
    assert.deepEqual(answerOf(await check(surplus, idle)), waitTill(null), 'a surplus burst');
    const other = await rushingAlpha(TEAM, ['bravo']);
    assert.deepEqual(answerOf(await check(other, turnAt(other.clock.now() - 30 * MINUTE))), waitTill(null), 'a rush without alpha');
    const lead = await rushingAlpha({ ...TEAM, roles: { lead: 'alpha' } });
    assert.deepEqual(answerOf(await check(lead, turnAt(lead.clock.now() - 30 * MINUTE))), waitTill(null), 'alpha as the lead');
    assert.deepEqual(await logLines(lead), []);
  });

  it('puts the poke off while a queued step of the session runs, and pokes once it ended', async () => {
    const kit = await rushingAlpha();
    const idle = turnAt(kit.clock.now() - 30 * MINUTE);
    const started = new Date(kit.clock.now() - 2 * MINUTE).toISOString();
    const step = { type: 'heavy', id: 'q1', session: 'alpha', what: 'tests', startedAt: started, endedAt: null, exitCode: null };
    await kit.files.append(LEDGER, `${JSON.stringify(step)}\n`);
    assert.deepEqual(answerOf(await check(kit, idle)), waitTill(kit.clock.now() + 5 * MINUTE));
    await kit.files.append(LEDGER, `${JSON.stringify({ ...step, endedAt: new Date(kit.clock.now()).toISOString(), exitCode: 0 })}\n`);
    kit.clock.advance(5 * MINUTE);
    assert.match((await check(kit, idle)).stdout[0] ?? '', /"toast":"teamrig poked this tab \(rush on PROD, idle 35 min\): T1 /);
  });

  it("pokes not for a task the session's queued run is for, still waiting in line, and pokes once the run is gone (T3168)", async () => {
    const kit = await rushingAlpha();
    const idle = turnAt(kit.clock.now() - 30 * MINUTE);
    const dir = join(TEAM_HOME, 'state', 'deploys', 'detached');
    const record = { v: RUN_RECORD_FORMAT, command: 'queue', id: 'r1', team: 'app', session: 'alpha', what: 'T1 ship gate', log: join(dir, 'r1.log'), pid: 5150, startedAt: new Date(kit.clock.now()).toISOString() } as const;
    await kit.files.write(runRecordPathOf(dir, 'r1'), formatRunRecord(record));
    kit.sessionProcesses.add({ pid: 5150, parentPid: 1, name: 'node.exe', commandLine: 'node teamrig queue --detached-run' });
    assert.deepEqual(answerOf(await check(kit, idle)), waitTill(null), 'its only task waits on its queued run');
    assert.deepEqual(await logLines(kit), []);
    kit.sessionProcesses.exit(5150);
    assert.match((await check(kit, idle)).stdout[0] ?? '', /"toast":"teamrig poked this tab \(rush on PROD, idle 30 min\): T1 /);
  });

  it('hands the wait on the unfinished task a started one is planned after in the poke (#1516)', async () => {
    const kit = await rushingAlpha();
    const ran = async (args: readonly string[]): Promise<void> => {
      const result = await kit.run(args);
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    };
    await ran(['add', '--title', 'Open the route', '--description', 'what and why', '--priority', 'p2', '--owner', 'bravo', '--session', 'lead']);
    await ran(['update', 'T1', '--after', 'T2', '--session', 'lead']);
    await ran(['set', 'T1', '--session', 'alpha', '--status', 'in-progress']);
    const idle = turnAt(kit.clock.now() - 30 * MINUTE);
    const planned = (await check(kit, idle)).stdout[0] ?? '';
    assert.match(planned, /"toast":"teamrig poked this tab \(rush on PROD, idle 30 min\): T1 /);
    assert.ok(planned.includes('set T1 --session alpha --status waiting --waits task:T2 --note'), planned);
  });

  it('starts a session whose restart waits for work fresh in place of the poke (T1383)', async () => {
    const { kit, store } = await parkedRestart(AUTO_RESTART_TEAM);
    await hand(kit, 'Ship the page', 'p2');
    await startRush(kit, ['alpha']);
    const idle = turnAt(kit.clock.now() - 30 * MINUTE);
    const answer = await kit.run(['hook', 'wake-check'], { stdin: payload(), transcripts: idle, processes: new FakeProcesses(), sessionProcesses: UNDER_CLAUDE() });
    assert.deepEqual(answerOf(answer), waitTill(kit.clock.now() + RESTART_RECHECK_MS));
    assert.equal((await store.restart('alpha'))?.phase, 'pending');
  });
});

describe("hook wake-check at the day schedule's start (T2000)", () => {
  const DAY_START = { ...TEAM, wake: { dayStartUtc: '06:00' } };
  const SCHEDULE = join(TEAM_HOME, 'state', 'day-schedule.json');
  const waitTill = (recheckAt: number | null) => ({ kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt });

  function schedule(kit: CliHarness, days: Readonly<Record<string, Readonly<Record<string, string>>>>): Promise<void> {
    return kit.files.write(SCHEDULE, `${JSON.stringify({ v: 1, days })}\n`);
  }

  it("wakes no one on a day the schedule gives the team none, over the team's configured start, and wakes at the next scheduled start", async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    await schedule(kit, { '2030-01-08': { app: 'none' }, '2030-01-09': { app: '07:00' } });
    await hand(kit, 'Tidy the docs', 'p3');
    const tomorrowSeven = Date.parse('2030-01-09T07:00:00.000Z');
    assert.deepEqual(answerOf(await check(kit)), waitTill(tomorrowSeven));
    assert.deepEqual(await logLines(kit), []);
    kit.clock.advance(tomorrowSeven - kit.clock.now());
    assert.match((await check(kit)).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 /);
  });

  it('waits for a start the schedule sets later today, then wakes the session once', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    await schedule(kit, { '2030-01-08': { app: '12:00' } });
    await hand(kit, 'Tidy the docs', 'p3');
    const noon = Date.parse('2030-01-08T12:00:00.000Z');
    assert.deepEqual(answerOf(await check(kit)), waitTill(noon));
    kit.clock.advance(noon - kit.clock.now());
    assert.match((await check(kit)).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 /);
    assert.deepEqual(answerOf(await check(kit)), waitTill(Date.parse('2030-01-09T12:00:00.000Z')), 'the day repeats until the next written one');
  });

  it("takes the session's own start over its team's, for a team with no configured day start too", async () => {
    const kit = await teamWithAlphaTab(TEAM);
    await schedule(kit, { '2030-01-08': { app: '12:00', 'app/alpha': '08:00' } });
    await hand(kit, 'Tidy the docs', 'p3');
    assert.match((await check(kit)).stdout[0] ?? '', /"toast":"teamrig woke this tab for the day start: T1 /);
  });
});

describe('hook wake-check runs the idle pass', () => {
  const STATE = join(TEAM_HOME, 'state');
  const PASS_LOG = join(STATE, 'idle-pass.jsonl');
  const PASS_STATE = join(STATE, 'idle-pass.json');
  const SESSION_LOG = join(STATE, 'session-log.jsonl');
  const DRY_RUN: JsonRecord = { ...TEAM, open: { idle: { mode: 'dry-run' } } };
  const ON: JsonRecord = { ...TEAM, open: { idle: { mode: 'on' } } };
  const COMMIT = { usedMb: 85_300, limitMb: 100_700 };
  const WAIT = { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null };

  /** A dry-run team whose bravo the lead closed at 09:00 UTC; neither lead nor alpha runs. */
  async function idleTeam(config: JsonRecord = DRY_RUN): Promise<CliHarness> {
    const kit = await teamWithAlphaTab(config);
    await new SessionLog(kit.files, SESSION_LOG).append({ kind: 'close', session: 'bravo', by: 'lead', at: '2030-01-08T09:00:00.000Z', hostSession: 'claude-bravo', idleMinutes: 75, freedMb: 1300 });
    return kit;
  }

  /** Alpha's tab's wake check, over `files`, starting hidden programs through `processes`, with `folders` on disk. */
  function passCheck(
    kit: CliHarness,
    { files = kit.files, processes = new FakeProcesses(), folders = [APP], memory = new FakeHostMemory().lists([], COMMIT) }: { readonly files?: Files; readonly processes?: FakeProcesses; readonly folders?: readonly string[]; readonly memory?: FakeHostMemory } = {},
  ): Promise<CliResult> {
    return kit.run(['hook', 'wake-check'], { stdin: payload(), files, processes, probe: new FakePathProbe({ folders }), memory });
  }

  /** The lead hands bravo a p1, which the wake check would wake bravo for. */
  async function handBravo(kit: CliHarness): Promise<void> {
    const handed = await kit.run(['add', '--title', 'Ship the page', '--description', 'what and why', '--priority', 'p1', '--owner', 'bravo', '--session', 'lead']);
    assert.equal(handed.code, 0, handed.stderr.join('\n'));
  }

  const pass = (at: number, steps: readonly JsonRecord[], mode = 'dry-run'): JsonRecord => ({ v: 1, at: new Date(at).toISOString(), kind: 'pass', mode, commit: COMMIT, steps: [...steps] });
  const AWAY_LEAD = { kind: 'away', id: 'lead', line: 'AWAY app-lead (session lead): not running, and teamrig did not close it' };
  const AWAY_ALPHA = { kind: 'away', id: 'alpha', line: 'AWAY app-alpha (session alpha): not running, and teamrig did not close it' };
  const CLOSED_BRAVO = { kind: 'closed', id: 'bravo', line: 'CLOSED app-bravo (session bravo): nothing it can start' };
  const REOPEN_BRAVO = { kind: 'reopen', id: 'bravo', line: 'REOPEN app-bravo (session bravo): work handed to it since its close: T1' };
  /** Bravo's reopened tab, still running the Claude Code session it resumed, though no teamrig hook started in it. */
  const RESUMED_BRAVO = { pid: 8300, parentPid: 1, name: 'claude.exe', commandLine: 'claude --resume claude-bravo' };

  it('runs once a minute across the team in dry-run, logging only the steps whose kind changed, and the wake answer stands', async () => {
    const kit = await idleTeam();
    const processes = new FakeProcesses();
    const first = kit.clock.now();
    assert.deepEqual(answerOf(await passCheck(kit, { processes })), WAIT);
    assert.deepEqual(await logLines(kit, PASS_LOG), [pass(first, [AWAY_LEAD, AWAY_ALPHA, CLOSED_BRAVO])]);
    await handBravo(kit);
    kit.clock.advance(30 * SECOND);
    await passCheck(kit, { processes });
    assert.equal((await logLines(kit, PASS_LOG)).length, 1, 'once a minute');
    kit.clock.advance(30 * SECOND);
    await passCheck(kit, { processes });
    assert.deepEqual(await logLines(kit, PASS_LOG), [pass(first, [AWAY_LEAD, AWAY_ALPHA, CLOSED_BRAVO]), pass(kit.clock.now(), [REOPEN_BRAVO])]);
    kit.clock.advance(MINUTE);
    await passCheck(kit, { processes });
    assert.equal((await logLines(kit, PASS_LOG)).length, 2, 'a pass that changed nothing logs nothing');
    assert.equal((await logLines(kit, SESSION_LOG)).length, 1, 'and dry-run reopens nothing');
    assert.deepEqual(processes.hidden, [], 'nor starts a reopen');
  });

  it('logs every step again once its last pass record is an hour old, though no kind changed (T1158)', async () => {
    const kit = await idleTeam();
    const first = kit.clock.now();
    await passCheck(kit);
    kit.clock.advance(IDLE_PASS_LOG_EVERY_MS - MINUTE);
    await passCheck(kit);
    assert.equal((await logLines(kit, PASS_LOG)).length, 1, 'a quiet pass inside the hour logs nothing');
    kit.clock.advance(MINUTE);
    await passCheck(kit);
    const steps = [AWAY_LEAD, AWAY_ALPHA, CLOSED_BRAVO];
    assert.deepEqual(await logLines(kit, PASS_LOG), [pass(first, steps), pass(kit.clock.now(), steps)]);
  });

  it('in mode on starts the reopen hidden, starts none on its session for 5 minutes, then starts it again', async () => {
    const kit = await idleTeam(ON);
    const processes = new FakeProcesses();
    await passCheck(kit, { processes });
    assert.deepEqual(processes.hidden, [], 'a closed session with nothing to start stays closed');
    await handBravo(kit);
    kit.clock.advance(MINUTE);
    assert.deepEqual(answerOf(await passCheck(kit, { processes })), WAIT);
    const started = kit.clock.now();
    const reopen = { command: '/usr/bin/node', args: ['/opt/teamrig/dist/cli/main.js', 'idle-open', 'bravo', '--team', 'app', '--project', APP], cwd: APP };
    assert.deepEqual(
      processes.hidden.map(({ command, args, cwd }) => ({ command, args, cwd })),
      [reopen],
    );
    const state: unknown = JSON.parse(kit.files.get(PASS_STATE) ?? '');
    assert.deepEqual(state, { v: 2, at: started, kinds: { lead: 'away', alpha: 'away', bravo: 'reopen' }, logged: started, pending: { bravo: { act: 'reopen', at: started } } });
    kit.clock.advance(4 * MINUTE);
    await passCheck(kit, { processes });
    assert.equal(processes.hidden.length, 1, 'held while its reopen may still run');
    kit.clock.advance(MINUTE);
    await passCheck(kit, { processes });
    assert.equal(processes.hidden.length, 2, 'started again once the hold ran out and its step still asks for it');
  });

  it("wakes a running session of a host with no tab mod through the host's program, once for an urgent line (T5059)", async () => {
    const kit = await idleTeam();
    const thread = '0199aaaa-0000-7000-8000-0000000000c2';
    const sessions = new FakeSessionProcesses();
    sessions.add({ pid: 4200, parentPid: 1, name: 'codex.exe', commandLine: 'codex' });
    await new SessionRecordStore(kit.files, { sessions: join(STATE, 'sessions') }).write('bravo', { claudePid: 4200, hostSession: thread, at: new Date(kit.clock.now()).toISOString(), host: WAKING_HOST });
    const runs: ProgramRequest[] = [];
    const hostedCheck = (): Promise<CliResult> =>
      kit.run(['hook', 'wake-check'], {
        stdin: payload(),
        env: { PATH: '/bin' },
        processes: new FakeProcesses(),
        probe: new FakePathProbe({ folders: [APP], files: [WAKING_PROGRAM] }),
        memory: new FakeHostMemory().lists([], COMMIT),
        shippedHosts: wakingHosts(),
        sessionProcesses: sessions,
        program: recordingRunner(runs),
      });
    await hostedCheck();
    assert.equal(runs.length, 0, 'nothing posted for bravo yet');
    await new WakeAsks(kit.files, ASKS).post('bravo', { from: 'lead', text: 'the api is ready', at: kit.clock.now() });
    kit.clock.advance(2 * MINUTE);
    await hostedCheck();
    assert.deepEqual(
      runs.map(({ program, args }) => [program, ...args.slice(0, 2)]),
      [[WAKING_PROGRAM, 'wake', thread]],
    );
    assert.match(runs[0]?.args[2] ?? '', /lead: the api is ready/);
    kit.clock.advance(MINUTE);
    await hostedCheck();
    assert.equal(runs.length, 1, 'the next pass wakes it no second time for the same line');
  });

  it('warns on stderr, on a due pass, of a wake the host of a session with no tab mod failed (T5059)', async () => {
    const kit = await idleTeam();
    const sessions = new FakeSessionProcesses();
    sessions.add({ pid: 4200, parentPid: 1, name: 'codex.exe', commandLine: 'codex' });
    await new SessionRecordStore(kit.files, { sessions: join(STATE, 'sessions') }).write('bravo', { claudePid: 4200, hostSession: '0199aaaa-0000-7000-8000-0000000000c4', at: new Date(kit.clock.now()).toISOString(), host: WAKING_HOST });
    const hostedCheck = (): Promise<CliResult> =>
      kit.run(['hook', 'wake-check'], {
        stdin: payload(),
        env: { PATH: '/bin' },
        processes: new FakeProcesses(),
        probe: new FakePathProbe({ folders: [APP], files: [WAKING_PROGRAM] }),
        memory: new FakeHostMemory().lists([], COMMIT),
        shippedHosts: wakingHosts({ kind: 'failed', reason: 'codex queue exited 2' }),
        sessionProcesses: sessions,
        program: recordingRunner([]),
      });
    await hostedCheck();
    await new WakeAsks(kit.files, ASKS).post('bravo', { from: 'lead', text: 'the api is ready', at: kit.clock.now() });
    kit.clock.advance(2 * MINUTE);
    const result = await hostedCheck();
    assert.deepEqual(result.stderr, ['WARN teamrig could not wake bravo through its host: codex queue exited 2']);
  });

  it('runs at the turn end of a session of a host with no tab mod, and never at a Claude Code turn end (T5059)', async () => {
    // A team whose every session runs in Codex has no tab mod to run the wake check, so no other caller runs its pass.
    const kit = await idleTeam({ ...DRY_RUN, hosts: [DEFAULT_HOST, WAKING_HOST] });
    const turnEnd = (host: readonly string[]): Promise<CliResult> =>
      kit.run(['hook', 'stop', ...host], {
        stdin: payload(),
        probe: new FakePathProbe({ folders: [APP] }),
        memory: new FakeHostMemory().lists([], COMMIT),
        shippedHosts: wakingHosts(),
      });
    assert.equal((await turnEnd([])).code, 0);
    assert.deepEqual(await logLines(kit, PASS_LOG), [], 'a Claude Code tab leaves the pass to its mod');
    assert.equal((await turnEnd(['--host', WAKING_HOST])).code, 0);
    assert.deepEqual(await logLines(kit, PASS_LOG), [pass(kit.clock.now(), [AWAY_LEAD, AWAY_ALPHA, CLOSED_BRAVO])]);
    kit.clock.advance(30 * SECOND);
    await turnEnd(['--host', WAKING_HOST]);
    assert.equal((await logLines(kit, PASS_LOG)).length, 1, 'still once a minute across the team');
  });

  it('says on stderr that the idle pass did not run when it fails at a turn end of a host with no tab mod, and the turn still ends (T5059)', async () => {
    const kit = await idleTeam({ ...DRY_RUN, hosts: [DEFAULT_HOST, WAKING_HOST] });
    const files = new FaultyFiles(kit.files).fail('write', PASS_STATE, systemError('EACCES', 'EACCES: permission denied'));
    const result = await kit.run(['hook', 'stop', '--host', WAKING_HOST], {
      stdin: payload(),
      files,
      probe: new FakePathProbe({ folders: [APP] }),
      memory: new FakeHostMemory().lists([], COMMIT),
      shippedHosts: wakingHosts(),
    });
    assert.equal(result.code, 0);
    assert.deepEqual(result.stderr, ['teamrig hook stop: the idle pass did not run: EACCES: permission denied']);
  });

  it('runs at no turn end of a host with no tab mod while wake.enabled is false (T5059)', async () => {
    const kit = await idleTeam({ ...DRY_RUN, hosts: [DEFAULT_HOST, WAKING_HOST], wake: { enabled: false } });
    const result = await kit.run(['hook', 'stop', '--host', WAKING_HOST], {
      stdin: payload(),
      probe: new FakePathProbe({ folders: [APP] }),
      memory: new FakeHostMemory().lists([], COMMIT),
      shippedHosts: wakingHosts(),
    });
    assert.equal(result.code, 0);
    assert.deepEqual(await logLines(kit, PASS_LOG), []);
  });

  it("in mode on starts no reopen for a session a wake's reopen is pending on (#1584)", async () => {
    const kit = await teamWithAlphaTab(ON);
    await new SessionLog(kit.files, SESSION_LOG).append({ kind: 'close', session: 'bravo', by: 'idle-pass', at: '2030-01-08T09:00:00.000Z', hostSession: 'claude-bravo', idleMinutes: 75, freedMb: 1300, folder: APP });
    const processes = new FakeProcesses();
    const woke = await kit.run(['inbox', 'add', '--session', 'lead', '--to', 'bravo', '--text', 'Re-confirm now.', '--wake', 'now'], {
      processes,
      probe: new FakePathProbe({ folders: [APP] }),
      memory: new FakeHostMemory().lists([], COMMIT),
    });
    assert.match(woke.stdout.join('\n'), /^REOPENS bravo: it was closed, and its reopen started now for this line;/m);
    kit.clock.advance(MINUTE);
    await passCheck(kit, { processes });
    assert.deepEqual(
      processes.hidden.map(({ args }) => args[1]),
      ['idle-open'],
      "the pass holds the wake's reopen as its own",
    );
  });

  it('in mode on logs a reopen that did not start, and holds its session as for one that did', async () => {
    const kit = await idleTeam(ON);
    await handBravo(kit);
    const processes = new FakeProcesses().onStart('/usr/bin/node', { kind: 'missing' });
    const at = kit.clock.now();
    await passCheck(kit, { processes });
    const failed = { v: 1, at: new Date(at).toISOString(), kind: 'act', mode: 'on', act: 'reopen', id: 'bravo', outcome: 'failed', line: 'FAILED to start the reopen of app-bravo (session bravo): node was not found' };
    assert.deepEqual(await logLines(kit, PASS_LOG), [pass(at, [AWAY_LEAD, AWAY_ALPHA, REOPEN_BRAVO], 'on'), failed]);
    kit.clock.advance(MINUTE);
    await passCheck(kit, { processes });
    assert.equal(processes.hidden.length, 1);
  });

  it("in mode on starts the reopen in the session's own launch.<id>.project folder", async () => {
    const own = resolve('/', 'work', 'bravo');
    const kit = await idleTeam({ ...ON, launch: { bravo: { project: own } } });
    await handBravo(kit);
    const processes = new FakeProcesses();
    await passCheck(kit, { processes, folders: [APP, own] });
    assert.deepEqual(
      processes.hidden.map(({ args, cwd }) => ({ args: args.slice(-2), cwd })),
      [{ args: ['--project', own], cwd: own }],
    );
  });

  it('in mode on leaves for later, starting nothing, the reopen of a session whose launch.<id>.project is no folder', async () => {
    const gone = resolve('/', 'work', 'gone');
    const kit = await idleTeam({ ...ON, launch: { bravo: { project: gone } } });
    await handBravo(kit);
    const processes = new FakeProcesses();
    const at = kit.clock.now();
    await passCheck(kit, { processes });
    const later = { kind: 'later', id: 'bravo', line: `LATER app-bravo (session bravo): work handed to it since its close: T1; the project folder ${gone} does not exist` };
    assert.deepEqual(await logLines(kit, PASS_LOG), [pass(at, [AWAY_LEAD, AWAY_ALPHA, later], 'on')]);
    assert.deepEqual(processes.hidden, []);
  });

  /**
   * Bravo runs in Claude Code 9100 in tab 9000, quiet 75 min since `quietSince`, with p1 work handed to it; alpha's
   * tab's wake check runs the pass.
   */
  async function quietBravo(kit: CliHarness, quietSince: number): Promise<(processes: FakeProcesses, files?: Files) => Promise<CliResult>> {
    await handBravo(kit);
    await new SessionRecordStore(kit.files, { sessions: join(STATE, 'sessions') }).write('bravo', { claudePid: 9100, hostSession: 'claude-bravo', at: '2030-01-08T08:00:00.000Z' });
    const transcript = projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), APP, 'claude-bravo');
    const line = `${JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date(quietSince).toISOString(), message: { role: 'assistant', usage: { input_tokens: 2, cache_read_input_tokens: 40_000, output_tokens: 50 } } })}\n`;
    await kit.files.write(transcript, line);
    const sessionProcesses = new FakeSessionProcesses()
      .add({ pid: 9000, parentPid: 1, name: 'powershell.exe', commandLine: 'powershell -NoExit -Command claude --resume claude-bravo' })
      .add({ pid: 9100, parentPid: 9000, name: 'claude.exe', commandLine: 'claude --resume claude-bravo' });
    const memory = new FakeHostMemory().lists([{ pid: 9100, parent: 9000, bytes: 1100 * 2 ** 20 }], COMMIT);
    return (processes, files) =>
      kit.run(['hook', 'wake-check'], { stdin: payload(), platform: 'win32', processes, sessionProcesses, memory, ...(files === undefined ? {} : { files }), probe: new FakePathProbe({ folders: [APP] }), transcripts: new MemoryTranscripts({ [transcript]: line }, quietSince) });
  }

  /** Bravo's lines in the pass log, the wakes' lines marked. */
  async function bravoLines(kit: CliHarness): Promise<string[]> {
    return (await logLines(kit, PASS_LOG)).flatMap((record) => {
      if (!isRecord(record) || !Array.isArray(record['steps'])) {
        return isRecord(record) && record['kind'] === 'wake' && record['id'] === 'bravo' ? [`wake: ${String(record['line'])}`] : [];
      }
      return record['steps'].flatMap((step: unknown) => (isRecord(step) && step['id'] === 'bravo' ? [String(step['line'])] : []));
    });
  }

  it('wakes a quiet session with work it can start once, then closes it still quiet, in dry-run changing nothing (T1247)', async () => {
    const kit = await idleTeam();
    const woken = kit.clock.now();
    const pass = await quietBravo(kit, woken - 75 * MINUTE);
    const processes = new FakeProcesses();
    await pass(processes);
    const wakeLine =
      'The idle pass found you quiet with work you can start: T1. Start it now; one you cannot move yet, set waiting on what it waits for (teamrig set <id> --status waiting --waits ...). ' +
      'Still quiet at 10:15 UTC, you are closed to free the host, and reopened when work is handed to you or a line wakes you.';
    assert.deepEqual(await bravoLines(kit), [
      'WAKE app-bravo (session bravo) has work it can start (T1) and has been quiet 75 min: the idle pass wakes it for that work, and closes it if it stays quiet 15 min after (open.headroom.closeIdleMinutes)',
      `wake: ${wakeLine}`,
    ]);
    const state: unknown = JSON.parse(kit.files.get(PASS_STATE) ?? '');
    assert.ok(isRecord(state));
    assert.deepEqual(state['woken'], { bravo: { at: woken, ids: ['T1'], posted: false } });
    assert.deepEqual(await new WakeAsks(kit.files, ASKS).read('bravo'), [], 'dry-run posts no wake');
    kit.clock.advance(MINUTE);
    await pass(processes);
    kit.clock.advance(13 * MINUTE);
    await pass(processes);
    assert.equal((await bravoLines(kit)).length, 3, 'kept once woken, logged as it changed');
    assert.match((await bravoLines(kit))[2] ?? '', /^KEEP app-bravo \(session bravo\) has work it can start \(T1\), woken for it at 10:00 UTC: it closes at 10:15 UTC if still quiet$/);
    kit.clock.advance(MINUTE);
    await pass(processes);
    assert.match((await bravoLines(kit))[3] ?? '', /^CLOSE app-bravo \(session bravo\): quiet 90 min/);
    assert.deepEqual(processes.hidden, [], 'and dry-run starts no close');
  });

  it('wakes no quiet session for work the WIP rule holds at its start, a class past its share of the week under the fixed policy (T6534)', async () => {
    // Work-conserving, the default (#2769), lets a session with nothing else borrow the share: only fixed holds T1.
    const kit = await idleTeam({ ...ON, budget: { weeklyLimitW: 1_000_000_000 }, priorities: { allocationPolicy: 'fixed' } });
    const pass = await quietBravo(kit, kit.clock.now() - 75 * MINUTE);
    await storeTaskSpend(kit, 'bravo', 'T1', 150_000_000);
    await pass(new FakeProcesses());
    assert.deepEqual((await bravoLines(kit)).filter((line) => /^(WAKE|wake:)/.test(line)), [], 'T1 is Improvements work, and Improvements has spent its 15%');
    assert.deepEqual(await new WakeAsks(kit.files, ASKS).read('bravo'), []);
  });

  it('in mode on posts the wake as an urgent line from teamrig to the session (T1247)', async () => {
    const kit = await idleTeam(ON);
    const pass = await quietBravo(kit, kit.clock.now() - 75 * MINUTE);
    await pass(new FakeProcesses());
    const stored = await new WakeAsks(kit.files, ASKS).read('bravo');
    assert.equal(stored[0]?.ask?.quiet, true, 'spent once bravo runs a turn after it (T7657)');
    const asks = stored.map(({ ask }) => `${ask?.from}: ${ask?.text}`);
    assert.equal(asks.length, 1);
    assert.match(asks[0] ?? '', /^teamrig: The idle pass found you quiet with work you can start: T1\. Start it now; .+ Still quiet at 10:15 UTC, you are closed/);
    assert.match((await bravoLines(kit))[1] ?? '', /^wake: The idle pass found you quiet/);
  });

  it('in mode on marks a wake whose post failed as not posted, and wakes the session again, not closing it, once that wake is the threshold old (T1247)', async () => {
    const kit = await idleTeam(ON);
    const pass = await quietBravo(kit, kit.clock.now() - 75 * MINUTE);
    const faulty = new FaultyFiles(kit.files).fail('append', join(STATE, 'inbox', 'bravo.md'), systemError('EACCES', 'EACCES: permission denied'));
    const first = kit.clock.now();
    const processes = new FakeProcesses();
    await pass(processes, faulty);
    const woken = (): unknown => {
      const state: unknown = JSON.parse(kit.files.get(PASS_STATE) ?? '');
      return isRecord(state) ? state['woken'] : undefined;
    };
    assert.deepEqual(woken(), { bravo: { at: first, ids: ['T1'], posted: false } });
    assert.deepEqual(await new WakeAsks(kit.files, ASKS).read('bravo'), []);
    kit.clock.advance(60 * MINUTE);
    await pass(processes);
    assert.deepEqual(woken(), { bravo: { at: kit.clock.now(), ids: ['T1'], posted: true } }, 'woken again, its line out this time');
    assert.equal((await new WakeAsks(kit.files, ASKS).read('bravo')).length, 1);
    assert.deepEqual(processes.hidden, [], 'and no close started');
  });

  it('logs a failed pass once until its error changes, keeps the wake answer, and logs every step once it runs through', async () => {
    const kit = await idleTeam();
    const faulty = new FaultyFiles(kit.files).fail('read', SESSION_LOG, systemError('EACCES', 'EACCES: permission denied'));
    const first = kit.clock.now();
    assert.deepEqual(answerOf(await passCheck(kit, { files: faulty })), WAIT);
    kit.clock.advance(MINUTE);
    assert.deepEqual(answerOf(await passCheck(kit, { files: faulty })), WAIT);
    const failed = { v: 1, at: new Date(first).toISOString(), kind: 'failed', mode: 'dry-run', error: 'EACCES: permission denied' };
    assert.deepEqual(await logLines(kit, PASS_LOG), [failed]);
    kit.clock.advance(MINUTE);
    await passCheck(kit);
    assert.deepEqual(await logLines(kit, PASS_LOG), [failed, pass(kit.clock.now(), [AWAY_LEAD, AWAY_ALPHA, CLOSED_BRAVO])]);
  });

  it('tells, on a due pass, the session of a detached queue run that died with no end of its own (T2742)', async () => {
    const kit = await idleTeam();
    const dir = join(STATE, 'deploys', 'detached');
    const record = runRecordPathOf(dir, 'r1');
    await kit.files.write(record, formatRunRecord({ v: RUN_RECORD_FORMAT, command: 'queue', id: 'r1', team: 'app', session: 'bravo', what: 'build api', log: join(dir, 'r1.log'), pid: 5150, startedAt: '2030-01-08T09:30:00.000Z' }));
    assert.deepEqual(answerOf(await passCheck(kit)), WAIT);
    const told = (await new WakeAsks(kit.files, ASKS).read('bravo')).map((stored) => stored.ask?.text);
    assert.equal(kit.files.get(record), undefined);
    assert.deepEqual(told.map((text) => text?.startsWith('queue r1 died while it waited for its turn: build api: ')), [true]);
  });

  it('drops, on a due pass, the tab file a killed tab left, so the pane draws it busy no more (T7746)', async () => {
    const kit = await idleTeam();
    const file = join(STATE, 'tabs', 'bravo.json');
    await kit.files.write(file, formatTabNeed({ session: 'bravo', state: 'working', kind: null, text: null, task: null, pid: 5150, since: '2030-01-08T08:45:00.000Z' }));
    assert.deepEqual(answerOf(await passCheck(kit)), WAIT);
    assert.equal(kit.files.get(file), undefined);
  });

  it('pages the owner, on a due pass, for a tab held on a permission prompt, and warns on stderr when the page fails (T2927)', async () => {
    const kit = await idleTeam({ ...DRY_RUN, alerts: { pageWebhookFile: '/chat/page-url' } });
    await kit.files.write('/chat/page-url', 'http://chat.example/x\n');
    const held = { session: 'bravo', state: 'waiting', kind: 'permission', text: 'Bash: git status', task: null, pid: null, since: '2030-01-08T09:45:00.000Z' } as const;
    await kit.files.write(join(TEAM_HOME, 'state', 'tabs', 'bravo.json'), formatTabNeed(held));
    const result = await passCheck(kit);
    assert.deepEqual(answerOf(result), WAIT);
    assert.deepEqual(result.stderr, [
      "WARN the page of app/bravo's permission prompt hold failed (the webhook URL alerts.pageWebhookFile gives is not an https URL); the next idle pass tries again",
    ]);
  });

  it('names once a reopened tab no teamrig hook started in, to the lead with a wake in mode on, and drops the mark once a hook started', async () => {
    for (const mode of ['dry-run', 'on'] as const) {
      const kit = await idleTeam(mode === 'on' ? ON : DRY_RUN);
      await new SessionLog(kit.files, SESSION_LOG).append({ kind: 'reopen', session: 'bravo', at: new Date(kit.clock.now()).toISOString(), resumed: 'claude-bravo' });
      kit.sessionProcesses.add(RESUMED_BRAVO);
      kit.clock.advance(5 * MINUTE);
      await passCheck(kit);
      const line = 'HOOKLESS app-bravo (session bravo): reopened 01-08 10:00 UTC, and no teamrig hook has started in its tab in the 5 min since, so it gets no inbox, guards or tab status: /exit that tab and run claude --resume claude-bravo in its terminal';
      const hookless = { v: 1, at: new Date(kit.clock.now()).toISOString(), kind: 'hookless', mode, id: 'bravo', line, seen: 'named' };
      const hooklessLines = async (): Promise<unknown[]> => (await logLines(kit, PASS_LOG)).filter((record) => JSON.stringify(record).includes('"kind":"hookless"'));
      assert.deepEqual(await hooklessLines(), [hookless], mode);
      const asks = (await new WakeAsks(kit.files, ASKS).read('lead')).map((stored) => stored.ask?.text);
      assert.deepEqual(asks, mode === 'on' ? [line] : [], `${mode}: only mode on wakes the lead`);
      kit.clock.advance(MINUTE);
      await passCheck(kit);
      assert.deepEqual(await hooklessLines(), [hookless], `${mode}: told once a reopen`);
      await new SessionRecordStore(kit.files, { sessions: join(STATE, 'sessions') }).write('bravo', { claudePid: 8200, hostSession: 'claude-bravo', at: new Date(kit.clock.now()).toISOString() });
      kit.clock.advance(MINUTE);
      await passCheck(kit);
      assert.deepEqual(await hooklessLines(), [hookless], `${mode}: a hook started`);
      const state: unknown = JSON.parse(kit.files.get(PASS_STATE) ?? '');
      assert.equal(JSON.stringify(state).includes('told'), false, `${mode}: its mark dropped`);
    }
  });

  it('lists the host\'s processes once a pass for each kind of list, with a reopen to weigh and a hookless tab to name, and anew the next pass (T8042)', async () => {
    const kit = await idleTeam();
    await handBravo(kit);
    await new SessionLog(kit.files, SESSION_LOG).append({ kind: 'reopen', session: 'alpha', at: new Date(kit.clock.now()).toISOString(), resumed: 'claude-alpha' });
    kit.sessionProcesses.add({ pid: 8300, parentPid: 1, name: 'claude.exe', commandLine: 'claude --resume claude-alpha' });
    let sessionLists = 0;
    kit.sessionProcesses.whenListed(() => {
      sessionLists += 1;
    });
    const memory = new FakeHostMemory().lists([], COMMIT);
    kit.clock.advance(5 * MINUTE);
    await passCheck(kit, { memory });
    const logged = JSON.stringify(await logLines(kit, PASS_LOG));
    assert.ok(logged.includes('REOPEN app-bravo'), 'the pass weighed the room for a reopen');
    assert.ok(logged.includes('HOOKLESS app-alpha'), 'and named a hookless tab');
    assert.deepEqual({ memory: memory.processLists, session: sessionLists }, { memory: 1, session: 1 });
    kit.clock.advance(MINUTE);
    await passCheck(kit, { memory });
    assert.deepEqual({ memory: memory.processLists, session: sessionLists }, { memory: 2, session: 2 }, 'the next pass reads the host as it is then');
  });

  it('names no reopened tab whose resumed session no process runs any more, as the pass calls it AWAY (T6038)', async () => {
    const kit = await idleTeam(ON);
    await new SessionLog(kit.files, SESSION_LOG).append({ kind: 'reopen', session: 'bravo', at: new Date(kit.clock.now()).toISOString(), resumed: 'claude-bravo' });
    kit.sessionProcesses.add({ pid: 8300, parentPid: 1, name: 'claude.exe', commandLine: 'claude --resume claude-other' });
    kit.clock.advance(5 * MINUTE);
    await passCheck(kit);
    const records = await logLines(kit, PASS_LOG);
    assert.equal(records.some((record) => JSON.stringify(record).includes('"kind":"hookless"')), false, 'no HOOKLESS line with an /exit step');
    assert.ok(records.some((record) => JSON.stringify(record).includes('AWAY app-bravo (session bravo)')), 'the pass still calls it AWAY');
    assert.deepEqual(await new WakeAsks(kit.files, ASKS).read('lead'), []);
  });

  it('names no reopened tab on a host that names no steps, and its pass still runs', async () => {
    const kit = await idleTeam(ON);
    await new SessionLog(kit.files, SESSION_LOG).append({ kind: 'reopen', session: 'bravo', at: new Date(kit.clock.now()).toISOString(), resumed: 'claude-bravo' });
    kit.clock.advance(5 * MINUTE);
    await kit.run(['hook', 'wake-check'], { stdin: payload(), probe: new FakePathProbe({ folders: [APP] }), memory: new FakeHostMemory().lists([], COMMIT), host: steplessHost() });
    const records = await logLines(kit, PASS_LOG);
    assert.equal(records.some((record) => JSON.stringify(record).includes('"kind":"hookless"')), false);
    assert.equal(records.some((record) => JSON.stringify(record).includes('"kind":"failed"')), false, 'the pass did not fail');
    assert.deepEqual(await new WakeAsks(kit.files, ASKS).read('lead'), []);
  });

  it("in mode on names a reopened lead tab to the delivery owner on a team above, with a wake there (T1143)", async () => {
    const kit = await idleTeam({ ...ON, team: { id: 'app', parent: 'root' }, roles: { lead: 'lead', deliveryOwner: 'root/po' } });
    await kit.files.write(teamConfigOf('root'), formatConfig({ configVersion: 1, team: { id: 'root' }, sessions: ['lead', 'po'], roles: { lead: 'lead', deliveryOwner: 'po' } }));
    await new SessionLog(kit.files, SESSION_LOG).append({ kind: 'reopen', session: 'lead', at: new Date(kit.clock.now()).toISOString(), resumed: 'claude-lead' });
    kit.sessionProcesses.add({ pid: 8400, parentPid: 1, name: 'claude.exe', commandLine: 'claude --resume claude-lead' });
    kit.clock.advance(5 * MINUTE);
    await passCheck(kit);
    const line = 'HOOKLESS app-lead (session app/lead): reopened 01-08 10:00 UTC, and no teamrig hook has started in its tab in the 5 min since, so it gets no inbox, guards or tab status: /exit that tab and run claude --resume claude-lead in its terminal';
    const asksOf = async (dir: string, id: string): Promise<unknown[]> => (await new WakeAsks(kit.files, dir).read(id)).map((stored) => stored.ask?.text);
    assert.deepEqual(await asksOf(join(teamHomeOf('root'), 'state', 'wake-asks'), 'po'), [line]);
    assert.ok((kit.files.get(teamInboxOf('root', 'po')) ?? '').includes(` app/teamrig: ${line}`), "root's po has the line in its inbox, from app's teamrig");
    assert.deepEqual(await asksOf(ASKS, 'lead'), [], "the child's own lead is not woken for its own hookless tab");
  });

  it("skips the pass while another tab's check holds its lock, and reads nothing with open.idle.mode off", async () => {
    const kit = await idleTeam();
    await holdFileLock(kit, join(STATE, 'idle-pass.lock'));
    assert.deepEqual(answerOf(await passCheck(kit)), WAIT);
    const off = await idleTeam({ ...TEAM, open: { idle: { mode: 'off' } } });
    const unreadable = new FaultyFiles(off.files).fail('read', PASS_STATE, systemError('EACCES'));
    assert.deepEqual(answerOf(await passCheck(off, { files: unreadable })), WAIT);
    for (const team of [kit, off]) {
      assert.equal(team.files.get(PASS_LOG), undefined);
      assert.equal(team.files.get(PASS_STATE), undefined);
    }
  });

  describe("of the tree's other teams, whose own tabs may all be closed (T3387)", () => {
    const WEB = resolve('/', 'work', 'web');
    const webState = (team: string, file: string): string => join(teamHomeOf(team), 'state', file);

    /** App in mode on as the tree's root, and `team` (under app unless `parent` is null) whose `front` was closed at 09:00 UTC. */
    async function treeWithClosedFront(team = 'web', { parent = 'app', folder = WEB }: { readonly parent?: string | null; readonly folder?: string | null } = {}): Promise<CliHarness> {
      const kit = await idleTeam({ ...ON, team: { id: 'app' } });
      const node = parent === null ? { id: team } : { id: team, parent };
      await kit.files.write(teamConfigOf(team), formatConfig({ configVersion: 1, team: node, sessions: ['lead', 'front'], roles: { lead: 'lead' } }));
      const close = { kind: 'close', session: 'front', by: 'lead', at: '2030-01-08T09:00:00.000Z', hostSession: 'claude-front', idleMinutes: 75, freedMb: 1300 } as const;
      await new SessionLog(kit.files, webState(team, 'session-log.jsonl')).append(folder === null ? close : { ...close, folder });
      const handed = await kit.run(['add', '--owner', 'front', '--title', 'Ship the form', '--description', 'what and why', '--priority', 'p1', '--session', 'lead'], { env: { TEAMRIG_TEAM: team } });
      assert.equal(handed.code, 0, handed.stderr.join('\n'));
      return kit;
    }

    const reopensOf = (processes: FakeProcesses): readonly JsonRecord[] => processes.hidden.map(({ args, cwd }) => ({ args: args.slice(1), cwd }));
    const stepsOf = async (kit: CliHarness, team: string): Promise<unknown[]> =>
      (await logLines(kit, webState(team, 'idle-pass.jsonl'))).flatMap((record) => (isRecord(record) && Array.isArray(record['steps']) ? record['steps'] : []));

    it("reopens a child team's closed session in the folder its close logged, once no tab of its own ran its pass for 5 minutes", async () => {
      const kit = await treeWithClosedFront();
      const processes = new FakeProcesses();
      const reopen = { args: ['idle-open', 'front', '--team', 'web', '--project', WEB], cwd: WEB };
      assert.deepEqual(answerOf(await passCheck(kit, { processes, folders: [APP, WEB] })), WAIT);
      assert.deepEqual(reopensOf(processes), [reopen], 'a team whose pass never ran is due at once');
      await kit.files.write(webState('web', 'idle-pass.json'), formatIdlePassState(passedState(kit.clock.now(), [])));
      kit.clock.advance(TREE_PASS_AFTER_MS - MINUTE);
      await passCheck(kit, { processes, folders: [APP, WEB] });
      assert.equal(processes.hidden.length, 1, "within 5 minutes of the team's own pass, its own tabs still run it");
      kit.clock.advance(MINUTE);
      await passCheck(kit, { processes, folders: [APP, WEB] });
      assert.deepEqual(reopensOf(processes), [reopen, reopen]);
    });

    it('passes no team outside the tree', async () => {
      const kit = await treeWithClosedFront('shop', { parent: null });
      const processes = new FakeProcesses();
      assert.deepEqual(answerOf(await passCheck(kit, { processes, folders: [APP, WEB] })), WAIT);
      assert.deepEqual(processes.hidden, []);
      assert.equal(kit.files.get(webState('shop', 'idle-pass.json')), undefined);
    });

    it('leaves for later, starting nothing, the reopen of a session with no folder known, never the calling tab’s', async () => {
      const kit = await treeWithClosedFront('web', { folder: null });
      const processes = new FakeProcesses();
      await passCheck(kit, { processes, folders: [APP, WEB] });
      assert.deepEqual(processes.hidden, []);
      const later = (await stepsOf(kit, 'web')).filter((step) => isRecord(step) && step['kind'] === 'later');
      assert.deepEqual(later, [{ kind: 'later', id: 'front', line: 'LATER web-front (session front): work handed to it since its close: T1; no folder is known for session front: set launch.front.project or team.project' }]);
    });

    it("warns on stderr when a team's pass fails, and the wake answer and its own pass stand", async () => {
      const kit = await treeWithClosedFront();
      const faulty = new FaultyFiles(kit.files).fail('read', webState('web', 'session-log.jsonl'), systemError('EACCES', 'EACCES: permission denied'));
      const result = await passCheck(kit, { files: faulty, folders: [APP, WEB] });
      assert.deepEqual(answerOf(result), WAIT);
      assert.deepEqual(result.stderr, ['WARN the idle pass of team web, run from team app, failed: EACCES: permission denied; the next pass tries again']);
      assert.notEqual(kit.files.get(PASS_STATE), undefined, "app's own pass ran");
    });
  });
});

describe('hook wake-dropped', () => {
  it('logs a dropped wake with its reason and forgets its prompt, and nothing for a tab that is no team session', async () => {
    const kit = await teamWithAlphaTab();
    const prompts = new WakePrompts(kit.files, join(TEAM_HOME, 'state', 'wake'));
    await prompts.remember('alpha', { tab: ALPHA_TAB, text: 'New work was handed to you.' });
    const marks = new PromptMarks(kit.files, promptMarksDir(KIT));
    await marks.mark({ tab: ALPHA_TAB }, 'New work was handed to you.', kit.clock.now());
    const dropped = await kit.run(['hook', 'wake-dropped'], { stdin: payload({ reason: 'blocked by a hook' }) });
    assert.equal(await keptPrompt(kit), undefined, 'a later typed prompt is never taken for it');
    assert.equal(await marks.read({ tab: ALPHA_TAB }), undefined, 'nor recorded as teamrig\'s');
    assert.deepEqual(dropped, { code: 0, stdout: [], stderr: [] });
    await kit.run(['hook', 'wake-dropped'], { stdin: payload() });
    await kit.run(['hook', 'wake-dropped'], { stdin: payload({ reason: 'x' }, OTHER_TAB) });
    const at = new Date(kit.clock.now()).toISOString();
    assert.deepEqual(await logLines(kit), [
      { v: 1, at, kind: 'dropped', session: 'alpha', tab: ALPHA_TAB, reason: 'blocked by a hook' },
      { v: 1, at, kind: 'dropped', session: 'alpha', tab: ALPHA_TAB, reason: 'no reason given' },
    ]);
  });

  /** Alpha's tab woken for a plain urgent line two minutes old, the wake's batch; the folder its asks are in. */
  async function wokenForALine(): Promise<{ readonly kit: CliHarness; readonly asks: WakeAsks; readonly postedAt: number; readonly text: unknown }> {
    const kit = await teamWithAlphaTab();
    await check(kit);
    const asks = new WakeAsks(kit.files, ASKS);
    const postedAt = kit.clock.now();
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'the api is ready', '--wake', 'now', '--session', 'bravo']);
    kit.clock.advance(2 * MINUTE);
    const woke = answerOf(await check(kit));
    assert.ok(isRecord(woke) && woke['kind'] === 'wake', 'it woke');
    assert.deepEqual(await asks.read('alpha'), [], 'the wake took the ask');
    return { kit, asks, postedAt, text: woke['text'] };
  }

  const drop = (kit: CliHarness, tab = ALPHA_TAB): Promise<CliResult> => kit.run(['hook', 'wake-dropped'], { stdin: payload({ reason: 'blocked by a hook' }, tab) });

  it('puts the ask of a dropped wake back, held as long again as it is old, and wakes for it once more then', async () => {
    const { kit, asks, postedAt, text } = await wokenForALine();
    const droppedAt = kit.clock.now();
    const heldUntil = droppedAt + 2 * MINUTE;
    assert.deepEqual(await drop(kit), { code: 0, stdout: [], stderr: [] });
    assert.deepEqual((await asks.read('alpha')).map((each) => each.ask), [{ from: 'bravo', text: 'the api is ready', at: postedAt, putBack: { droppedAt, heldUntil } }]);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: heldUntil }, 'not at once: the same drop may follow');
    kit.clock.advance(2 * MINUTE);
    const again = answerOf(await check(kit));
    assert.ok(isRecord(again) && again['kind'] === 'wake', 'it woke again');
    assert.equal(again['text'], text);
    assert.deepEqual(await asks.read('alpha'), []);
  });

  it('puts one ask back once for a drop reported twice, and none for a drop another tab reports', async () => {
    const { kit, asks } = await wokenForALine();
    await drop(kit, OTHER_TAB);
    assert.deepEqual(await asks.read('alpha'), []);
    await drop(kit);
    await drop(kit);
    assert.equal((await asks.read('alpha')).length, 1);
  });

  it("wakes again for a dropped wake's line though teamrig's own prompt hook ran for the refused prompt, before the drop's report or after, and the inbox was read since", async () => {
    const promptHook = async (kit: CliHarness, text: unknown): Promise<void> => {
      const prompted = await kit.run(['hook', 'inbox-reminder'], { stdin: payload({ hook_event_name: 'UserPromptSubmit', prompt: text }) });
      assert.match(prompted.stdout.join('\n'), /bravo: the api is ready/, 'it marks the line as shown');
    };
    const orders: Readonly<Record<string, (kit: CliHarness, text: unknown) => Promise<void>>> = {
      'prompt hook, then drop': async (kit, text) => {
        await promptHook(kit, text);
        await drop(kit);
      },
      'drop, then prompt hook': async (kit, text) => {
        await drop(kit);
        kit.clock.advance(10 * SECOND);
        await promptHook(kit, text);
      },
      'drop, then the prompt hook of a slow host': async (kit, text) => {
        await drop(kit);
        kit.clock.advance(50 * SECOND);
        await promptHook(kit, text);
      },
      'prompt hook, drop, then inbox read': async (kit, text) => {
        await promptHook(kit, text);
        await drop(kit);
        kit.clock.advance(MINUTE);
        const read = await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } });
        assert.doesNotMatch(read.stdout.join('\n'), /the api is ready/, 'reading does not print it');
      },
    };
    for (const [order, run] of Object.entries(orders)) {
      const { kit, asks, text } = await wokenForALine();
      const droppedAt = kit.clock.now();
      await run(kit, text);
      assert.equal((await asks.read('alpha')).length, 1, order);
      kit.clock.advance(droppedAt + 2 * MINUTE - kit.clock.now());
      const again = answerOf(await check(kit));
      assert.ok(isRecord(again) && again['kind'] === 'wake', order);
      assert.equal(again['text'], text, order);
      assert.deepEqual(await asks.read('alpha'), [], order);
    }
  });

  it("wakes again for a dropped wake's line though a later prompt showed another line and the shown log was archived while the ask was held", async () => {
    const { kit, asks, text } = await wokenForALine();
    const prompt = (typed: unknown): Promise<CliResult> => kit.run(['hook', 'inbox-reminder'], { stdin: payload({ hook_event_name: 'UserPromptSubmit', prompt: typed }) });
    assert.match((await prompt(text)).stdout.join('\n'), /bravo: the api is ready/, 'the dropped prompt marks the line as shown');
    await drop(kit);
    kit.clock.advance(MINUTE);
    const shownLog = join(TEAM_HOME, 'state', 'inbox-shown.jsonl');
    const old = toJsonlLine({ v: 1, area: 'bravo', line: 1, at: new Date(kit.clock.now() - 9 * 24 * 60 * MINUTE).toISOString(), claudeSession: OTHER_TAB, lastLineHash: null });
    await kit.files.write(shownLog, old + (kit.files.get(shownLog) ?? ''));
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'the docs are up', '--session', 'bravo']);
    assert.match((await prompt('go on')).stdout.join('\n'), /bravo: the docs are up/, 'a later prompt shows another line');
    assert.equal(kit.files.get(shownLog)?.includes(old), false, 'its mark found the log due and archived it');
    kit.clock.advance(MINUTE);
    const again = answerOf(await check(kit));
    assert.ok(isRecord(again) && again['kind'] === 'wake', 'it woke again');
    assert.match(String(again['text']), /the api is ready/);
    assert.deepEqual(await asks.read('alpha'), []);
  });

  it('spends a put-back ask with no wake once a later prompt showed the session its line', async () => {
    const { kit, asks } = await wokenForALine();
    await drop(kit);
    assert.equal((await asks.read('alpha')).length, 1);
    kit.clock.advance(PUT_BACK_GRACE_MS + 1);
    const prompted = await kit.run(['hook', 'inbox-reminder'], { stdin: payload({ hook_event_name: 'UserPromptSubmit', prompt: 'go on' }) });
    assert.match(prompted.stdout.join('\n'), /bravo: the api is ready/);
    kit.clock.advance(2 * MINUTE);
    assert.deepEqual(answerOf(await check(kit)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
    assert.deepEqual(await asks.read('alpha'), []);
  });

  it('asks a tab that drops every wake ever less often: 5 more wakes in the first hour, then one each 30 minutes', async () => {
    const { kit } = await wokenForALine();
    await drop(kit);
    const wokeAt: number[] = [];
    for (let minute = 1; minute <= 120; minute += 1) {
      kit.clock.advance(MINUTE);
      const answer = answerOf(await check(kit));
      if (isRecord(answer) && answer['kind'] === 'wake') {
        wokeAt.push(minute);
        await drop(kit);
      }
    }
    assert.deepEqual(wokeAt, [2, 6, 14, 30, 60, 90, 120]);
  });

  it("ends cleanly when the dropped wake's mark cannot be removed, saying so (#921)", async () => {
    const kit = await teamWithAlphaTab();
    await new PromptMarks(kit.files, promptMarksDir(KIT)).mark({ tab: ALPHA_TAB }, 'New work was handed to you.', kit.clock.now());
    const files = new FaultyFiles(kit.files).fail('remove', sessionFileIn(promptMarksDir(KIT), ALPHA_TAB), systemError('EACCES'));
    const dropped = await kit.run(['hook', 'wake-dropped'], { stdin: payload({ reason: 'blocked by a hook' }), files });
    assert.equal(dropped.code, EXIT.ok);
    assert.deepEqual(dropped.stdout, []);
    assert.match(dropped.stderr.join('\n'), /^WARN the dropped wake's mark was not removed: EACCES/);
  });
});

describe('hook hand-trace', () => {
  it("logs a mod hand's trace for a team session, its error cut short, and nothing for another tab or a payload naming no hand (#920)", async () => {
    const kit = await teamWithAlphaTab();
    const traced = await kit.run(['hook', 'hand-trace'], { stdin: payload({ hand: 'clear', kind: 'threw', error: 'x'.repeat(400) }) });
    assert.deepEqual(traced, { code: 0, stdout: [], stderr: [] });
    await kit.run(['hook', 'hand-trace'], { stdin: payload({ hand: 'wake', kind: 'stalled', ms: 61_000.4 }) });
    await kit.run(['hook', 'hand-trace'], { stdin: payload({ hand: 'wake', kind: 'stalled', ms: 61_000 }, OTHER_TAB) });
    await kit.run(['hook', 'hand-trace'], { stdin: payload({ kind: 'threw', error: 'no hand' }) });
    await kit.run(['hook', 'hand-trace'], { stdin: payload({ hand: 'wake', kind: 'slow' }) });
    await kit.run(['hook', 'hand-trace'], { stdin: 'not json' });
    const at = new Date(kit.clock.now()).toISOString();
    assert.deepEqual(await logLines(kit, join(TEAM_HOME, 'state', 'hand-trace.jsonl')), [
      { v: 1, at, session: 'alpha', tab: ALPHA_TAB, hand: 'clear', kind: 'threw', error: 'x'.repeat(300) },
      { v: 1, at, session: 'alpha', tab: ALPHA_TAB, hand: 'wake', kind: 'stalled', ms: 61_000 },
    ]);
  });

  it('moves its records over a week old to the archive once its oldest is over 8 days old (#1818)', async () => {
    const kit = await teamWithAlphaTab();
    const log = join(TEAM_HOME, 'state', 'hand-trace.jsonl');
    const old = `${JSON.stringify({ v: 1, at: '2029-12-30T09:00:00.000Z', session: 'alpha', tab: ALPHA_TAB, hand: 'wake', kind: 'stalled', ms: 61_000 })}\n`;
    await kit.files.write(log, old);
    await kit.run(['hook', 'hand-trace'], { stdin: payload({ hand: 'clear', kind: 'threw', error: 'boom' }) });
    assert.equal(kit.files.get(join(TEAM_HOME, 'state', 'archive', 'hand-trace-20300108.jsonl')), old);
    assert.deepEqual(await logLines(kit, log), [{ v: 1, at: new Date(kit.clock.now()).toISOString(), session: 'alpha', tab: ALPHA_TAB, hand: 'clear', kind: 'threw', error: 'boom' }]);
  });

  it('exits 0 when the append fails, naming the file and why on stderr (#1820)', async () => {
    const kit = await teamWithAlphaTab();
    const log = join(TEAM_HOME, 'state', 'hand-trace.jsonl');
    const files = new FaultyFiles(kit.files).fail('append', log, systemError('ENOSPC'));
    const traced = await kit.run(['hook', 'hand-trace'], { stdin: payload({ hand: 'clear', kind: 'threw', error: 'boom' }), files });
    assert.equal(traced.code, 0);
    assert.deepEqual(traced.stdout, []);
    assert.equal(traced.stderr.length, 1);
    assert.match(traced.stderr[0] ?? '', /^teamrig hook hand-trace: could not append to .*hand-trace\.jsonl: .*ENOSPC/);
  });
});

const MARKER = loginMarkerPath(KIT);
const CREDENTIALS = testPaths().loginFile(USER_HOME) ?? assert.fail('the shipped host keeps its login in a file');
const FAIL_AT = Date.parse('2030-01-08T09:30:00.000Z');
const RECOVERED_AT = Date.parse('2030-01-08T09:55:00.000Z');
/** What a tab stuck on an expired login watches: the default, then the login marker and the credentials file. */
const stuckWatchOf = (id = 'alpha'): readonly string[] => [...watchOf(id), MARKER, CREDENTIALS];

/** A login marker whose `stranded` tabs ended their turns on Login expired at FAIL_AT; `recoveredAt` once a good turn proved the login. */
function stuckMarker(stranded: readonly string[], recoveredAt: number | undefined): LoginMarker {
  return {
    expiredAt: FAIL_AT,
    lastFailAt: FAIL_AT,
    recoveredAt,
    stranded: new Map(stranded.map((tab) => [tab, FAIL_AT])),
    pagedAt: FAIL_AT,
    probe: undefined,
    lastRetryAt: undefined,
    retried: new Map(),
  };
}

/** A team whose alpha is ALPHA_TAB and bravo OTHER_TAB, with `marker` as the kit home's login marker. */
async function stuckTeam(marker: LoginMarker, config: JsonRecord = TEAM): Promise<CliHarness> {
  const kit = await teamWithAlphaTab(config);
  await kit.run(['inbox', 'read', '--session', 'bravo'], { env: { CLAUDE_CODE_SESSION_ID: OTHER_TAB } });
  await kit.files.write(MARKER, formatLoginMarker(marker));
  return kit;
}

function checkTab(kit: CliHarness, tab: string): Promise<CliResult> {
  return kit.run(['hook', 'wake-check'], { stdin: payload({}, tab), transcripts: new MemoryTranscripts() });
}

async function loginMarkerOf(kit: CliHarness): Promise<LoginMarker | undefined> {
  const text = await kit.files.read(MARKER);
  return text === undefined ? undefined : parseLoginMarker(text);
}

/** The restore log's login lines, each without its time. */
async function restoreLoginLines(kit: CliHarness): Promise<string[]> {
  const text = (await kit.files.read(restoreLogPath(KIT))) ?? '';
  return text
    .split('\n')
    .filter((line) => line.includes(' login: '))
    .map((line) => line.slice(line.indexOf(' ') + 1));
}

/** A stuck tab's retry as the check answers it: `sign` is what says the login works, the cost a cold turn's. */
function retryAnswer(session: string, sign: string): unknown {
  return {
    kind: 'wake',
    ids: [],
    text:
      `Your last turn ended on Login expired at 09:30 UTC; ${sign}. ` +
      `Go on with that turn's work (if a wake started it: \`teamrig start --session ${session}\`). This retry costs at least about 210k W for the first call, cold; whole turns usually cost more.`,
    toast: `teamrig retried this tab's turn that ended on Login expired: ${sign} (at least about 210k W for the first call, cold; whole turns usually cost more)`,
  };
}

function idsOf(answer: unknown): unknown {
  return isRecord(answer) ? answer['ids'] : undefined;
}

describe('hook wake-check login retry', () => {
  it('sends a stuck tab on once a good turn proved the login, logs the retry, then waits on the login', async () => {
    const kit = await stuckTeam(stuckMarker([ALPHA_TAB], RECOVERED_AT));
    const now = kit.clock.now();
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), retryAnswer('alpha', 'the login works again'));
    assert.deepEqual(await logLines(kit), [{ v: 1, at: new Date(now).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: [], w: 210_000, cold: true, retry: 'login' }]);
    assert.deepEqual(await restoreLoginLines(kit), [`login: retried app/alpha (${ALPHA_TAB}), the login works again`]);
    const marker = await loginMarkerOf(kit);
    assert.deepEqual([marker?.retried.get(ALPHA_TAB), marker?.lastRetryAt, marker?.probe], [now, now, undefined]);
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: stuckWatchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'once per sign');
  });

  it('comes before handed work, which wakes the tab at its next check; a tab the marker does not hold wakes as before', async () => {
    const kit = await stuckTeam(stuckMarker([OTHER_TAB], RECOVERED_AT), { ...TEAM, wake: { batchSeconds: 0 } });
    await checkTab(kit, ALPHA_TAB);
    const untouched = await kit.files.read(MARKER);
    await hand(kit, 'Fix the login', 'p1');
    assert.deepEqual(idsOf(answerOf(await checkTab(kit, ALPHA_TAB))), ['T1']);
    assert.equal(await kit.files.read(MARKER), untouched, 'nothing claimed for a tab that is not stuck');
    // Past wake.minGapMinutes: a retry recorded as a wake would hold the next one for as long again.
    kit.clock.advance(15 * MINUTE);
    await kit.files.write(MARKER, formatLoginMarker(stuckMarker([ALPHA_TAB], RECOVERED_AT)));
    await hand(kit, 'Fix the logout', 'p1');
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), retryAnswer('alpha', 'the login works again'));
    assert.deepEqual(idsOf(answerOf(await checkTab(kit, ALPHA_TAB))), ['T2'], 'the retry took nothing from the wake state');
  });

  it('tests a renewed login with one stuck tab while it is still expired; the others wait for it, or until it goes stale', async () => {
    const kit = await stuckTeam(stuckMarker([ALPHA_TAB, OTHER_TAB], undefined));
    const before = await kit.files.read(MARKER);
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: stuckWatchOf(), asks: join(ASKS, 'alpha'), recheckAt: null }, 'no credentials file: no sign yet');
    assert.equal(await kit.files.read(MARKER), before);
    kit.clock.advance(MINUTE);
    await kit.files.write(CREDENTIALS, '{}');
    const probeAt = kit.clock.now();
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), retryAnswer('alpha', 'the login was renewed since'));
    assert.deepEqual((await loginMarkerOf(kit))?.probe, { tab: ALPHA_TAB, at: probeAt });
    assert.deepEqual(answerOf(await checkTab(kit, OTHER_TAB)), { kind: 'wait', watch: stuckWatchOf('bravo'), asks: join(ASKS, 'bravo'), recheckAt: probeAt + LOGIN_PROBE_STALE_MS });
    kit.clock.advance(LOGIN_PROBE_STALE_MS);
    assert.deepEqual(answerOf(await checkTab(kit, OTHER_TAB)), retryAnswer('bravo', 'the login was renewed since'), 'a probe with no result frees the slot');
    assert.deepEqual(await restoreLoginLines(kit), [
      `login: retried app/alpha (${ALPHA_TAB}), which tests the renewed login`,
      `login: retried app/bravo (${OTHER_TAB}), which tests the renewed login`,
    ]);
  });

  it('spaces the retries of the tabs one expiry stranded once the login works', async () => {
    const kit = await stuckTeam(stuckMarker([ALPHA_TAB, OTHER_TAB], RECOVERED_AT));
    const first = kit.clock.now();
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), retryAnswer('alpha', 'the login works again'));
    assert.deepEqual(answerOf(await checkTab(kit, OTHER_TAB)), { kind: 'wait', watch: stuckWatchOf('bravo'), asks: join(ASKS, 'bravo'), recheckAt: first + LOGIN_RETRY_GAP_MS });
    kit.clock.advance(LOGIN_RETRY_GAP_MS);
    assert.deepEqual(answerOf(await checkTab(kit, OTHER_TAB)), retryAnswer('bravo', 'the login works again'));
    assert.deepEqual((await logLines(kit)).map((line) => (isRecord(line) ? line['session'] : undefined)), ['alpha', 'bravo']);
  });

  it("answers a recheck now while another tab's check holds the login marker's lock, claiming nothing", async () => {
    const kit = await stuckTeam(stuckMarker([ALPHA_TAB], RECOVERED_AT));
    const before = await kit.files.read(MARKER);
    await holdFileLock(kit, `${MARKER}.lock`);
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: kit.clock.now() });
    assert.equal(await kit.files.read(MARKER), before);
    assert.deepEqual(await logLines(kit), []);
  });
});

function alphaEntryOf(kit: CliHarness): Promise<RestoreEntry | undefined> {
  return new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).read(ALPHA_TAB);
}

/** Writes ALPHA_TAB's restore entry: its last turn ended at `failedAt` on `code`, with `retries` retries sent since. */
async function failedTab(kit: CliHarness, failedAt: number, code: string, retries = 0): Promise<void> {
  const entry: RestoreEntry = {
    hostSession: ALPHA_TAB,
    projectDir: APP,
    transcriptPath: join(USER_HOME, '.claude', 'projects', 'app', `${ALPHA_TAB}.jsonl`),
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: 6000,
    team: 'app',
    session: 'alpha',
    state: 'error',
    createdAt: failedAt - 60 * MINUTE,
    updatedAt: failedAt,
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
    apiError: { code, failedAt, retries, retriedAt: retries === 0 ? undefined : failedAt },
  };
  await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write(entry);
}

/** The restore log's API error lines, each without its time. */
async function restoreApiLines(kit: CliHarness): Promise<string[]> {
  const text = (await kit.files.read(restoreLogPath(KIT))) ?? '';
  return text
    .split('\n')
    .filter((line) => line.includes(' api-error: '))
    .map((line) => line.slice(line.indexOf(' ') + 1));
}

/** Alpha's retry `n` after its turn ended on `code` at `failedAt` (UTC), the cost a cold turn's. */
function apiRetryAnswer(code: string, n: number, failedAt: string): unknown {
  return {
    kind: 'wake',
    ids: [],
    text:
      `Your last turn ended on an API error (${code}) at ${failedAt} UTC; retry ${n} of 3. ` +
      "Go on with that turn's work (if a wake started it: `teamrig start --session alpha`). This retry costs at least about 210k W for the first call, cold; whole turns usually cost more.",
    toast: `teamrig retried this tab's turn that ended on an API error (${code}), ${n} of 3 (at least about 210k W for the first call, cold; whole turns usually cost more)`,
  };
}

describe('hook wake-check API error retry', () => {
  it('sends on a turn that ended on a transient API error a minute after it failed, logs the retry, then waits 5 minutes', async () => {
    const kit = await teamWithAlphaTab();
    const failedAt = kit.clock.now();
    await failedTab(kit, failedAt, 'server_error');
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: failedAt + MINUTE });
    kit.clock.advance(MINUTE);
    const now = kit.clock.now();
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), apiRetryAnswer('server_error', 1, '10:00'));
    assert.deepEqual(await logLines(kit), [{ v: 1, at: new Date(now).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: [], w: 210_000, cold: true, retry: 'api' }]);
    assert.deepEqual(await restoreApiLines(kit), [`api-error: retried app/alpha (${ALPHA_TAB}), its turn ended on server_error; retry 1 of 3`]);
    assert.deepEqual((await alphaEntryOf(kit))?.apiError, { code: 'server_error', failedAt, retries: 1, retriedAt: now });
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: now + 5 * MINUTE });
  });

  it('leaves a tab after its last retry', async () => {
    const kit = await teamWithAlphaTab();
    await failedTab(kit, kit.clock.now() - 60 * MINUTE, 'server_error', 3);
    const before = await alphaEntryOf(kit);
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null });
    assert.deepEqual(await alphaEntryOf(kit), before, 'nothing claimed');
    assert.deepEqual(await logLines(kit), []);
  });

  it('keeps the login retry first for a tab the login marker holds', async () => {
    const kit = await stuckTeam(stuckMarker([ALPHA_TAB], RECOVERED_AT));
    await failedTab(kit, FAIL_AT, 'server_error');
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), retryAnswer('alpha', 'the login works again'));
    assert.equal((await alphaEntryOf(kit))?.apiError?.retries, 0, 'no API retry spent on it');
  });

  it('comes before handed work, which wakes the tab at its next check', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 } });
    await failedTab(kit, kit.clock.now(), 'overloaded');
    await checkTab(kit, ALPHA_TAB);
    await hand(kit, 'Fix the outage', 'p1');
    kit.clock.advance(MINUTE);
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), apiRetryAnswer('overloaded', 1, '10:00'));
    assert.deepEqual(idsOf(answerOf(await checkTab(kit, ALPHA_TAB))), ['T1'], 'the retry took nothing from the wake state');
  });
});

/** Writes ALPHA_TAB's status snapshot: the plan's windows as its last good turn read them. */
async function alphaSnapshot(kit: CliHarness, rateLimits: RateLimits): Promise<void> {
  const ts = new Date(kit.clock.now()).toISOString();
  const snapshot = formatSnapshot({
    ts,
    sessionId: ALPHA_TAB,
    cwd: APP,
    agentName: null,
    model: null,
    effort: null,
    hostVersion: null,
    rateLimits,
    rateLimitsSince: ts,
    rateLimitsAfter: null,
    costUsd: null,
    contextUsedPct: null,
    contextInputTokens: null,
  });
  await kit.files.write(join(defaultSnapshotDir(KIT), `${ALPHA_TAB}.json`), snapshot);
}

/** Alpha's resume after its turn stopped on `rate_limit` at `failedAt` (UTC), the limit reset at `resetAt` (UTC). */
function limitResumeAnswer(failedAt: string, reset: string): unknown {
  const cost = 'at least about 210k W for the first call, cold; whole turns usually cost more';
  return {
    kind: 'wake',
    ids: [],
    text:
      `Your last turn stopped on the usage limit (rate_limit) at ${failedAt} UTC, and ${reset}. ` +
      'First re-check what that turn left running: if this tab was reopened since (a restart or a crash), its background jobs, monitors and wake-ups are gone. ' +
      `Then go on with that turn's work (if a wake started it: \`teamrig start --session alpha\`). This resume costs ${cost}.`,
    toast: `teamrig resumed this tab's turn that stopped on the usage limit (rate_limit) (${cost})`,
  };
}

describe('hook wake-check usage limit resume (T6892)', () => {
  it('holds a tab stopped on the usage limit, handed work too, until the full window resets, then sends the turn on once', async () => {
    const kit = await teamWithAlphaTab({ ...TEAM, wake: { batchSeconds: 0 } });
    const failedAt = kit.clock.now();
    const resetAt = failedAt + 2 * 60 * MINUTE;
    await alphaSnapshot(kit, { fiveHour: { usedPct: 100, resetsAt: resetAt }, sevenDay: { usedPct: 40, resetsAt: failedAt + 3 * 24 * 60 * MINUTE } });
    // The tab's idle checks before the turn that stopped: a tab's first check only takes the register in as known.
    await checkTab(kit, ALPHA_TAB);
    await failedTab(kit, failedAt, 'rate_limit');
    await hand(kit, 'Fix the outage', 'p1');
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: resetAt + MINUTE });
    kit.clock.advance(2 * 60 * MINUTE);
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: resetAt + MINUTE }, 'not at the reset itself');
    assert.deepEqual(await logLines(kit), [], 'nothing woke it before');
    kit.clock.advance(MINUTE);
    const now = kit.clock.now();
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), limitResumeAnswer('10:00', 'the limit reset at 12:00 UTC'));
    assert.deepEqual(await logLines(kit), [{ v: 1, at: new Date(now).toISOString(), kind: 'wake', session: 'alpha', tab: ALPHA_TAB, ids: [], w: 210_000, cold: true, retry: 'limit' }]);
    assert.deepEqual((await alphaEntryOf(kit))?.apiError, { code: 'rate_limit', failedAt, retries: 0, retriedAt: now });
    assert.deepEqual(idsOf(answerOf(await checkTab(kit, ALPHA_TAB))), ['T1'], 'resumed once: the handed work wakes it next');
  });

  it('tries an hour after the stop when no window reading resets after it', async () => {
    const kit = await teamWithAlphaTab();
    const failedAt = kit.clock.now();
    await failedTab(kit, failedAt, 'rate_limit');
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: failedAt + 60 * MINUTE });
    kit.clock.advance(60 * MINUTE);
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), limitResumeAnswer('10:00', 'an hour has passed'));
  });
});

describe('hook wake-check day start under the login', () => {
  const DAY_START = { ...TEAM, wake: { dayStartUtc: '06:00' } };
  const SIX = Date.parse('2030-01-08T06:00:00.000Z');
  /** The harness's clock starts at 2030-01-08 10:00 UTC, so today's 06:00 has passed: the next day start is tomorrow's. */
  const TOMORROW_SIX = Date.parse('2030-01-09T06:00:00.000Z');
  const PROBE_FILE = dayProbePath(KIT);
  const DAY_START_TOAST = /"toast":"teamrig woke this tab for the day start: T\d /;
  /** What a tab waiting for another tab's probe watches: the default, then the probe's file and the login marker. */
  const probeWatchOf = (id: string): readonly string[] => [...watchOf(id), PROBE_FILE, MARKER];

  async function probeOf(kit: CliHarness): Promise<DayProbe | undefined> {
    const text = await kit.files.read(PROBE_FILE);
    return text === undefined ? undefined : parseDayProbe(text);
  }

  /** The restore log's day-probe lines, each without its time. */
  async function probeLines(kit: CliHarness): Promise<string[]> {
    const text = (await kit.files.read(restoreLogPath(KIT))) ?? '';
    return text
      .split('\n')
      .filter((line) => line.includes(' day-probe: '))
      .map((line) => line.slice(line.indexOf(' ') + 1));
  }

  /** Alpha and bravo with work to start (p3: below `wake.priority`, so only the day start wakes for it), the login expired at FAIL_AT. */
  async function expiredTeam(): Promise<CliHarness> {
    const kit = await stuckTeam(stuckMarker([], undefined), DAY_START);
    await hand(kit, 'Tidy the docs', 'p3');
    await kit.run(['add', '--title', 'Tidy the guide', '--description', 'what and why', '--priority', 'p3', '--owner', 'bravo', '--session', 'lead']);
    return kit;
  }

  it('holds the day start while the login is expired, then has the first due tab test the renewed login while the next waits for its reply', async () => {
    const kit = await expiredTeam();
    assert.deepEqual(answerOf(await checkTab(kit, ALPHA_TAB)), { kind: 'wait', watch: stuckWatchOf(), asks: join(ASKS, 'alpha'), recheckAt: TOMORROW_SIX }, 'no credentials file: the login is expired');
    assert.deepEqual(await logLines(kit), []);
    assert.equal(await probeOf(kit), undefined);
    await kit.files.write(CREDENTIALS, '{}');
    const claimAt = kit.clock.now();
    assert.match((await checkTab(kit, ALPHA_TAB)).stdout[0] ?? '', DAY_START_TOAST);
    assert.deepEqual(await probeOf(kit), { moment: SIX, tab: ALPHA_TAB, at: claimAt, releasedAt: undefined });
    assert.deepEqual(await probeLines(kit), [`day-probe: claimed by app/alpha (${ALPHA_TAB}) for the moment at 2030-01-08T06:00:00.000Z, the first tab due`]);
    kit.clock.advance(10 * SECOND);
    assert.deepEqual(answerOf(await checkTab(kit, OTHER_TAB)), { kind: 'wait', watch: probeWatchOf('bravo'), asks: join(ASKS, 'bravo'), recheckAt: kit.clock.now() + DAY_PROBE_RECHECK_MS });
    assert.deepEqual(answerOf(await checkTab(kit, OTHER_TAB)), { kind: 'wait', watch: probeWatchOf('bravo'), asks: join(ASKS, 'bravo'), recheckAt: kit.clock.now() + DAY_PROBE_RECHECK_MS }, 'the moment stays due');
    await kit.files.write(PROBE_FILE, formatDayProbe({ moment: SIX, tab: ALPHA_TAB, at: claimAt, releasedAt: kit.clock.now() }));
    assert.match((await checkTab(kit, OTHER_TAB)).stdout[0] ?? '', DAY_START_TOAST, 'a reply released the probe');
    assert.deepEqual((await logLines(kit)).map((line) => (isRecord(line) ? line['session'] : undefined)), ['alpha', 'bravo']);
  });

  it('hands a probe with no reply in time to the next due tab', async () => {
    const kit = await expiredTeam();
    await kit.files.write(CREDENTIALS, '{}');
    const claimAt = kit.clock.now();
    assert.match((await checkTab(kit, ALPHA_TAB)).stdout[0] ?? '', DAY_START_TOAST);
    kit.clock.advance(LOGIN_PROBE_STALE_MS - MINUTE / 2);
    assert.deepEqual(answerOf(await checkTab(kit, OTHER_TAB)), { kind: 'wait', watch: probeWatchOf('bravo'), asks: join(ASKS, 'bravo'), recheckAt: claimAt + LOGIN_PROBE_STALE_MS }, 'the recheck comes no later than the stale line');
    kit.clock.advance(MINUTE / 2);
    assert.match((await checkTab(kit, OTHER_TAB)).stdout[0] ?? '', DAY_START_TOAST);
    assert.deepEqual(await probeOf(kit), { moment: SIX, tab: OTHER_TAB, at: kit.clock.now(), releasedAt: undefined });
    assert.equal((await probeLines(kit))[1], `day-probe: claimed by app/bravo (${OTHER_TAB}) for the moment at 2030-01-08T06:00:00.000Z, the probe out had no reply in 5 min`);
  });
});

describe('hook wake-check, the daily usage rollup', () => {
  const DAY_START = { ...TEAM, wake: { dayStartUtc: '06:00' } };
  const RUN_LOG = join(TEAM_HOME, 'state', 'usage', 'rollup', 'runs.log');
  /** `self` in src/testing/quiet-world.ts. */
  const NODE = '/usr/bin/node';
  const SCRIPT = '/opt/teamrig/dist/cli/main.js';
  const rollupsOf = (processes: FakeProcesses): readonly RunRequest[] => processes.hidden.filter(({ args }) => args.includes('rollup'));

  it('starts one hidden run through the queue for the team, on a day with no work to wake for', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    const processes = new FakeProcesses();
    await checkUnder(kit, processes);
    const [run, ...others] = rollupsOf(processes);
    assert.deepEqual(others, []);
    assert.equal(run?.command, NODE);
    assert.deepEqual(run?.args, [SCRIPT, 'queue', '--what', 'usage rollup', '--small', '--session', 'alpha', '--', NODE, SCRIPT, 'budget', 'rollup', '--apply']);
    assert.equal(run?.env[ENV.team], 'app');
  });

  it('starts no second run that day, and one again the next day', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    const processes = new FakeProcesses();
    await checkUnder(kit, processes);
    await checkUnder(kit, processes);
    assert.equal(rollupsOf(processes).length, 1);
    kit.clock.advance(24 * 60 * MINUTE);
    await checkUnder(kit, processes);
    assert.equal(rollupsOf(processes).length, 2);
  });

  it('starts none for a team with no day start', async () => {
    const kit = await teamWithAlphaTab(TEAM);
    const processes = new FakeProcesses();
    await checkUnder(kit, processes);
    assert.deepEqual(rollupsOf(processes), []);
  });

  it('logs a start that failed and leaves the day to the next run', async () => {
    const kit = await teamWithAlphaTab(DAY_START);
    const processes = new FakeProcesses().onStart(NODE, { kind: 'missing' });
    await checkUnder(kit, processes);
    await checkUnder(kit, processes);
    assert.equal(rollupsOf(processes).length, 1);
    assert.equal(kit.files.get(RUN_LOG), '2030-01-08T10:00:00.000Z FAILED to start: node was not found\n');
  });
});

describe('hook wake-check on a full host (T8427)', () => {
  const ON: JsonRecord = { ...TEAM, host: { cpuMaxPct: 95 }, wake: { batchSeconds: 0 } };
  const LOOK_MS = 15 * SECOND;

  /** Alpha's tab on a host `cpu` busy, past its first check, with p1 work handed since. */
  async function fullHost(config: JsonRecord = ON): Promise<{ readonly kit: CliHarness; readonly cpu: FakeCpuCounters; readonly look: () => Promise<unknown>; readonly release: (calm?: number) => Promise<void> }> {
    const kit = await teamWithAlphaTab(config);
    const cpu = new FakeCpuCounters(kit.clock, 100);
    const look = async (): Promise<unknown> => answerOf(await kit.run(['hook', 'wake-check'], { stdin: payload(), transcripts: new MemoryTranscripts(), cpu }));
    await look();
    /** The host calms down, and a minute later another tab's check runs the idle pass, which releases. */
    const release = async (calm = 20): Promise<void> => {
      cpu.busy(calm);
      kit.clock.advance(61 * SECOND);
      await kit.run(['hook', 'wake-check'], { stdin: payload({}, LEAD_TAB), transcripts: new MemoryTranscripts(), cpu, env: { CLAUDE_CODE_SESSION_ID: LEAD_TAB } });
    };
    await kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: LEAD_TAB } });
    return { kit, cpu, look, release };
  }
  const HELD = { kind: 'wait', watch: watchOf(), asks: join(ASKS, 'alpha'), recheckAt: null };
  const kindOf = (answer: unknown): unknown => (isRecord(answer) ? answer['kind'] : undefined);

  it('holds a wake for handed work, recording nothing, and wakes for it once released', async () => {
    const { kit, look, release } = await fullHost();
    await hand(kit, 'Fix the login', 'p1');
    assert.deepEqual(await look(), HELD);
    assert.deepEqual([await logLines(kit), await keptPrompt(kit)], [[], undefined]);
    await release();
    const woke = await look();
    assert.deepEqual([kindOf(woke), isRecord(woke) ? woke['ids'] : []], ['wake', ['T1']]);
    assert.equal(kindOf(await look()), 'wait', 'once');
  });

  it('keeps an urgent line for the wake it is held for', async () => {
    const { kit, look, release } = await fullHost();
    await kit.run(['inbox', 'add', '--session', 'lead', '--to', 'alpha', '--wake', 'now', '--text', 'the api is down']);
    assert.deepEqual(await look(), HELD);
    assert.equal((await new WakeAsks(kit.files, ASKS).read('alpha')).length, 1);
    await release();
    assert.match(JSON.stringify(await look()), /the api is down/);
  });

  it('wakes for nothing that is gone by the release: work dropped since, or wakes turned off', async () => {
    const done = await fullHost();
    await hand(done.kit, 'Fix the login', 'p1');
    assert.deepEqual(await done.look(), HELD);
    await done.release();
    const dropped = await done.kit.run(['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'alpha']);
    assert.equal(dropped.code, EXIT.ok, dropped.stderr.join('\n'));
    assert.equal(kindOf(await done.look()), 'wait');

    const off = await fullHost();
    await hand(off.kit, 'Fix the login', 'p1');
    assert.deepEqual(await off.look(), HELD);
    await off.release();
    await off.kit.files.write(join(TEAM_HOME, 'config.json'), formatConfig({ ...ON, wake: { enabled: false } }));
    assert.equal(kindOf(await off.look()), 'off');
  });

  it('stays asleep after its release when the session was stopped since: the week stop holds it', async () => {
    const { kit, look, release } = await fullHost({ ...ON, budget: { enabled: true, weeklyLimitW: 1_000_000_000, overAction: 'warn' } });
    await hand(kit, 'Fix the login', 'p1');
    assert.deepEqual(await look(), HELD);
    await release();
    await stopTheWeek(kit);
    assert.equal(kindOf(await look()), 'wait');
    assert.deepEqual(await logLines(kit), []);
  });

  it('spends no try of an API retry it holds', async () => {
    const { kit, look, release } = await fullHost();
    await failedTab(kit, kit.clock.now() - MINUTE, 'server_error');
    assert.deepEqual(await look(), HELD);
    assert.equal((await alphaEntryOf(kit))?.apiError?.retries, 0);
    await release();
    assert.equal(kindOf(await look()), 'wake');
    assert.equal((await alphaEntryOf(kit))?.apiError?.retries, 1);
  });

  it('starts no process for a hold, and one for its release, as the mod looks', async () => {
    const { kit, look, release } = await fullHost();
    const looks = new LookSchedule(10 * MINUTE, (path) => kit.files.modifiedAt(path));
    let asks = 0;
    const tick = async (times: number): Promise<string[]> => {
      const kinds: string[] = [];
      for (let n = 0; n < times; n += 1) {
        kit.clock.advance(LOOK_MS);
        if (await looks.due(kit.clock.now())) {
          asks += 1;
          const answer = await look();
          assert.ok(isRecord(answer));
          kinds.push(String(answer['kind']));
          if (answer['kind'] === 'wait') {
            looks.waitFor(watchOf(), null);
          }
        }
      }
      return kinds;
    };
    await tick(2);
    await hand(kit, 'Fix the login', 'p1');
    asks = 0;
    assert.deepEqual(await tick(30), ['wait'], 'the one ask the handed work itself costs');
    await release();
    assert.deepEqual(await tick(4), ['wake']);
    assert.equal(asks, 2);
  });

  it('marks no resume of a turn the usage limit stopped as sent while it holds it', async () => {
    const { kit, look, release } = await fullHost();
    await failedTab(kit, kit.clock.now() - 24 * 60 * MINUTE, 'rate_limit');
    const before = await alphaEntryOf(kit);
    assert.deepEqual(await look(), HELD);
    assert.deepEqual(await alphaEntryOf(kit), before);
    await release();
    assert.equal(kindOf(await look()), 'wake');
  });

  it('claims no login retry it holds, so the tab is sent on once released', async () => {
    const { kit, look, release } = await fullHost();
    const marker = formatLoginMarker(stuckMarker([ALPHA_TAB], RECOVERED_AT));
    await kit.files.write(MARKER, marker);
    const held = await look();
    assert.deepEqual([kindOf(held), isRecord(held) ? held['recheckAt'] : undefined, await kit.files.read(MARKER)], ['wait', null, marker]);
    await release();
    assert.equal(kindOf(await look()), 'wake');
  });

  it('settles no day start it holds, which wakes the tab once released', async () => {
    const { kit, look, release } = await fullHost({ ...ON, wake: { batchSeconds: 0, dayStartUtc: '06:00' } });
    await hand(kit, 'Tidy the docs', 'p3');
    assert.deepEqual(await look(), HELD);
    assert.deepEqual(await logLines(kit), []);
    await release();
    assert.match(JSON.stringify(await look()), /woke this tab for the day start: T1 /);
  });

  it('wakes on no release that is damaged', async () => {
    const { kit, look } = await fullHost();
    await hand(kit, 'Fix the login', 'p1');
    await look();
    await kit.files.write(join(KIT, 'host.lock.held-wakes', 'app.alpha.go'), 'damaged');
    assert.deepEqual(await look(), HELD);
  });
});
