import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import type { HostSource, ShippedHosts } from '../composition/host-ports.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { MeetingSchedule } from '../meeting/schedule.ts';
import { HOOKS_ONLY_HOST, hostTelling, NO_SESSION_HOST, SHIPPED_HOST, shippedHost } from '../testing/host.ts';
import type { PromptOrigin, RestartRequest } from '../refresh/state.ts';
import { RefreshStore } from '../refresh/store.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { HOLDING_BUDGET, PACE_HOLD_BUDGET, runAheadOfPace, stopTheWeek, storeTaskSpend } from '../testing/budget-hold.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { CONTEXT_MAX_CHARS } from '../rules/pack.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { WAKING_HOST, wakingHosts } from '../testing/waking-host.ts';
import { APP, AUTO_RESTART_TEAM, CLAUDE_SESSION, CliHarness, contextOf, EVENTS_PATH, LONG_RULES_TEAM, rulesToOverflow, TEAM, TEAM_HOME, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { WakePrompts } from '../wake/prompts.ts';
import { EXIT } from './runtime.ts';

const STATE = (id: string): string => join(TEAM_HOME, 'state', 'refresh', `${id}.json`);
// Each session's handover sits in a folder of its own (T6412).
const HANDOVER = (id: string): string => join(TEAM_HOME, 'handover', id, `${id}.md`);
const TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'app', `${CLAUDE_SESSION}.jsonl`);
const SILENT: CliResult = { code: EXIT.ok, stdout: [], stderr: [] };

/** A transcript whose last main-thread reply read `tokens` tokens of context. */
function transcript(tokens: number): string {
  const reply = { type: 'assistant', isSidechain: false, message: { usage: { input_tokens: 2, cache_read_input_tokens: tokens - 2, output_tokens: 9 } } };
  return `${JSON.stringify({ type: 'user', isSidechain: false, message: { content: 'go' } })}\n${JSON.stringify(reply)}\n`;
}

/** The lines of a background command started by call `toolu_bg` at the harness's clock, and of its end. */
const BACKGROUND_START = [
  { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: {} }] } },
  {
    type: 'user',
    timestamp: '2030-01-08T09:30:00.000Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Command running in background with ID: b1' }] },
    toolUseResult: { stdout: '', backgroundTaskId: 'b1' },
  },
]
  .map((entry) => `${JSON.stringify(entry)}\n`)
  .join('');
const BACKGROUND_END = `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n</task-notification>' })}\n`;

function stopPayload(stopHookActive = false, extra: JsonRecord = {}): string {
  return JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT, stop_hook_active: stopHookActive, ...extra });
}

function startPayload(source: string): string {
  return JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, source });
}

/** The Stop hook's one JSON line. */
function stopJson(result: CliResult): unknown {
  assert.equal(result.code, EXIT.ok);
  assert.equal(result.stdout.length, 1, result.stderr.join('\n'));
  return JSON.parse(result.stdout[0] ?? '');
}

/** Adds a task owned by `session` and marks it done, the boundary the Stop hook judges. */
async function finishTask(kit: CliHarness, session: string): Promise<CliResult> {
  const added = await kit.run(['add', '--title', 'Ship it', '--description', 'what and why', '--priority', 'p2', '--session', session]);
  assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
  const id = /^ADDED (T\d+) /.exec(added.stdout[0] ?? '')?.[1] ?? '';
  return kit.run(['set', id, '--status', 'done', '--note', 'shipped', '--evidence', 'abc1234', '--skill', 'none', '--followups', 'none', '--session', session]);
}

/** Adds an open task owned by `session`: work a fresh start carries on with (T1383). */
async function openTask(kit: CliHarness, session: string, priority = 'p2'): Promise<void> {
  const added = await kit.run(['add', '--title', 'Next one', '--description', 'what and why', '--priority', priority, '--session', session]);
  assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
}

/**
 * The owner's booked meeting M1 with alpha, bravo joining, as `meeting start M1` leaves it now (T2111). Written straight
 * to the schedule: the start also opens or wakes alpha's tab, which these specs do not judge.
 */
async function bookedMeetingStarted(kit: CliHarness): Promise<void> {
  const now = kit.clock.now();
  await new MeetingSchedule(kit.files, join(TEAM_HOME, 'state', 'meetings.jsonl')).write(
    { id: 'M1', at: now, minutes: 30, session: 'alpha', with: ['bravo'], tasks: [], about: 'the release plan', brief: null, status: 'started', startedAt: now, notifiedAt: null, by: 'lead', changedAt: now, note: null },
    now,
  );
}

const AS_ALPHA = { env: { TEAMRIG_SESSION: 'alpha' } };

/** `session`'s (alpha's) handover written after the Stop hook asked for it, so the next stop announces the fresh start. */
async function handoverWritten(kit: CliHarness, session = 'alpha'): Promise<RefreshStore> {
  await kit.files.write(TRANSCRIPT, transcript(300_000));
  await finishTask(kit, session);
  stopJson(await kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: session }, stdin: stopPayload() }));
  await kit.files.write(HANDOVER(session), '# In progress\n');
  assert.equal((await kit.run(['refresh', '--ready', '--session', session])).code, EXIT.ok);
  return new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
}

/** The hook (pid 7000) run through a shell by Claude Code (6900). */
const UNDER_CLAUDE = (): FakeSessionProcesses =>
  new FakeSessionProcesses(7000)
    .add({ pid: 7000, parentPid: 6900, name: 'bash.exe', commandLine: 'bash -c "node main.js hook stop"' })
    .add({ pid: 6900, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });

describe('runCli: context refresh', () => {
  it('takes the handover written after the ask as ready at the turn end, with no refresh --ready call (T2533)', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(kit, 'alpha');
    assert.match(JSON.stringify(stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }))), /"decision":"block"/);

    await kit.files.write(HANDOVER('alpha'), '# alpha\n## State\n- T2 half done\n');
    const fix = stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    assert.deepEqual(fix, {
      decision: 'block',
      reason:
        `teamrig: your handover is not ready yet: ${HANDOVER('alpha')} has no \`## Next steps\` section. It needs a \`## State\` and \`## Next steps\` section. ` +
        'Fix it and end your turn, or, if it is complete as it is, run `teamrig refresh --ready --session alpha`.',
    });
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }), SILENT, 'that version is asked about once');

    await kit.files.write(HANDOVER('alpha'), '# alpha\n## State\n- T2 half done\n## Next steps\n1. Finish T2.\n');
    assert.deepEqual(stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) })), {
      systemMessage: 'teamrig: app-alpha finished T1 and wrote its handover; type /clear for a fresh start',
      terminalSequence: '\u001b]0;[app] alpha: type /clear\u0007',
    });
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"ready","task":"T1".*"noticed":true/);
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }), SILENT, 'the notice shows once');
  });

  it("says the lead starts fresh on its own by default, a member waits for /clear, and refresh.autoRestart overrides either", async () => {
    const ready = async (config: JsonRecord, session: string): Promise<string | undefined> => {
      const kit = new CliHarness(config);
      await kit.files.write(TRANSCRIPT, transcript(300_000));
      await finishTask(kit, session);
      stopJson(await kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: session }, stdin: stopPayload() }));
      await kit.files.write(HANDOVER(session), '# In progress\n');
      return (await kit.run(['refresh', '--ready', '--session', session])).stdout[0];
    };
    const own = (path: string): string => `; your next start reads ${path}.`;
    const fresh = `Ready. End your turn now: teamrig starts you fresh once you are idle, or asks the user to type /clear${own(HANDOVER('lead'))}`;
    assert.equal(await ready(TEAM, 'lead'), fresh);
    assert.equal(await ready(TEAM, 'alpha'), `Ready. Ask the user to type /clear${own(HANDOVER('alpha'))}`);
    assert.equal(await ready({ ...TEAM, refresh: { autoRestart: true } }, 'alpha'), fresh.replace(HANDOVER('lead'), HANDOVER('alpha')));
    assert.equal(await ready({ ...TEAM, refresh: { autoRestart: false } }, 'lead'), `Ready. Ask the user to type /clear${own(HANDOVER('lead'))}`);

    const requested = await new CliHarness(TEAM).run(['refresh', 'bravo', '--session', 'lead']);
    assert.match(requested.stdout[0] ?? '', /; then type \/clear in its tab$/);
    const lead = await new CliHarness(TEAM).run(['refresh', 'lead', '--session', 'lead']);
    assert.match(lead.stdout[0] ?? '', /; then it starts fresh once idle$/);
  });

  it('asks for the handover at a task boundary over the threshold, then points the cleared session at it', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    const done = await finishTask(kit, 'alpha');
    assert.equal(done.code, EXIT.ok);
    assert.match(done.stdout[0] ?? '', /^SET T1 done,/);
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"boundary","task":"T1"/);

    const asked = await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
    assert.deepEqual(stopJson(asked), {
      decision: 'block',
      reason:
        `teamrig: your context is 300k (refresh at 120k) and you just finished T1. Write your handover to ${HANDOVER('alpha')}, replacing the whole file (your fresh start reads all of it), ` +
        'with only the state the register lacks (a how-to goes in a skill, a code map in a reference file it names), not task statuses, which your fresh start reads live from the register: a `## State` section (where things are; the scratchpad files, plan file ' +
        'and scheduled jobs the next session still needs; questions still open with the user) and a `## Next steps` section (the next step of each task in progress; what to check later, and when). ' +
        'If the work block decided something or gave up an approach, add a `## Decisions and dead ends` section too, a line each ' +
        '(`- decision: <what> (T<id>)`, `- dead-end: <what was tried and why it failed> (T<id>)`): your fresh start drafts each as a case record. ' +
        'Then end your turn: the turn end takes the handover as ready. Do not start new work.',
    });
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }), SILENT, 'asked once, never again in the continued turn');

    const early = await kit.run(['refresh', '--ready', '--session', 'alpha']);
    assert.deepEqual([early.code, early.stdout], [EXIT.refused, [`REFUSED write your handover to ${HANDOVER('alpha')} first`]]);
    await kit.files.write(HANDOVER('alpha'), '# In progress\n- T2: tests left\n');
    const ready = await kit.run(['refresh', '--ready', '--session', 'alpha']);
    const readyLine = `Ready. Ask the user to type /clear; your next start reads ${HANDOVER('alpha')}.`;
    assert.deepEqual(ready, { code: EXIT.ok, stdout: [readyLine], stderr: [] });
    assert.deepEqual((await kit.run(['refresh', '--ready'], AS_ALPHA)).stdout, [readyLine], 'the same answer again');

    assert.deepEqual(stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) })), {
      systemMessage: 'teamrig: app-alpha finished T1 and wrote its handover; type /clear for a fresh start',
      terminalSequence: '\u001b]0;[app] alpha: type /clear\u0007',
    });
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }), SILENT, 'the notice shows once');

    const note =
      `You were refreshed after T1; read your handover first: ${HANDOVER('alpha')}. Then carry on with its next steps. ` +
      'Read a file with the Read tool before you Edit or Write it: a read by cat or sed, or one before the refresh, does not count.';
    const cron = { cron: '3 13 * * *', prompt: 'budget check', recurring: true };
    await kit.files.append(
      TRANSCRIPT,
      `${JSON.stringify({ type: 'assistant', timestamp: '2030-01-08T09:00:00.000Z', message: { content: [{ type: 'tool_use', id: 'toolu_cron', name: 'CronCreate', input: cron }] } })}\n` +
        `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_cron', content: 'ok' }] }, toolUseResult: { id: 'c1', humanSchedule: cron.cron, recurring: true } })}\n`,
    );
    for (const source of ['compact', 'resume']) {
      assert.ok(!contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload(source) })).includes(note), source);
    }
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(fresh.includes(note));
    assert.ok(fresh.includes('Your old session had 1 scheduled job(s), which a /clear may have ended: run CronList'), 'a /clear may end the job');
    assert.ok(fresh.includes('- cron "3 13 * * *"'), 'so it is listed to check and make again');
    assert.ok(!contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('startup') })).includes(note), 'once');
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"refreshed"/);
  });

  it('still names the jobs a /clear kept at the next refresh, and lists them to make again once a new process ends them', async () => {
    const kit = new CliHarness();
    const second = join(USER_HOME, '.claude', 'projects', 'app', 'second.jsonl');
    const third = join(USER_HOME, '.claude', 'projects', 'app', 'third.jsonl');
    const cleared = (fresh: string): string => JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, source: 'clear', transcript_path: fresh });
    const carried = join(TEAM_HOME, 'state', 'refresh', 'alpha.carried.json');
    const kept = 'Your old session had 1 scheduled job(s), which a /clear may have ended';
    const remake = '- cron "3 13 * * *"';
    /** The next refresh asked and its handover written, from the session whose transcript is `path`. */
    const refreshFrom = async (path: string, handover: string): Promise<void> => {
      // The fresh start's first turn end measures its baseline; the refresh comes once the context grew past it.
      await kit.files.write(path, transcript(100_000));
      await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(false, { transcript_path: path }) });
      await kit.files.write(path, transcript(300_000));
      await finishTask(kit, 'alpha');
      stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(false, { transcript_path: path }) }));
      await kit.files.write(HANDOVER('alpha'), handover);
      assert.equal((await kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
      stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true, { transcript_path: path }) }));
    };

    await refreshFrom(TRANSCRIPT, '# first\n');
    const cron = { cron: '3 13 * * *', prompt: 'budget check', recurring: true };
    await kit.files.append(
      TRANSCRIPT,
      `${JSON.stringify({ type: 'assistant', timestamp: '2030-01-08T09:00:00.000Z', message: { content: [{ type: 'tool_use', id: 'toolu_cron', name: 'CronCreate', input: cron }] } })}\n` +
        `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_cron', content: 'ok' }] }, toolUseResult: { id: 'c1', humanSchedule: cron.cron, recurring: true } })}\n`,
    );
    assert.ok(contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: cleared(second) })).includes(kept), 'the first /clear keeps the job');
    assert.match((await kit.files.read(carried)) ?? '', /"transcript":".*second\.jsonl"/);

    await refreshFrom(second, '# second\n');
    const again = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: cleared(third) }));
    assert.ok(again.includes(kept), 'the second /clear still names the job its transcript never mentions');
    assert.ok(again.includes(remake), 'and lists it to check with CronList');

    await refreshFrom(third, '# third\n');
    const restarted = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('startup') }));
    assert.ok(restarted.includes(remake), 'a new process lost it, so it is listed to make again');
    assert.equal(await kit.files.read(carried), undefined, 'and nothing is left live to record');
  });

  it('moves the record on at a /clear the refresh did not ask for, and ends it at a new process', async () => {
    const kit = new CliHarness();
    const store = await handoverWritten(kit);
    const second = join(USER_HOME, '.claude', 'projects', 'app', 'second.jsonl');
    const third = join(USER_HOME, '.claude', 'projects', 'app', 'third.jsonl');
    const job = { id: 'c1', cron: '3 13 * * *', prompt: 'budget check', recurring: true, createdAt: Date.parse('2030-01-08T09:00:00.000Z') };
    const start = (source: string, fresh: string): string => JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, source, transcript_path: fresh });
    await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: start('clear', second) });
    await store.setCarried('alpha', { transcript: second, crons: [job] });
    await kit.files.write(second, transcript(1_000));

    await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: start('clear', third) });
    assert.deepEqual(await store.carried('alpha'), { transcript: third, crons: [job] }, 'a plain /clear moves it on');
    await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: start('compact', third) });
    assert.deepEqual(await store.carried('alpha'), { transcript: third, crons: [job] }, 'a compaction keeps it');
    await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: start('fork', third) });
    assert.deepEqual(await store.carried('alpha'), { transcript: third, crons: [job] }, 'a fork keeps it: its process is not known');
    await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: start('startup', third) });
    assert.equal(await store.carried('alpha'), undefined, 'a new process ends it');
  });

  it('keeps the identity of a tab whose title names no session across the refresh /clear, by its Claude Code process', async () => {
    const kit = new CliHarness();
    const start = (session: string, title: string): string => JSON.stringify({ session_id: session, cwd: APP, source: 'clear', session_title: title });
    assert.match(contextOf(await kit.run(['hook', 'session-start'], { stdin: start(CLAUDE_SESSION, 'alpha') })), /bound to the `alpha` session from its Claude Code title/);
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(kit, 'alpha');
    stopJson(await kit.run(['hook', 'stop'], { stdin: stopPayload() }));
    await kit.files.write(HANDOVER('alpha'), '# In progress\n');
    assert.equal((await kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    stopJson(await kit.run(['hook', 'stop'], { stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE() }));
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"noticed":true,.*"claudePid":6900/);

    const cleared = '9f8e7d6c-1111-2222-3333-444455556666';
    const elsewhere = new FakeSessionProcesses(7000).add({ pid: 7000, parentPid: 6800, name: 'bash.exe', commandLine: 'bash' }).add({ pid: 6800, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });
    const other = contextOf(await kit.run(['hook', 'session-start'], { stdin: start(cleared, 'release checks'), sessionProcesses: elsewhere }));
    assert.ok(!other.includes('alpha'), 'another Claude Code process binds nothing');
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { stdin: start(cleared, 'release checks'), sessionProcesses: UNDER_CLAUDE() }));
    assert.match(fresh, /This tab was bound to the `alpha` session: \/clear kept the Claude Code process/);
    assert.ok(fresh.includes(`You were refreshed after T1; read your handover first: ${HANDOVER('alpha')}`), fresh);
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"refreshed"/);
  });

  it('asks for the handover while background work the session started runs, naming it, and holds the notice until it reported back', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, `${BACKGROUND_START}${transcript(300_000)}`);
    await finishTask(kit, 'alpha');
    const asked = stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
    assert.match(JSON.stringify(asked), /"decision":"block".*you just finished T1.*A background task you started still runs: .*Then end your turn: the turn end takes the handover as ready/);

    await kit.files.write(HANDOVER('alpha'), '# In progress\n');
    await kit.files.write(TRANSCRIPT, `${BACKGROUND_START}${BACKGROUND_END}${BACKGROUND_START.replaceAll('toolu_bg', 'toolu_bg2')}${transcript(300_000)}`);
    assert.equal((await kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }), SILENT, 'no /clear notice over running work');
    await kit.files.write(TRANSCRIPT, `${BACKGROUND_START}${BACKGROUND_END}${BACKGROUND_START.replaceAll('toolu_bg', 'toolu_bg2')}${BACKGROUND_END.replace('toolu_bg', 'toolu_bg2')}`);
    assert.match(JSON.stringify(stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }))), /wrote its handover; type \/clear/);
  });

  it('arms the automatic restart once the handover is written and work follows, for the Claude Code the hook runs under', async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(kit);
    await openTask(kit, 'alpha');
    const processes = new FakeProcesses();
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    const underClaude = UNDER_CLAUDE();
    assert.deepEqual(stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: underClaude, processes })), {
      systemMessage: 'teamrig: app-alpha finished T1 and wrote its handover; teamrig starts it fresh once it has been idle 15 s (type anything to keep this context)',
      terminalSequence: '\u001b]0;[app] alpha: restarting\u0007',
    });
    const request = await store.restart('alpha');
    assert.ok(request);
    assert.deepEqual(request, { phase: 'pending', at: request.at, pid: 6900, hostSession: CLAUDE_SESSION, transcript: TRANSCRIPT, cwd: APP, supervised: true, effort: null });
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"claudePid":6900/);
    // Each look starts a PowerShell on Windows: a slow hook is killed at Claude Code's timeout.
    assert.deepEqual([underClaude.described, underClaude.lineages], [[], [7000]], 'the Claude Code process looked up once');
    const waiters = processes.hidden.filter((run) => run.args[1] === 'restart');
    assert.deepEqual(
      waiters.map((run) => [run.command, run.cwd, ...run.args]),
      [['/usr/bin/node', APP, '/opt/teamrig/dist/cli/main.js', 'restart', 'alpha', '--team', 'app', '--at', request.at, '--project', APP]],
    );
    assert.deepEqual(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(), sessionProcesses: UNDER_CLAUDE(), processes }), SILENT, 'announced once');
    assert.equal(processes.hidden.filter((run) => run.args[1] === 'restart').length, 1);
  });

  it('starts the restart in the folder the running host says the session started in, else in the folder of the turn end', async () => {
    const started = join(APP, 'started');
    const waiterOf = async (host: HostSource, projectVariable: string): Promise<readonly [string | undefined, readonly string[] | undefined]> => {
      const kit = new CliHarness(AUTO_RESTART_TEAM);
      await handoverWritten(kit);
      await openTask(kit, 'alpha');
      const processes = new FakeProcesses();
      const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: projectVariable, TEAMRIG_LAUNCHED: 'alpha' };
      await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes, host });
      const waiter = processes.hidden.find((run) => run.args[1] === 'restart');
      return [waiter?.cwd, waiter?.args.slice(-2)];
    };
    assert.deepEqual(await waiterOf(hostTelling({ projectDir: started }), APP), [started, ['--project', started]]);
    assert.deepEqual(await waiterOf(NO_SESSION_HOST, started), [APP, ['--project', APP]], 'a host telling no start folder');
  });

  it("arms nothing when the Stop hook runs in a forked worker outside the tab, and the tab's own Stop hook arms the tab's request", async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(kit);
    await openTask(kit, 'alpha');
    // The tab's Claude Code (6800) is alpha's live run; Claude Code ran a turn in a forked worker (6900) outside its tree.
    const tab = 6800;
    const worker = 6900;
    const FORK_SESSION = '0123abcd-0000-4000-8000-00000000000f';
    await new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write('alpha', {
      claudePid: tab,
      hostSession: CLAUDE_SESSION,
      transcript: TRANSCRIPT,
      at: '2030-01-08T09:00:00.000Z',
    });
    const memory = new FakeHostMemory().lists([
      { pid: tab, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T08:59:00Z') },
      { pid: worker, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T09:59:00Z') },
    ]);
    const forked = new FakeSessionProcesses(7000)
      .add({ pid: 7000, parentPid: worker, name: 'bash.exe', commandLine: 'bash -c "node main.js hook stop"' })
      .add({ pid: worker, parentPid: 1, name: 'claude.exe', commandLine: `claude --session-id ${FORK_SESSION} --fork-session --resume ${TRANSCRIPT}` })
      .add({ pid: tab, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });
    const forkTranscript = join(USER_HOME, '.claude', 'projects', 'app', `${FORK_SESSION}.jsonl`);
    await kit.files.write(forkTranscript, transcript(300_000));
    const processes = new FakeProcesses();
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    const fork = await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true, { session_id: FORK_SESSION, transcript_path: forkTranscript }), sessionProcesses: forked, processes, memory });
    assert.deepEqual(fork, SILENT, 'the worker gives no notice, which would keep the tab from giving its own');
    assert.deepEqual([await store.restart('alpha'), await store.parked('alpha')], [undefined, undefined], 'no request carries the worker');
    assert.deepEqual(processes.hidden.filter((run) => run.args[1] === 'restart'), []);

    // The tab's own Stop hook, under its Claude Code, arms the request for the tab: its pid, session and transcript.
    const inTab = new FakeSessionProcesses(7100)
      .add({ pid: 7100, parentPid: tab, name: 'bash.exe', commandLine: 'bash -c "node main.js hook stop"' })
      .add({ pid: tab, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });
    stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: inTab, processes, memory }));
    const request = await store.restart('alpha');
    assert.ok(request, 'the tab arms its own restart');
    assert.deepEqual(request, { phase: 'pending', at: request.at, pid: tab, hostSession: CLAUDE_SESSION, transcript: TRANSCRIPT, cwd: APP, supervised: true, effort: null });
  });

  it('records the level the turn ran at in the restart request, so the restart can tell a changed launch level (T2444)', async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(kit);
    await openTask(kit, 'alpha');
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    const stdin = stopPayload(true, { effort: { level: 'xhigh' } });
    await kit.run(['hook', 'stop'], { env, stdin, sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() });
    const request = await store.restart('alpha');
    assert.ok(request);
    assert.equal(request.effort, 'xhigh');
  });

  it('asks for /clear instead, leaving nothing armed, when the restart cannot start or is off (the default)', async () => {
    const missing = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(missing);
    await openTask(missing, 'alpha');
    const processes = new FakeProcesses().onStart('/usr/bin/node', { kind: 'missing' });
    const clear = {
      systemMessage: 'teamrig: app-alpha finished T1 and wrote its handover; type /clear for a fresh start',
      terminalSequence: '\u001b]0;[app] alpha: type /clear\u0007',
    };
    assert.deepEqual(stopJson(await missing.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes })), clear);
    assert.equal(await store.restart('alpha'), undefined);

    const off = new CliHarness();
    const offStore = await handoverWritten(off);
    const none = new FakeProcesses();
    assert.deepEqual(stopJson(await off.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: none })), clear);
    assert.deepEqual([await offStore.restart('alpha'), none.hidden.filter((run) => run.args[1] === 'restart')], [undefined, []]);
  });

  // #706: a failed lookup used to read as no Claude Code, and nothing said why the restart never came.
  it('logs why the lookup of its Claude Code failed on the row of the restart it stopped, and nothing for a lookup that works', async () => {
    const log = join(TEAM_HOME, 'state', 'refresh', 'restarts.jsonl');
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    for (const why of ['ps timed out after 20000 ms', 'ps exited with code 1: ps: cannot read /proc', 'powershell.exe gave no listing it could read: Access denied']) {
      const kit = new CliHarness(AUTO_RESTART_TEAM);
      const store = await handoverWritten(kit);
      await openTask(kit, 'alpha');
      const result = await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE().hideLineage(why), processes: new FakeProcesses() });
      assert.match(JSON.stringify(stopJson(result)), /type \/clear for a fresh start/);
      assert.equal(await store.restart('alpha'), undefined);
      const rows = ((await kit.files.read(log)) ?? '').split('\n').filter((line) => line !== '');
      assert.equal(rows.length, 1);
      const row: unknown = JSON.parse(rows[0] ?? '');
      assert.ok(isRecord(row));
      assert.deepEqual(
        [row['session'], row['result'], row['lookupFailure']],
        ['alpha', { kind: 'failed', why: "its session's process could not be looked up, so no restart was armed" }, why],
      );
    }
    const works = new CliHarness(AUTO_RESTART_TEAM);
    await handoverWritten(works);
    await openTask(works, 'alpha');
    await works.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() });
    assert.equal(await works.files.read(log), undefined, 'a lookup that works leaves the row to the restart');
  });

  it('holds the restart back when no work of its own follows the handover, for the wake that brings some to arm (T1383)', async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(kit);
    await openTask(kit, 'bravo');
    const processes = new FakeProcesses();
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    assert.deepEqual(stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes })), {
      systemMessage:
        'teamrig: app-alpha finished T1 and wrote its handover; it has no work it can start now, so teamrig starts it fresh once a wake brings it some (type anything to keep this context)',
      terminalSequence: '\u001b]0;[app] alpha: waits for work\u0007',
    });
    const parked = await store.parked('alpha');
    assert.ok(parked);
    assert.deepEqual(parked, { at: parked.at, hostSession: CLAUDE_SESSION, transcript: TRANSCRIPT, cwd: APP, supervised: true, effort: null });
    assert.deepEqual([await store.restart('alpha'), processes.hidden.filter((run) => run.args[1] === 'restart')], [undefined, []], 'no fresh start to sit idle');
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"noticed":true.*"claudePid":6900/);
  });

  it('holds the restart back when the only work of its own is work the WIP rule holds at its start (T6549)', async () => {
    // Work-conserving, the default (#2769), lets a session with nothing else borrow the share: only fixed holds T2.
    const kit = new CliHarness({ ...AUTO_RESTART_TEAM, budget: { weeklyLimitW: 1_000_000_000 }, priorities: { allocationPolicy: 'fixed' } });
    const store = await handoverWritten(kit);
    await openTask(kit, 'alpha');
    await storeTaskSpend(kit, 'alpha', 'T2', 150_000_000);
    const processes = new FakeProcesses();
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes }));
    assert.ok(await store.parked('alpha'), 'T2 is Improvements work, and Improvements has spent its 15%');
    assert.deepEqual([await store.restart('alpha'), processes.hidden.filter((run) => run.args[1] === 'restart')], [undefined, []]);
  });

  describe('the restart of a session whose rest cuts its work (T8399)', () => {
    const HELD_DAY_W = 150_000_000;
    const QUIET_NOW = { startUtc: '09:00', endUtc: '11:00', action: 'ask' };
    /** The host alpha's turn ends in, by its id among `shippedHosts`, and the team config keys beside the budget. */
    interface TurnEndSetup {
      readonly host?: string;
      readonly shippedHosts?: ShippedHosts;
      readonly team?: JsonRecord;
    }
    /** Alpha's turn end with its handover written, T2 open at `priority`, and what `rest` sets up on the team's budget. */
    const turnEnd = async (budget: JsonRecord, priority: string, rest: (kit: CliHarness) => Promise<void>, setup: TurnEndSetup = {}): Promise<'armed' | 'parked'> => {
      const { host, shippedHosts, team } = setup;
      const kit = new CliHarness({ ...AUTO_RESTART_TEAM, budget, ...team });
      const store = await handoverWritten(kit);
      await openTask(kit, 'alpha', priority);
      await rest(kit);
      const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP };
      const argv = ['hook', 'stop', ...(host === undefined ? [] : ['--host', host])];
      const options = { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses(), ...(shippedHosts === undefined ? {} : { shippedHosts }) };
      const reply = JSON.stringify(stopJson(await kit.run(argv, options)));
      const [parked, restart] = [await store.parked('alpha'), await store.restart('alpha')];
      assert.notEqual(parked === undefined, restart === undefined, 'either armed or parked');
      assert.equal(parked?.heldAt, parked?.at, 'parked as held, so the end of the hold arms it');
      assert.equal(reply.includes('hold its work now'), parked !== undefined, 'the notice names the hold only when it holds');
      assert.ok(!reply.includes('no work it can start now'), reply);
      return parked === undefined ? 'armed' : 'parked';
    };
    const spent = (kit: CliHarness): Promise<void> => storeTaskSpend(kit, 'alpha', 'T1', HELD_DAY_W);
    const nothing = async (): Promise<void> => {};

    const cases: readonly { readonly name: string; readonly budget: JsonRecord; readonly priority: string; readonly rest: (kit: CliHarness) => Promise<void>; readonly want: 'armed' | 'parked' }[] = [
      { name: 'parks it while the budget holds its p1 work', budget: HOLDING_BUDGET, priority: 'p1', rest: spent, want: 'parked' },
      { name: 'parks it while the budget holds its p3 work', budget: HOLDING_BUDGET, priority: 'p3', rest: spent, want: 'parked' },
      { name: 'arms it for p0 work, which goes on past the hold', budget: HOLDING_BUDGET, priority: 'p0', rest: spent, want: 'armed' },
      { name: 'arms it for a blocker past the hold', budget: HOLDING_BUDGET, priority: 'blocker', rest: spent, want: 'armed' },
      { name: "parks it for p0 work under the week's stop", budget: HOLDING_BUDGET, priority: 'p0', rest: (kit) => stopTheWeek(kit), want: 'parked' },
      { name: "arms it for a blocker under the week's stop", budget: HOLDING_BUDGET, priority: 'blocker', rest: (kit) => stopTheWeek(kit), want: 'armed' },
      { name: 'parks it for p1 work under the pace hold (T8400)', budget: PACE_HOLD_BUDGET, priority: 'p1', rest: runAheadOfPace, want: 'parked' },
      { name: 'arms it for p0 work under the pace hold (T8400)', budget: PACE_HOLD_BUDGET, priority: 'p0', rest: runAheadOfPace, want: 'armed' },
      { name: 'arms it for p2 work with room in the budget', budget: HOLDING_BUDGET, priority: 'p2', rest: (kit) => storeTaskSpend(kit, 'alpha', 'T1', 1_000_000), want: 'armed' },
      { name: 'arms it under overAction warn, which holds nothing', budget: { ...HOLDING_BUDGET, overAction: 'warn' }, priority: 'p2', rest: spent, want: 'armed' },
      { name: 'arms it with the budget off', budget: { enabled: false }, priority: 'p2', rest: nothing, want: 'armed' },
      { name: 'parks it for p2 work in quiet hours', budget: { enabled: true, overAction: 'ask', quietHours: QUIET_NOW }, priority: 'p2', rest: nothing, want: 'parked' },
      { name: 'arms it for p1 work in quiet hours that only ask', budget: { enabled: true, overAction: 'ask', quietHours: QUIET_NOW }, priority: 'p1', rest: nothing, want: 'armed' },
    ];
    for (const { name, budget, priority, rest, want } of cases) {
      it(name, async () => assert.equal(await turnEnd(budget, priority, rest), want));
    }

    // Only a wake check finds a hold over: a restart parked where none looks at the session would wait for a prompt.
    const HOOKS_HOST = 'antigravity-cli';
    const withHost = (host: string, team: JsonRecord = {}): JsonRecord => ({ hosts: [DEFAULT_HOST, host], ...team });
    const unwokenHosts: ShippedHosts = { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST), [HOOKS_HOST]: shippedHost((given) => SHIPPED_HOST(given)) };
    const looks: readonly { readonly name: string; readonly setup: TurnEndSetup; readonly want: 'armed' | 'parked' }[] = [
      { name: 'arms it with wake.enabled false, where no check looks for the end of the hold', setup: { team: { wake: { enabled: false } } }, want: 'armed' },
      { name: 'arms it on a host with neither a tab mod nor a wake through its program', setup: { host: HOOKS_HOST, shippedHosts: unwokenHosts, team: withHost(HOOKS_HOST) }, want: 'armed' },
      { name: 'parks it on a host woken through its program, whose sessions the idle pass checks', setup: { host: WAKING_HOST, shippedHosts: wakingHosts(), team: withHost(WAKING_HOST) }, want: 'parked' },
      { name: 'arms it on such a host with the idle pass off', setup: { host: WAKING_HOST, shippedHosts: wakingHosts(), team: withHost(WAKING_HOST, { open: { idle: { mode: 'off' } } }) }, want: 'armed' },
      { name: 'parks it on the default host with the idle pass off, whose tab mod checks', setup: { team: { open: { idle: { mode: 'off' } } } }, want: 'parked' },
    ];
    for (const { name, setup, want } of looks) {
      it(name, async () => assert.equal(await turnEnd(HOLDING_BUDGET, 'p1', spent, setup), want));
    }

    it("arms it for p2 work another session waits on, which a leader's cut never keeps waiting", async () => {
      const cut = async (kit: CliHarness): Promise<void> => {
        await storeTaskSpend(kit, 'alpha', 'T1', 40_000_000);
        const made = await kit.run(['budget', 'cut', 'alpha', '--reason', 'over on a p3', '--session', 'lead']);
        assert.equal(made.code, EXIT.ok, made.stderr.join('\n'));
      };
      const awaited = async (kit: CliHarness): Promise<void> => {
        const added = await kit.run(['add', '--title', 'Use it', '--description', 'what and why', '--priority', 'p2', '--session', 'bravo']);
        assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
        const started = await kit.run(['set', 'T3', '--status', 'in-progress', '--note', 'started', '--session', 'bravo']);
        assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
        const waits = await kit.run(['set', 'T3', '--status', 'waiting', '--waits', 'task:T2', '--note', 'needs it', '--session', 'bravo']);
        assert.equal(waits.code, EXIT.ok, [...waits.stdout, ...waits.stderr].join('\n'));
        await cut(kit);
      };
      assert.equal(await turnEnd(HOLDING_BUDGET, 'p2', cut), 'parked', 'nobody waits on it');
      assert.equal(await turnEnd(HOLDING_BUDGET, 'p2', awaited), 'armed');
    });

    it('arms the restart of the lead, woken anyway, whatever holds its work', async () => {
      const kit = new CliHarness({ ...AUTO_RESTART_TEAM, budget: HOLDING_BUDGET });
      const store = await handoverWritten(kit, 'lead');
      await openTask(kit, 'lead');
      await stopTheWeek(kit);
      stopJson(await kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: 'lead', CLAUDE_PROJECT_DIR: APP }, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() }));
      assert.deepEqual([await store.parked('lead'), (await store.restart('lead'))?.phase], [undefined, 'pending']);
    });
  });

  it('arms the restart of a session with no work of its own that is woken anyway: the lead, or a live recurring job', async () => {
    const armed = async (session: string, kit: CliHarness, store: RefreshStore): Promise<void> => {
      const processes = new FakeProcesses();
      const env = { TEAMRIG_SESSION: session, CLAUDE_PROJECT_DIR: APP };
      stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes }));
      assert.equal(await store.parked(session), undefined, `${session} is not held back`);
      assert.equal((await store.restart(session))?.phase, 'pending', `${session} is armed`);
      assert.deepEqual(processes.hidden.filter((run) => run.args[1] === 'restart').map((run) => run.args[2]), [session]);
    };

    // The lead: the owner, its inbox and its own checks wake it, never a task of its own.
    const lead = new CliHarness(AUTO_RESTART_TEAM);
    await armed('lead', lead, await handoverWritten(lead, 'lead'));

    // A member whose 10-minute check (CronCreate, recurring) would read its whole context again at every fire.
    const now = lead.clock.now();
    const cronCall = { type: 'assistant', isSidechain: false, timestamp: new Date(now).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_cron', name: 'CronCreate', input: { cron: '*/10 * * * *', prompt: 'check the inbox', recurring: true } }] } };
    const cronResult = { type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_cron', content: 'ok' }] }, toolUseResult: { id: 'job1', humanSchedule: '*/10 * * * *', recurring: true, durable: false } };
    const scheduled = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(scheduled);
    await scheduled.files.write(TRANSCRIPT, `${JSON.stringify(cronCall)}\n${JSON.stringify(cronResult)}\n${transcript(300_000)}`);
    await armed('alpha', scheduled, store);

    // A one-shot job wakes it once, not again and again: still held back for the wake that brings work.
    const once = new CliHarness(AUTO_RESTART_TEAM);
    const onceStore = await handoverWritten(once);
    const oneShot = (entry: typeof cronCall): string => JSON.stringify(entry).replace('"recurring":true', '"recurring":false');
    await once.files.write(TRANSCRIPT, `${oneShot(cronCall)}\n${JSON.stringify(cronResult).replace('"recurring":true', '"recurring":false')}\n${transcript(300_000)}`);
    stopJson(await once.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP }, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() }));
    assert.ok(await onceStore.parked('alpha'), 'a one-shot job does not arm it');
    assert.equal(await onceStore.restart('alpha'), undefined);
  });

  it('drops the restart held back once the session goes on from its context: a typed prompt, or a later turn end (T1383)', async () => {
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP };
    const parkedKit = async (): Promise<{ readonly kit: CliHarness; readonly store: RefreshStore }> => {
      const kit = new CliHarness(AUTO_RESTART_TEAM);
      const store = await handoverWritten(kit);
      stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() }));
      assert.ok(await store.parked('alpha'));
      return { kit, store };
    };
    const typedIn = await parkedKit();
    const typed = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, prompt: 'one more thing', session_title: 'app-alpha' });
    const cancelled = await typedIn.kit.run(['hook', 'inbox-reminder'], { env, stdin: typed });
    assert.ok(
      cancelled.stdout.includes('teamrig: the user typed, so the automatic restart is cancelled and you keep this context; a new handover is asked at your next task end, or once your context grew 24k more'),
      cancelled.stdout.join('\n'),
    );
    assert.equal(await typedIn.store.parked('alpha'), undefined);
    // #706: a held-back restart has no runner to log its end, so the prompt hook writes its row.
    const rows = ((await typedIn.kit.files.read(join(TEAM_HOME, 'state', 'refresh', 'restarts.jsonl'))) ?? '').split('\n').filter((line) => line !== '');
    assert.equal(rows.length, 1);
    const row: unknown = JSON.parse(rows[0] ?? '');
    assert.ok(isRecord(row));
    assert.deepEqual([row['session'], row['result']], ['alpha', { kind: 'cancelled', why: 'a person typed, so the restart held back for work was cancelled', by: { kind: 'person' } }]);

    const wentOn = await parkedKit();
    assert.deepEqual(await wentOn.kit.run(['hook', 'stop'], { env, stdin: stopPayload(), sessionProcesses: UNDER_CLAUDE() }), SILENT);
    assert.equal(await wentOn.store.parked('alpha'), undefined);
  });

  it('keeps the armed restart through a live scheduled job\'s prompt, which no one typed', async () => {
    const env = { TEAMRIG_SESSION: 'lead', CLAUDE_PROJECT_DIR: APP };
    const fire = { type: 'system', subtype: 'scheduled_task_fire', content: 'Running scheduled task', taskId: 'job1', prompt: 'check the inbox' };
    const promptOf = (text: string): string => JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT, prompt: text, session_title: 'app-lead' });
    const cancels = (run: { readonly stdout: readonly string[] }): boolean => run.stdout.some((line) => line.includes('automatic restart is cancelled'));
    const armedLead = async (): Promise<{ readonly kit: CliHarness; readonly store: RefreshStore }> => {
      const kit = new CliHarness(AUTO_RESTART_TEAM);
      const store = await handoverWritten(kit, 'lead');
      stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() }));
      assert.equal((await store.restart('lead'))?.phase, 'pending');
      return { kit, store };
    };
    const append = async (kit: CliHarness, text: string): Promise<void> => kit.files.write(TRANSCRIPT, `${(await kit.files.read(TRANSCRIPT)) ?? ''}${text}`);

    // A job the transcript made (CronCreate) fires its prompt.
    const made = await armedLead();
    const now = made.kit.clock.now();
    const cronCall = { type: 'assistant', isSidechain: false, timestamp: new Date(now).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_cron', name: 'CronCreate', input: { cron: '*/10 * * * *', prompt: 'check the inbox', recurring: true } }] } };
    const cronResult = { type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_cron', content: 'ok' }] }, toolUseResult: { id: 'job1', humanSchedule: '*/10 * * * *', recurring: true, durable: false } };
    await made.kit.files.write(TRANSCRIPT, `${JSON.stringify(cronCall)}\n${JSON.stringify(cronResult)}\n${(await made.kit.files.read(TRANSCRIPT)) ?? ''}`);
    await append(made.kit, `${JSON.stringify(fire)}\n`);
    const fired = await made.kit.run(['hook', 'inbox-reminder'], { env, stdin: promptOf('check the inbox') });
    assert.ok(!cancels(fired), fired.stdout.join('\n'));
    assert.equal((await made.store.restart('lead'))?.phase, 'pending', 'still armed');
    // The same prompt typed by the person, once the turn ended, cancels it.
    await append(made.kit, transcript(300_000));
    const typed = await made.kit.run(['hook', 'inbox-reminder'], { env, stdin: promptOf('check the inbox') });
    assert.ok(cancels(typed), typed.stdout.join('\n'));
    assert.equal(await made.store.restart('lead'), undefined);

    // A job a /clear left live in the process: the carried record of this transcript names it, the transcript does not.
    const inherited = await armedLead();
    const job = { id: 'job1', cron: '*/10 * * * *', prompt: 'check the inbox', recurring: true, createdAt: inherited.kit.clock.now() - 60_000 };
    await inherited.store.setCarried('lead', { transcript: TRANSCRIPT, crons: [job] });
    await append(inherited.kit, `${JSON.stringify(fire)}\n`);
    const kept = await inherited.kit.run(['hook', 'inbox-reminder'], { env, stdin: promptOf('check the inbox') });
    assert.ok(!cancels(kept), kept.stdout.join('\n'));
    assert.equal((await inherited.store.restart('lead'))?.phase, 'pending', 'an inherited job\'s prompt keeps it armed');

    // A fire Claude Code folded (it ran nothing) ends the transcript while the person types: their prompt is no job's.
    const folded = await armedLead();
    await folded.store.setCarried('lead', { transcript: TRANSCRIPT, crons: [job] });
    await append(folded.kit, `${JSON.stringify(fire)}\n`);
    const person = await folded.kit.run(['hook', 'inbox-reminder'], { env, stdin: promptOf('one more thing') });
    assert.ok(cancels(person), person.stdout.join('\n'));
    assert.equal(await folded.store.restart('lead'), undefined);

    // A carried record of another transcript (a new process lost its jobs) names no live job.
    const stale = await armedLead();
    await stale.store.setCarried('lead', { transcript: '/elsewhere.jsonl', crons: [job] });
    await append(stale.kit, `${JSON.stringify(fire)}\n`);
    assert.ok(cancels(await stale.kit.run(['hook', 'inbox-reminder'], { env, stdin: promptOf('check the inbox') })));
  });

  it('reads no transcript for a scheduled prompt while no restart waits', async () => {
    const env = { TEAMRIG_SESSION: 'lead', CLAUDE_PROJECT_DIR: APP };
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(kit, 'lead');
    const fire = { type: 'system', subtype: 'scheduled_task_fire', content: 'Running scheduled task', taskId: 'job1', prompt: 'check the inbox' };
    await kit.files.write(TRANSCRIPT, `${(await kit.files.read(TRANSCRIPT)) ?? ''}${JSON.stringify(fire)}\n`);
    const tails: string[] = [];
    const readTail = kit.files.readTail.bind(kit.files);
    kit.files.readTail = async (path: string, maxBytes: number): Promise<string | undefined> => {
      tails.push(path);
      return readTail(path, maxBytes);
    };
    const prompt = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT, prompt: 'check the inbox', session_title: 'app-lead' });
    await kit.run(['hook', 'inbox-reminder'], { env, stdin: prompt });
    assert.deepEqual([await store.parked('lead'), await store.restart('lead')], [undefined, undefined], 'no restart waits');
    assert.deepEqual(tails, [], 'the transcript is read only when a restart waits on the prompt');
  });

  it('cancels the armed restart when the user types, keeping the context until a later task end or more growth', async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(kit);
    await openTask(kit, 'alpha');
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP };
    stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() }));
    assert.equal((await store.restart('alpha'))?.phase, 'pending');
    const typed = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, prompt: 'one more thing', session_title: 'app-alpha' });
    const cancelled = await kit.run(['hook', 'inbox-reminder'], { env, stdin: typed });
    assert.ok(
      cancelled.stdout.includes('teamrig: the user typed, so the automatic restart is cancelled and you keep this context; a new handover is asked at your next task end, or once your context grew 24k more'),
      cancelled.stdout.join('\n'),
    );
    assert.equal(await store.restart('alpha'), undefined);
    assert.ok(!(await kit.run(['hook', 'inbox-reminder'], { env, stdin: typed })).stdout.some((line) => line.includes('restart')), 'said once');
    assert.deepEqual(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(), sessionProcesses: UNDER_CLAUDE() }), SILENT, 'not announced again');

    await finishTask(kit, 'alpha');
    assert.match(JSON.stringify(stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload() }))), /"decision":"block".*you just finished T3/);
  });

  // #706: the restart log could not tell a person's prompt from teamrig's wake or a peer's message.
  it("records where the prompt that cancelled the restart came from: a person, teamrig's wake (turn log on or off) or a peer's message", async () => {
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP };
    const peerText = '<cross-session-message from="lead">Ship T1 first</cross-session-message>';
    const cases: readonly { readonly prompt: string; readonly origin: PromptOrigin; readonly line: string; readonly turnLogOff?: boolean }[] = [
      { prompt: 'one more thing', origin: { kind: 'person' }, line: 'teamrig: the user typed, so the automatic restart is cancelled' },
      { prompt: 'You have new work: T1', origin: { kind: 'wake' }, line: "teamrig: teamrig's wake of the tab arrived, so the automatic restart is cancelled" },
      { prompt: peerText, origin: { kind: 'peer', from: 'lead' }, line: 'teamrig: a message from lead arrived, so the automatic restart is cancelled' },
      { prompt: '<cross-session-message>hi</cross-session-message>', origin: { kind: 'peer', from: null }, line: "teamrig: a peer's message arrived, so the automatic restart is cancelled" },
      { prompt: 'You have new work: T1', origin: { kind: 'wake' }, line: "teamrig: teamrig's wake of the tab arrived, so the automatic restart is cancelled", turnLogOff: true },
    ];
    for (const { prompt, origin, line, turnLogOff } of cases) {
      const kit = new CliHarness(turnLogOff === true ? { ...AUTO_RESTART_TEAM, turnLog: { enabled: false } } : AUTO_RESTART_TEAM);
      const store = await handoverWritten(kit);
      await openTask(kit, 'alpha');
      stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() }));
      const request = await store.restart('alpha');
      assert.ok(request);
      await new WakePrompts(kit.files, join(TEAM_HOME, 'state', 'wake')).remember('alpha', { tab: CLAUDE_SESSION, text: 'You have new work: T1' });
      const result = await kit.run(['hook', 'inbox-reminder'], { env, stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, prompt, session_title: 'app-alpha' }) });
      assert.ok(result.stdout.some((text) => text.includes(line)), result.stdout.join('\n'));
      assert.deepEqual(await store.takeCancel('alpha', request.at), { at: request.at, origin }, `${origin.kind}${turnLogOff === true ? ', turn log off' : ''}`);
      assert.equal(await store.restart('alpha'), undefined);
    }
  });

  // #2996: a wake sent through a restart the tab holds must not cancel it, or the woken turn ends with no fresh start.
  it('keeps the pending restart through the one wake the wake check sent through it; any other prompt still cancels it', async () => {
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP };
    const wakeText = 'You have new work: T1';
    const prompted = (kit: CliHarness, prompt: string): Promise<CliResult> =>
      kit.run(['hook', 'inbox-reminder'], { env, stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, prompt, session_title: 'app-alpha' }) });
    const armed = async (): Promise<{ kit: CliHarness; store: RefreshStore; request: RestartRequest }> => {
      const kit = new CliHarness(AUTO_RESTART_TEAM);
      const store = await handoverWritten(kit);
      await openTask(kit, 'alpha');
      stopJson(await kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes: new FakeProcesses() }));
      const request = await store.restart('alpha');
      assert.ok(request?.phase === 'pending');
      return { kit, store, request };
    };

    const { kit, store, request } = await armed();
    await new WakePrompts(kit.files, join(TEAM_HOME, 'state', 'wake')).remember('alpha', { tab: CLAUDE_SESSION, text: wakeText, throughRestart: request.at });
    assert.ok(!(await prompted(kit, wakeText)).stdout.some((line) => line.includes('restart')), 'no cancel line');
    assert.deepEqual(await store.restart('alpha'), request, 'the marked wake keeps the request');
    assert.equal(await store.takeCancel('alpha', request.at), undefined, 'and records no cancel');
    assert.ok((await prompted(kit, wakeText)).stdout.some((line) => line.includes('teamrig: the user typed, so the automatic restart is cancelled')), 'the same text again is a person typing');
    assert.equal(await store.restart('alpha'), undefined);

    const peer = await armed();
    await new WakePrompts(peer.kit.files, join(TEAM_HOME, 'state', 'wake')).remember('alpha', { tab: CLAUDE_SESSION, text: wakeText, throughRestart: peer.request.at });
    assert.ok((await prompted(peer.kit, '<cross-session-message from="lead">Ship T1 first</cross-session-message>')).stdout.some((line) => line.includes('a message from lead arrived')));
    assert.equal(await peer.store.restart('alpha'), undefined, "a peer's message still cancels it");

    const older = await armed();
    await new WakePrompts(older.kit.files, join(TEAM_HOME, 'state', 'wake')).remember('alpha', { tab: CLAUDE_SESSION, text: wakeText, throughRestart: '2030-01-08T08:00:00.000Z' });
    assert.ok((await prompted(older.kit, wakeText)).stdout.some((line) => line.includes("teamrig's wake of the tab arrived, so the automatic restart is cancelled")));
    assert.equal(await older.store.restart('alpha'), undefined, 'a wake sent through an earlier request cancels a later one');
  });

  it('leaves a restart that is already ending the session alone', async () => {
    const kit = new CliHarness();
    const store = await handoverWritten(kit);
    const request: RestartRequest = { phase: 'ending', at: '2030-01-08T10:00:00.000Z', pid: 6900, hostSession: CLAUDE_SESSION, transcript: TRANSCRIPT, cwd: APP, supervised: true, effort: null };
    await store.setRestart('alpha', request);
    const result = await kit.run(['hook', 'inbox-reminder'], { ...AS_ALPHA, stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, prompt: 'hi' }) });
    assert.ok(!result.stdout.some((line) => line.includes('restart')));
    assert.deepEqual(await store.restart('alpha'), request);
  });

  it('says to type /clear by default, the automatic restart being off', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(kit, 'alpha');
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
    await kit.files.write(HANDOVER('alpha'), '# In progress\n');
    assert.deepEqual((await kit.run(['refresh', '--ready', '--session', 'alpha'])).stdout, [`Ready. Ask the user to type /clear; your next start reads ${HANDOVER('alpha')}.`]);
    assert.match((await kit.run(['refresh', 'bravo', '--session', 'lead'])).stdout.join('\n'), /; then type \/clear in its tab$/);
  });

  it('asks a plain opus session that started fresh at 122k once it grew 24k, never waiting for 250k (T4083)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false }, launch: { alpha: { model: 'opus' } } });
    const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'refreshed', task: 'T1', at: '2030-01-08T09:59:00.000Z', baseline: null });
    const stop = async (tokens: number): Promise<CliResult> => {
      await kit.files.write(TRANSCRIPT, transcript(tokens));
      return kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
    };
    assert.deepEqual(await stop(122_000), SILENT, 'the first turn end only measures');
    const measured = (await kit.files.read(STATE('alpha'))) ?? '';
    assert.match(measured, /"baseline":122000/);
    assert.doesNotMatch(measured, /largeWindow/);
    assert.deepEqual(await stop(145_999), SILENT, 'no ask before its baseline + 24k');
    assert.match(JSON.stringify(stopJson(await stop(146_000))), /"decision":"block","reason":"teamrig: your context is 146k \(refresh at 120k\)/);
  });

  it('drafts each decision and dead end the handover names at the fresh start, and lists them to settle (#2931)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await handoverWritten(kit);
    await kit.files.write(
      HANDOVER('alpha'),
      '## State\n\nx\n\n## Decisions and dead ends\n\n- decision: Keep the old parser (T1)\n- dead-end: Retrying hid the lock\n- an aside\n\n## Next steps\n\n1. y\n',
    );
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(fresh.includes('Your handover named 2 decision(s) and dead end(s); each is a draft case record now.'), fresh);
    assert.match(fresh, /- C\d+ \(decision\) Keep the old parser/);
    assert.match(fresh, /- C\d+ \(dead-end\) Retrying hid the lock/);
    assert.ok(fresh.includes('(1 line(s) under ## Decisions and dead ends were left out: 0 past the first 10, 1 not'), fresh);
    assert.ok(fresh.includes(', 0 held a secret)'), fresh);
    const names = await kit.files.list(join(TEAM_HOME, 'cases'));
    assert.equal(names.filter((name) => /-(keep-the-old-parser|retrying-hid-the-lock)\.md$/.test(name)).length, 2, names.join(', '));
  });

  it("lets the session that wrote a handover line about a peer's task confirm its draft, and check names that session (#2931)", async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await handoverWritten(kit);
    const added = await kit.run(['add', '--title', 'Parse it', '--description', 'what and why', '--priority', 'p2', '--owner', 'bravo', '--session', 'bravo']);
    const peer = /^ADDED (T\d+) /.exec(added.stdout[0] ?? '')?.[1] ?? assert.fail(added.stdout.join('\n'));
    await kit.files.write(HANDOVER('alpha'), `## State\n\nx\n\n## Decisions and dead ends\n\n- decision: Keep the old parser (${peer})\n\n## Next steps\n\n1. y\n`);
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    const id = /- (C\d+) \(decision\) Keep the old parser/.exec(fresh)?.[1] ?? assert.fail(fresh);
    kit.clock.advance(25 * 3_600_000);
    assert.match((await kit.run(['check', '--session', 'lead'])).stdout.join('\n'), new RegExp(`CASE-UNCONFIRMED.*${id}.*: alpha confirms it`));
    const refused = await kit.run(['case', 'confirm', id, '--why', 'it parses both forms', '--session', 'bravo']);
    assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, [`REFUSED ${id} is confirmed by its owning session, alpha, not bravo`]]);
    const confirmed = await kit.run(['case', 'confirm', id, '--why', 'it parses both forms', '--session', 'alpha']);
    assert.deepEqual([confirmed.code, confirmed.stdout], [EXIT.ok, [`CONFIRMED ${id} (decision) Keep the old parser`]]);
  });

  it('leaves a handover line holding a secret out of the drafts, counted, and names a line captured before by its record (#2931)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false }, register: { secretPatterns: ['zz-secret-[0-9]+'] } });
    await handoverWritten(kit);
    const handover = '## State\n\nx\n\n## Decisions and dead ends\n\n- decision: Rotate zz-secret-42 next week (T1)\n- dead-end: Retrying hid the lock\n\n## Next steps\n\n1. y\n';
    await kit.files.write(HANDOVER('alpha'), handover);
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(fresh.includes('Your handover named 1 decision(s) and dead end(s)'), fresh);
    assert.ok(fresh.includes('(1 line(s) under ## Decisions and dead ends were left out: 0 past the first 10, 0 not'), fresh);
    assert.ok(fresh.includes(', 1 held a secret)'), fresh);
    assert.ok(!fresh.includes('zz-secret'), fresh);
    const cases = join(TEAM_HOME, 'cases');
    const names = await kit.files.list(cases);
    assert.equal(names.length, 1, names.join(', '));
    assert.ok(!names.some((name) => name.includes('zz-secret') || name.includes('rotate')), names.join(', '));
    const files = await Promise.all(names.map(async (name) => (await kit.files.read(join(cases, name))) ?? ''));
    assert.ok(!files.some((file) => file.includes('zz-secret')));

    // A later handover keeping the line writes no second record at its fresh start and names the first. The fresh
    // start's first turn end measures its baseline; the refresh comes once the context grew past it.
    await kit.files.write(TRANSCRIPT, transcript(100_000));
    await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(kit, 'alpha');
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
    await kit.files.write(HANDOVER('alpha'), handover.replace('\nx\n', '\nx, a block on\n'));
    assert.equal((await kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const again = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    const first = /- (C\d+) \(dead-end\) Retrying hid the lock/.exec(fresh)?.[1] ?? assert.fail(fresh);
    assert.ok(again.includes(`(1 line(s) under ## Decisions and dead ends were captured at an earlier start already: ${first})`), again);
    assert.ok(!again.includes('Your handover named'), again);
    assert.equal((await kit.files.list(cases)).length, 1);
  });

  it('says so when it cannot read the handover for its decisions, and the fresh start goes on (#2931)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await handoverWritten(kit);
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    kit.files.denyRead(HANDOVER('alpha'));
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(fresh.includes('You were refreshed after T1'), fresh);
    assert.ok(fresh.includes('could not draft the decisions and dead ends your handover names (EACCES'), fresh);
    assert.deepEqual(await kit.files.list(join(TEAM_HOME, 'cases')), []);
  });

  it('never asks a fresh start to refresh again before its context grew: 130k against 120k', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await handoverWritten(kit);
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    assert.ok(contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') })).includes('You were refreshed after T1'));
    const stop = async (tokens: number): Promise<CliResult> => {
      await kit.files.write(TRANSCRIPT, transcript(tokens));
      return kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
    };
    assert.deepEqual(await stop(130_000), SILENT, 'the first turn end only measures');
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"refreshed".*"baseline":130000/);
    assert.deepEqual(await stop(130_000), SILENT, 'no clear loop');
    for (let task = 0; task < 3; task += 1) {
      await finishTask(kit, 'alpha');
      assert.deepEqual(await stop(140_000), SILENT, 'nor after tasks with no growth');
    }
    assert.match(JSON.stringify(stopJson(await stop(154_000))), /"decision":"block","reason":"teamrig: your context is 154k/, 'asked once it grew 24k');
  });

  it('carries what the owner typed in the old session to the fresh start, the prompts after the handover marked', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await handoverWritten(kit);
    const line = (entry: object): string => `${JSON.stringify(entry)}\n`;
    await kit.files.append(
      TRANSCRIPT,
      line({ type: 'user', message: { role: 'user', content: 'Decision: approve the release after the photos' } }) +
        line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_w', name: 'Write', input: { file_path: HANDOVER('alpha'), content: '# x' } }] } }) +
        line({ type: 'user', message: { role: 'user', content: 'Hold the migration until Monday' } }) +
        line({ type: 'user', message: { role: 'user', content: '<task-notification>done</task-notification>' } }),
    );
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const owner = join(TEAM_HOME, 'handover', 'alpha.owner.md');
    await kit.files.write(owner, 'left from an earlier refresh');
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(fresh.includes(`The owner typed 3 prompt(s) in your old session, 1 of them after your handover was written: read ${owner}`), fresh);
    const file = (await kit.files.read(owner)) ?? '';
    assert.match(file, /## 1\n\ngo\n/);
    assert.match(file, /## 2\n\nDecision: approve the release after the photos\n/);
    assert.match(file, /## 3 \(after your handover was written: it does not hold this\)\n\nHold the migration until Monday\n/);
    assert.ok(!file.includes('task-notification'));
  });

  it('carries nothing from the old session on a host whose transcript it cannot read, and its note still arrives', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await handoverWritten(kit);
    await kit.files.append(TRANSCRIPT, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Hold the migration until Monday' } })}\n`);
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const bare: HostSource = HOOKS_ONLY_HOST;
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear'), host: bare }));
    assert.ok(fresh.includes('You were refreshed'), fresh);
    assert.ok(!fresh.includes('The owner typed') && !fresh.includes('could not read'), fresh);
    assert.equal(await kit.files.read(join(TEAM_HOME, 'handover', 'alpha.owner.md')), undefined);
  });

  it('shows the fresh start the inbox lines read after the handover was written, not those read before it (#835)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    const post = async (text: string): Promise<void> => {
      assert.equal((await kit.run(['inbox', 'add', '--to', 'alpha', '--text', text, '--session', 'lead'])).code, EXIT.ok);
      assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'])).code, EXIT.ok);
    };
    await post('T7 is yours');
    kit.clock.advance(60_000);
    await handoverWritten(kit);
    kit.clock.advance(60_000);
    await post('stop at the next step: the team is past its budget');
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(fresh.includes('Your old session read 1 inbox line(s) after your handover was written, so it may not hold them; act on them as on new ones:\n- 2030-01-08 10:02 UTC'), fresh);
    assert.ok(fresh.includes('lead: stop at the next step: the team is past its budget'), fresh);
    assert.ok(!fresh.includes('T7 is yours'), 'read before the handover was written');
  });

  it('removes the owner file of an earlier refresh when the old session had nothing from the owner', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await handoverWritten(kit);
    await kit.files.write(TRANSCRIPT, `${JSON.stringify({ type: 'assistant', isSidechain: false, message: { usage: { input_tokens: 2, cache_read_input_tokens: 299_998, output_tokens: 9 } } })}\n`);
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) }));
    const owner = join(TEAM_HOME, 'handover', 'alpha.owner.md');
    await kit.files.write(owner, 'left from an earlier refresh');
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(!fresh.includes('The owner typed'), fresh);
    assert.equal(await kit.files.read(owner), undefined);
  });

  it('refreshes a session launched on a 1M window at 120k, as every other one (T4083)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false }, launch: { alpha: { model: 'opus[1m]' } } });
    const stop = async (session: string, tokens: number): Promise<CliResult> => {
      await kit.files.write(TRANSCRIPT, transcript(tokens));
      return kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: session }, stdin: stopPayload() });
    };
    assert.match(JSON.stringify(stopJson(await stop('alpha', 130_000))), /"reason":"teamrig: your context is 130k \(refresh at 120k\)/);
    assert.match(JSON.stringify(stopJson(await stop('bravo', 130_000))), /"reason":"teamrig: your context is 130k \(refresh at 120k\)/);
  });

  it("caps a session's own limit at the turn end by the window the mod reported, and tells the tab once per window (#1543)", async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false, sessionContextTokens: { alpha: 900_000 } } });
    const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    const stop = async (tokens: number): Promise<CliResult> => {
      await kit.files.write(TRANSCRIPT, transcript(tokens));
      return kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
    };
    const capped = 'teamrig: refresh.sessionContextTokens.alpha (900k) is past 80% of the 200k context window counted while none is reported, so alpha refreshes at 160k';
    assert.deepEqual(stopJson(await stop(100_000)), { systemMessage: capped }, 'no window reported: 200k counts');
    assert.deepEqual(await store.window('alpha', CLAUDE_SESSION), { windowWarned: 200_000 });
    assert.deepEqual(await stop(110_000), SILENT, 'told once on this window');
    assert.match(JSON.stringify(stopJson(await stop(160_000))), /"reason":"teamrig: your context is 160k \(refresh at 160k\)/);
    await store.setState('alpha', { phase: 'refreshed', task: null, at: '2030-01-08T09:59:00.000Z' });
    await store.setWindow('alpha', { window: 1_000_000, windowHostSession: CLAUDE_SESSION });
    const large = stopJson(await stop(300_000));
    assert.deepEqual(large, {
      systemMessage: 'teamrig: refresh.sessionContextTokens.alpha (900k) is past 80% of its 1000k context window, so alpha refreshes at 800k',
    });
    assert.deepEqual(await stop(799_999), SILENT, 'never at 200k counted: the window kept is 1M');
    assert.match(JSON.stringify(stopJson(await stop(800_000))), /"reason":"teamrig: your context is 800k \(refresh at 800k\)/);
  });

  it('shows no window line it could not record as told, and tells it at the next turn end that records it (#1543)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false, sessionContextTokens: { alpha: 900_000 } } });
    await kit.files.write(TRANSCRIPT, transcript(100_000));
    const files = new FaultyFiles(kit.files).fail('write', STATE('alpha'), systemError('EACCES'));
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(), files }), SILENT, 'a line shown unrecorded would repeat at every turn end');
    assert.deepEqual(stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() })), {
      systemMessage: 'teamrig: refresh.sessionContextTokens.alpha (900k) is past 80% of the 200k context window counted while none is reported, so alpha refreshes at 160k',
    });
  });

  it("asks a session with its own limit under its window's cap at that limit, telling nothing (#1543)", async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false, sessionContextTokens: { alpha: 150_000 } } });
    const stop = async (session: string, tokens: number): Promise<CliResult> => {
      await kit.files.write(TRANSCRIPT, transcript(tokens));
      return kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: session }, stdin: stopPayload() });
    };
    assert.deepEqual(await stop('alpha', 140_000), SILENT);
    assert.match(JSON.stringify(stopJson(await stop('alpha', 150_000))), /"reason":"teamrig: your context is 150k \(refresh at 150k\)/);
    assert.match(JSON.stringify(stopJson(await stop('bravo', 130_000))), /"reason":"teamrig: your context is 130k \(refresh at 120k\)/);
  });

  it('asks for the handover at any turn end over the threshold, mid-task, and again only once the context grew', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    const stop = async (tokens: number): Promise<CliResult> => {
      await kit.files.write(TRANSCRIPT, transcript(tokens));
      return kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
    };
    assert.deepEqual(await stop(100_000), SILENT, 'under the threshold');
    assert.match(
      JSON.stringify(stopJson(await stop(130_000))),
      /"decision":"block","reason":"teamrig: your context is 130k \(refresh at 120k\), so refresh now rather than at a task end\. Write your handover/,
    );
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"asked","task":null,.*"tokens":130000/);
    assert.deepEqual(await stop(153_999), SILENT, 'not at every turn end the session goes on');
    assert.equal(stopJson(await stop(154_000)) !== null, true, 'asked again 24k later');
    assert.equal((await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('compact') })).code, EXIT.ok);
    assert.match(JSON.stringify(stopJson(await stop(125_000))), /"decision":"block"/, 'a compaction brings the ask back to the threshold');

    await kit.files.write(HANDOVER('alpha'), '# In progress\n');
    assert.equal((await kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    assert.deepEqual(stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) })), {
      systemMessage: 'teamrig: app-alpha wrote its handover; type /clear for a fresh start',
    });
    const fresh = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') }));
    assert.ok(fresh.includes(`You were refreshed mid-task; read your handover first: ${HANDOVER('alpha')}. Then carry on with its next steps.`), fresh);
  });

  it("holds the lead's refresh while the owner's meeting is open, up to the room ceiling, and asks at the turn end after meeting end", async () => {
    const meetingKit = async (): Promise<{ readonly kit: CliHarness; readonly stop: (tokens: number) => Promise<CliResult> }> => {
      const kit = new CliHarness({ ...TEAM, roles: { lead: 'alpha' }, refresh: { tabTitle: false } });
      assert.equal((await kit.run(['meeting', 'start', '--session', 'alpha'])).code, EXIT.ok);
      const stop = async (tokens: number): Promise<CliResult> => {
        await kit.files.write(TRANSCRIPT, transcript(tokens));
        return kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
      };
      return { kit, stop };
    };
    const { kit, stop } = await meetingKit();
    const mid = await kit.run(['hook', 'refresh-mid'], { ...AS_ALPHA, stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, tokens: 150_000 }) });
    assert.deepEqual(stopJson(mid), { kind: 'wait', nextAt: 120_000 }, 'no ask at a tool result; the mod looks again later');
    assert.deepEqual(await stop(150_000), SILENT, 'no ask at the turn end');
    assert.equal(await kit.files.read(STATE('alpha')), undefined);
    assert.equal((await kit.run(['meeting', 'end', '--session', 'alpha'])).code, EXIT.ok);
    assert.match(JSON.stringify(stopJson(await stop(150_000))), /"decision":"block","reason":"teamrig: your context is 150k \(refresh at 120k\)/, 'asked at once after it');

    const ceiling = await meetingKit();
    assert.match(JSON.stringify(stopJson(await ceiling.stop(185_000))), /"decision":"block","reason":"teamrig: your context is 185k/, 'at the ceiling it goes on');
  });

  it('holds the notice of a handover written in the meeting, and so its restart, until the meeting ends', async () => {
    const kit = new CliHarness({ ...AUTO_RESTART_TEAM, roles: { lead: 'alpha' } });
    const store = await handoverWritten(kit);
    await openTask(kit, 'alpha');
    const processes = new FakeProcesses();
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    const stop = (): Promise<CliResult> => kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes });
    assert.equal((await kit.run(['meeting', 'start', '--session', 'alpha'])).code, EXIT.ok);
    await kit.files.write(TRANSCRIPT, transcript(150_000));
    assert.deepEqual(await stop(), SILENT);
    assert.deepEqual([await store.restart('alpha'), processes.hidden.length], [undefined, 0], 'nothing armed');

    assert.equal((await kit.run(['meeting', 'end', '--session', 'alpha'])).code, EXIT.ok);
    assert.match(JSON.stringify(stopJson(await stop())), /starts it fresh once it has been idle 15 s/);
    assert.equal((await store.restart('alpha'))?.phase, 'pending');
  });

  it('holds the refresh of the session met and those joining a started booked meeting, up to the ceiling, and asks after meeting end (T2111)', async () => {
    const bookedKit = async (): Promise<{ readonly kit: CliHarness; readonly stop: (session: string, tokens: number) => Promise<CliResult> }> => {
      const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
      await bookedMeetingStarted(kit);
      const stop = async (session: string, tokens: number): Promise<CliResult> => {
        await kit.files.write(TRANSCRIPT, transcript(tokens));
        return kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: session }, stdin: stopPayload() });
      };
      return { kit, stop };
    };
    const { kit, stop } = await bookedKit();
    const mid = await kit.run(['hook', 'refresh-mid'], { ...AS_ALPHA, stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, tokens: 150_000 }) });
    assert.deepEqual(stopJson(mid), { kind: 'wait', nextAt: 120_000 }, 'no ask at a tool result; the mod looks again later');
    assert.deepEqual(await stop('alpha', 150_000), SILENT, 'the session met');
    assert.deepEqual(await stop('bravo', 150_000), SILENT, 'a session joining');
    assert.deepEqual([await kit.files.read(STATE('alpha')), await kit.files.read(STATE('bravo'))], [undefined, undefined]);
    assert.match(JSON.stringify(stopJson(await stop('lead', 150_000))), /"decision":"block","reason":"teamrig: your context is 150k/, 'a session not in it is asked');
    assert.equal((await kit.run(['meeting', 'end', 'M1', '--session', 'lead'])).code, EXIT.ok);
    assert.match(JSON.stringify(stopJson(await stop('alpha', 150_000))), /"decision":"block","reason":"teamrig: your context is 150k \(refresh at 120k\)/, 'asked at once after it');

    const ceiling = await bookedKit();
    assert.match(JSON.stringify(stopJson(await ceiling.stop('alpha', 185_000))), /"decision":"block","reason":"teamrig: your context is 185k/, 'at the ceiling it goes on');
  });

  it('holds the notice of a handover written in a booked meeting, and so its restart, until the meeting ends (T2111)', async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const store = await handoverWritten(kit);
    await openTask(kit, 'alpha');
    const processes = new FakeProcesses();
    const env = { TEAMRIG_SESSION: 'alpha', CLAUDE_PROJECT_DIR: APP, TEAMRIG_LAUNCHED: 'alpha' };
    const stop = (): Promise<CliResult> => kit.run(['hook', 'stop'], { env, stdin: stopPayload(true), sessionProcesses: UNDER_CLAUDE(), processes });
    await bookedMeetingStarted(kit);
    await kit.files.write(TRANSCRIPT, transcript(150_000));
    assert.deepEqual(await stop(), SILENT);
    assert.deepEqual([await store.restart('alpha'), processes.hidden.length], [undefined, 0], 'nothing armed');

    assert.equal((await kit.run(['meeting', 'end', 'M1', '--session', 'lead'])).code, EXIT.ok);
    assert.match(JSON.stringify(stopJson(await stop())), /starts it fresh once it has been idle 15 s/);
    assert.equal((await store.restart('alpha'))?.phase, 'pending');
  });

  it('records a boundary under the threshold and says nothing, and refuses --ready when nothing was asked', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript(100_000));
    await finishTask(kit, 'alpha');
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }), SILENT);
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"idle","task":"T1",.*"tokens":100000,"finished":1/);
    const ready = await kit.run(['refresh', '--ready', '--session', 'alpha']);
    assert.equal(ready.code, EXIT.refused);
    assert.match(ready.stdout[0] ?? '', /^REFUSED no refresh was asked of you/);
  });

  it('asks after the third task at a context worth refreshing, and counts again after a compaction', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript(90_000));
    const finishAndStop = async (): Promise<CliResult> => {
      await finishTask(kit, 'alpha');
      return kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() });
    };
    assert.deepEqual(await finishAndStop(), SILENT);
    assert.deepEqual(await finishAndStop(), SILENT);
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"idle","task":"T2",.*"finished":2/);
    assert.equal((await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('compact') })).code, EXIT.ok);
    assert.match((await kit.files.read(STATE('alpha'))) ?? '', /"phase":"idle","task":"T2",.*"finished":0/);
    assert.deepEqual(await finishAndStop(), SILENT);
    assert.deepEqual(await finishAndStop(), SILENT);
    const asked = stopJson(await finishAndStop());
    assert.match(JSON.stringify(asked), /"decision":"block","reason":"teamrig: your context is 90k after 3 tasks \(refresh every 3 tasks\) and you just finished T5\./);
  });

  it('refuses a handover that was already there when the Stop hook asked', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false } });
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await kit.files.write(HANDOVER('alpha'), '# the last refresh\n');
    await finishTask(kit, 'alpha');
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
    const stale = await kit.run(['refresh', '--ready', '--session', 'alpha']);
    assert.equal(stale.code, EXIT.refused);
    assert.match(stale.stdout[0] ?? '', /is the handover from before/);
    await kit.files.write(HANDOVER('alpha'), '# this refresh\n');
    assert.equal((await kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    assert.deepEqual(stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(true) })), {
      systemMessage: 'teamrig: app-alpha finished T1 and wrote its handover; type /clear for a fresh start',
    });
  });

  it('refuses a handover over refresh.handoverMaxBytes until it is rewritten short', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false, handoverMaxBytes: 100 } });
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(kit, 'alpha');
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
    await kit.files.write(HANDOVER('alpha'), `# every section so far\n${'- a step\n'.repeat(20)}`);
    const long = await kit.run(['refresh', '--ready', '--session', 'alpha']);
    assert.deepEqual([long.code, long.stdout], [
      EXIT.refused,
      [
        `REFUSED ${HANDOVER('alpha')} is 203 bytes, over refresh.handoverMaxBytes (100): your fresh start reads all of it. ` +
          'Rewrite it whole, short, with only what your next session needs',
      ],
    ]);
    await kit.files.write(HANDOVER('alpha'), '# this refresh\n');
    assert.equal((await kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
  });

  it('takes a handover past refresh.handoverWarnBytes with a note, and one under it with none (T2537)', async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { tabTitle: false, handoverMaxBytes: 300, handoverWarnBytes: 100 } });
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(kit, 'alpha');
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
    await kit.files.write(HANDOVER('alpha'), `# every section so far\n${'- a step\n'.repeat(20)}`);
    const long = await kit.run(['refresh', '--ready', '--session', 'alpha']);
    assert.deepEqual([long.code, long.stdout], [
      EXIT.ok,
      [
        `Ready. Ask the user to type /clear; your next start reads ${HANDOVER('alpha')}.`,
        `NOTE ${HANDOVER('alpha')} is 203 bytes, past refresh.handoverWarnBytes (100): a handover holds state only; ` +
          'move each how-to to a skill and a code map to a reference file it names.',
      ],
    ]);

    const short = new CliHarness({ ...TEAM, refresh: { tabTitle: false, handoverWarnBytes: 100 } });
    await short.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(short, 'alpha');
    stopJson(await short.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
    await short.files.write(HANDOVER('alpha'), '# this refresh\n');
    assert.deepEqual((await short.run(['refresh', '--ready', '--session', 'alpha'])).stdout, [`Ready. Ask the user to type /clear; your next start reads ${HANDOVER('alpha')}.`]);
  });

  it("lets only the lead ask for a refresh, which applies at the session's next turn end whatever its size", async () => {
    const kit = new CliHarness({ ...TEAM, refresh: { handoverDir: 'notes' } });
    const refused = await kit.run(['refresh', 'bravo', '--session', 'alpha']);
    assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, ['REFUSED only the lead (app-lead) asks for a refresh']]);
    assert.equal((await kit.run(['refresh', 'zulu', '--session', 'lead'])).code, EXIT.refused);

    const requested = await kit.run(['refresh', 'app-bravo', '--session', 'lead']);
    const handover = join(TEAM_HOME, 'notes', 'bravo', 'bravo.md');
    assert.deepEqual(requested.stdout, [
      `REQUESTED a refresh of app-bravo: at its next turn end it writes its handover to ${handover}; then type /clear in its tab`,
    ]);
    await finishTask(kit, 'bravo');
    const asked = stopJson(await kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: 'bravo' }, stdin: stopPayload(false, { transcript_path: join(USER_HOME, 'gone.jsonl') }) }));
    assert.ok(typeof asked === 'object' && asked !== null && 'reason' in asked);
    assert.match(String(asked.reason), new RegExp(`^teamrig: app-lead asked for a refresh and you just finished T1\\. Write your handover to ${handover.replaceAll('\\', '\\\\')}, replacing the whole file \\(your fresh start reads all of it\\), with only the state the register lacks \\(a how-to goes in a skill, a code map in a reference file it names\\), `));

    assert.equal((await kit.run(['refresh', 'app-alpha', '--session', 'lead'])).code, EXIT.ok);
    const midTask = stopJson(await kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: 'alpha' }, stdin: stopPayload(false, { transcript_path: join(USER_HOME, 'gone.jsonl') }) }));
    assert.match(JSON.stringify(midTask), /"reason":"teamrig: app-lead asked for a refresh, so refresh now rather than at a task end\. /, 'with no task finished');
  });

  it('refuses a refresh line it cannot read, and everything with refresh off', async () => {
    const kit = new CliHarness();
    assert.equal((await kit.run(['refresh', '--session', 'lead'])).code, EXIT.usage);
    assert.equal((await kit.run(['refresh', '--ready', 'alpha', '--session', 'alpha'])).code, EXIT.usage);

    const off = new CliHarness({ ...TEAM, refresh: { enabled: false } });
    await off.files.write(TRANSCRIPT, transcript(900_000));
    assert.equal((await finishTask(off, 'alpha')).code, EXIT.ok);
    assert.equal(await off.files.read(STATE('alpha')), undefined, 'no boundary');
    assert.deepEqual(await off.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }), SILENT);
    for (const argv of [['refresh', '--ready'], ['refresh', 'bravo']]) {
      const result = await off.run([...argv, '--session', argv[1] === 'bravo' ? 'lead' : 'alpha']);
      assert.deepEqual([result.code, result.stdout], [EXIT.refused, ['REFUSED context refresh is off for this team (refresh.enabled in the team config)']]);
    }
  });

  it('keeps the task done with a warning when its boundary cannot be recorded', async () => {
    const kit = new CliHarness();
    await kit.run(['add', '--title', 'Ship it', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    const files = new FaultyFiles(kit.files).fail('write', STATE('alpha'), systemError('EACCES'));
    const done = await kit.run(['set', 'T1', '--status', 'done', '--note', 'shipped', '--evidence', 'abc1234', '--skill', 'none', '--followups', 'none', '--session', 'alpha'], { files });
    assert.equal(done.code, EXIT.ok);
    assert.match(done.stdout[0] ?? '', /^SET T1 done,/);
    assert.deepEqual(done.stderr, ['WARN T1 is done, but its refresh check was not recorded: EACCES: simulated']);
  });

  it('keeps the Stop hook silent outside a team, without a config or a session, and on any error', async () => {
    assert.deepEqual(await new CliHarness(TEAM, null).run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }), SILENT);
    assert.deepEqual(await new CliHarness(TEAM, '{"team": 7}').run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }), SILENT);
    assert.deepEqual(await new CliHarness(null).run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }), SILENT);

    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await finishTask(kit, 'alpha');
    assert.deepEqual(await kit.run(['hook', 'stop'], { stdin: stopPayload() }), SILENT, 'no session named and no inbox read');
    assert.deepEqual(await kit.run(['hook', 'stop'], { env: { TEAMRIG_SESSION: 'zulu' }, stdin: stopPayload() }), SILENT);
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: 'not json' }), SILENT);
    const files = new FaultyFiles(kit.files).fail('write', STATE('alpha'), systemError('EACCES'));
    assert.deepEqual(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload(), files }), SILENT, 'no block that is not recorded');
    stopJson(await kit.run(['hook', 'stop'], { ...AS_ALPHA, stdin: stopPayload() }));
  });

  it('finds the session from the inbox it last read when no session is named', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript(300_000));
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
    await finishTask(kit, 'alpha');
    stopJson(await kit.run(['hook', 'stop'], { stdin: stopPayload() }));
  });

  it('tells a starting session when its refresh state cannot be read, and still loads its rules', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('read', STATE('alpha'), systemError('EACCES'));
    const text = contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear'), files }));
    assert.match(text, /^# Team rules \(teamrig core\)/);
    assert.ok(text.includes('teamrig could not check for a refresh handover (EACCES: simulated); if you wrote one before a /clear, read it first.'));
  });
});

describe('runCli: live tasks in the start note', () => {
  const LIVE =
    'LIVE TASKS of alpha, read from the register at this start (2 active; where your handover or a compaction summary says otherwise, the register wins):\n' +
    '  T2 in-progress, Improvements, score 18.33, p2, due 01-10 (from T4) | Write the docs\n' +
    '  T3 waiting, Improvements, score 3.33, p2 | Ship the docs (waiting: on T2)\n' +
    'WAITING ON YOU 1 task(s) of other sessions:\n' +
    '  T4 open, Improvements, score 16.67, p2, owner bravo, due 01-10, after T2 | Not mine · needs your T2';
  const START =
    "START alpha, Tue 01-08 10:00 UTC: this note is your work block's start, so run no `teamrig start` now; it would add only the check flags and the rest of the list (run it at your next work block).";

  /** The `count` lines right before the live-task block in `text` (T1529: `start`'s first lines). */
  function linesBeforeLive(text: string, count: number): string[] {
    const at = text.indexOf(`\n${LIVE}`);
    assert.ok(at >= 0, text);
    return text.slice(0, at).split('\n').slice(-count);
  }

  /** Alpha holds T1 done, T2 in progress and T3 waiting on it; bravo holds T4, due 01-10 and planned after T2. */
  async function addTasks(kit: CliHarness): Promise<void> {
    const steps = [
      ['add', '--title', 'Write the docs', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'],
      ['add', '--title', 'Ship the docs', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'],
      ['add', '--title', 'Not mine', '--description', 'what and why', '--priority', 'p2', '--due', '2030-01-10', '--after', 'T2', '--session', 'bravo'],
      ['set', 'T2', '--status', 'in-progress', '--session', 'alpha'],
      ['set', 'T3', '--status', 'in-progress', '--session', 'alpha'],
      ['set', 'T3', '--status', 'waiting', '--waits', 'task:T2', '--note', 'needs the docs', '--session', 'alpha'],
    ];
    for (const step of steps) {
      const result = await kit.run(step);
      assert.equal(result.code, EXIT.ok, [...step, ...result.stdout].join(' '));
    }
  }

  const start = async (kit: CliHarness, source: string, files?: FaultyFiles): Promise<string> =>
    contextOf(await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload(source), ...(files === undefined ? {} : { files }) }));

  it("lists them after a compaction and at the refresh fresh start, after the handover pointer and start's first lines", async () => {
    const kit = new CliHarness();
    await handoverWritten(kit);
    await addTasks(kit);
    const compacted = await start(kit, 'compact');
    assert.ok(compacted.endsWith(`\n${LIVE}`), 'after a compaction, the handover still waiting');
    const [startLine, week] = linesBeforeLive(compacted, 2);
    assert.equal(startLine, START);
    assert.match(week ?? '', /^Week: /);
    assert.ok(!(await start(kit, 'resume')).includes('LIVE TASKS'), 'a resume keeps its context');

    const fresh = await start(kit, 'clear');
    const note =
      `You were refreshed after T1; read your handover first: ${HANDOVER('alpha')}. Then carry on with its next steps. ` +
      'Read a file with the Read tool before you Edit or Write it: a read by cat or sed, or one before the refresh, does not count.';
    assert.ok(fresh.includes(`${note}\n${START}\n${week ?? ''}\n${LIVE}`), fresh);
    assert.ok(!(await start(kit, 'startup')).includes('START alpha'), 'once: a later start is no refresh');
    assert.ok((await start(kit, 'compact')).endsWith(`\n${START}\n${week ?? ''}\n${LIVE}`), 'every compaction');
  });

  it("gives the lead the account's resets in stock after the week line, and no other session (T2450)", async () => {
    const resets = [{ kind: 'full', count: 1, expiresUtc: '2030-01-20 22:00', usedUtc: [] }];
    const kit = new CliHarness({ ...TEAM, budget: { resets } });
    await finishTask(kit, 'alpha');
    await addTasks(kit);
    const [week] = linesBeforeLive(await start(kit, 'compact'), 1);
    assert.match(week ?? '', /^Week: /, "alpha's note: the week line stays the last before the block");
    const lead = contextOf(await kit.run(['hook', 'session-start'], { env: { TEAMRIG_SESSION: 'lead' }, stdin: startPayload('compact') }));
    assert.match(lead, /\nWeek: [^\n]*\nResets in stock: full 1 left, the next expiring 2030-01-20 22:00 UTC \(in 12 days\)\.\n/);
  });

  it("names today's meetings the session is met in, as start does, before the week line (T1529)", async () => {
    const kit = new CliHarness();
    await finishTask(kit, 'alpha');
    await addTasks(kit);
    const booked = await kit.run(['meeting', 'schedule', '--meets', 'alpha', '--at', '2030-01-08 14:00', '--about', 'the release plan', '--session', 'lead']);
    assert.equal(booked.code, EXIT.ok, booked.stdout.join('\n'));
    const [startLine, meetings, week] = linesBeforeLive(await start(kit, 'compact'), 3);
    assert.equal(startLine, START);
    assert.equal(meetings, 'MEETINGS today: M1 14:00 UTC alpha');
    assert.match(week ?? '', /^Week: /);
  });

  it('shows none at a start that is no refresh, and says none are active when the session holds none', async () => {
    const kit = new CliHarness();
    await finishTask(kit, 'alpha');
    await addTasks(kit);
    for (const source of ['startup', 'clear', 'resume']) {
      assert.ok(!(await start(kit, source)).includes('LIVE TASKS'), source);
    }
    const lead = contextOf(await kit.run(['hook', 'session-start'], { env: { TEAMRIG_SESSION: 'lead' }, stdin: startPayload('compact') }));
    assert.ok(lead.endsWith('LIVE TASKS of lead, read from the register at this start: none active; where your handover or a compaction summary says otherwise, the register wins.'), lead);
  });

  it("drops task rows, never start's first lines, when they and a team rules file would overflow the context cap (T1376, T1939)", async () => {
    const kit = new CliHarness(LONG_RULES_TEAM);
    for (const title of ['Write the docs of the long start note', 'Ship the docs of the long start note', 'Plan the week around the release', 'Review the plan of the long start note', 'Merge the fix of the long start note', 'Prove the fix of the long start note']) {
      const added = await kit.run(['add', '--title', title, '--description', 'what and why', '--priority', 'p2', '--session', 'lead']);
      assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    }
    const asLead = { env: { TEAMRIG_SESSION: 'lead' }, stdin: startPayload('compact') };
    const roomy = contextOf(await kit.run(['hook', 'session-start'], asLead));
    assert.ok(roomy.includes('\nLIVE TASKS of lead, read from the register at this start (6 active;'), roomy);
    const rules = rulesToOverflow(roomy);

    await kit.files.write(join(TEAM_HOME, 'rules.md'), rules);
    const cut = contextOf(await kit.run(['hook', 'session-start'], asLead));
    assert.ok(cut.length <= CONTEXT_MAX_CHARS, String(cut.length));
    assert.ok(cut.endsWith(`# Your team's rules\n${rules}`));
    const live = cut.slice(0, -rules.length).slice(-1_500);
    assert.ok(cut.includes('\nSTART lead,'), `the note stays the work block's start: ${live}`);
    assert.ok(cut.includes('\nLIVE TASKS of lead, read from the register at this start (6 active;'), live);
    assert.ok(!cut.includes('| Prove the fix of the long start note'), `the sixth row gave way: ${live}`);
    assert.ok(cut.includes('| Merge the fix of the long start note\n  +1 more: `teamrig list --session lead`\n'), live);
  });

  it('names the command that lists the tasks when the register cannot be read', async () => {
    const kit = new CliHarness();
    await finishTask(kit, 'alpha');
    await addTasks(kit);
    const files = new FaultyFiles(kit.files).fail('read', EVENTS_PATH, systemError('EACCES'));
    const text = await start(kit, 'compact', files);
    assert.match(text, /^# Team rules \(teamrig core\)/);
    assert.ok(text.endsWith('LIVE TASKS: teamrig could not read the register (EACCES: simulated); run `teamrig list --session alpha` for your tasks.'), text);
    assert.ok(!text.includes('\nSTART alpha,'), 'a note with no task list is no work block start');
  });

  it('leaves out the meetings and week lines it cannot read, and still starts the work block (T1529)', async () => {
    const kit = new CliHarness();
    await finishTask(kit, 'alpha');
    await addTasks(kit);
    const files = new FaultyFiles(kit.files)
      .fail('read', join(TEAM_HOME, 'state', 'meetings.jsonl'), systemError('EACCES'))
      .fail('read', join(TEAM_HOME, 'state', 'usage', 'alpha.json'), systemError('EACCES'));
    const text = await start(kit, 'compact', files);
    assert.ok(text.endsWith(`\n${START}\n${LIVE}`), text.slice(-900));
    assert.ok(!text.includes('\nWeek: '), 'no week line from a usage store it cannot read');
  });
});
