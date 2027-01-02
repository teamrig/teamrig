import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { emptyPatterns } from '../budget/patterns.ts';
import { formatPeriod } from '../budget/period.ts';
import { EMPTY_USAGE, UsageStore } from '../budget/store.ts';
import type { JsonRecord } from '../core/guards.ts';
import { dayProbePath, formatDayProbe } from '../restore/day-probe.ts';
import { restoreLogPath, restoreSessionsDir } from '../restore/registry.ts';
import { SERVED_HOOKS } from '../serve/hook-client.ts';
import { SessionLog } from '../sessions/log.ts';
import { APP, bash, CLAUDE_SESSION, CliHarness, KIT, TEAM, TEAM_HOME, USER_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { ok } from '../testing/hired-team.ts';
import { hostReadingRestriction } from '../testing/host.ts';
import { normalisePath } from '../testing/memory-files.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { RecordingFiles } from '../testing/recording-files.ts';
import { promptLine, replyLine, transcript } from '../testing/transcript-lines.ts';
import { MID_TURN_METER_BYTES } from './commands/hook-budget.ts';
import { EXIT } from './runtime.ts';

/** A team set up for one hook call, and the call. */
interface ServedCall {
  readonly kit: CliHarness;
  readonly options: RunOptions;
}

interface ServedCase {
  readonly what: string;
  /** The hook line's words when they are not the hook's name alone, such as a set with its members. */
  readonly line?: readonly string[];
  readonly given: () => Promise<ServedCall>;
  /** What the hook prints, which proves the call reached it; `null` when it prints nothing. */
  readonly prints: RegExp | null;
  /** Every path the run may write, lock and remove, and no other. */
  readonly writes: readonly string[];
}

const ALPHA = { TEAMRIG_SESSION: 'alpha' };
const ALPHA_TAB = '0123abcd-0000-4000-8000-0000000000a1';
const TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'work-app', `${CLAUDE_SESSION}.jsonl`);
const AT = '2030-01-08T10:00:00.000Z';
/** A token shape the guards know, built here so no token sits in the source. */
const TOKEN = ['gh', 'p_', 'a1'.repeat(18)].join('');
const DENY = /"permissionDecision":"deny"/;
const ALLOW = /"permissionDecision":"allow"/;
const ASKS_OFF: JsonRecord = { ...TEAM, prompts: { hookAsks: 'refuse' } };
const REVIEWED: JsonRecord = { ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' } };
const WEEK_END = Date.parse('2030-01-14T01:00:00Z');
const SHELL_SET = ['push-guard', 'package-guard', 'secret-guard', 'db-write-guard', 'exec-guard', 'pass-record-guard', 'install-guard', 'service-role-guard'];

const state = (...parts: readonly string[]): string => join(TEAM_HOME, 'state', ...parts);
const TAB_FILE = state('tabs', 'alpha.json');
const SECRET_WRITES = [state('events.jsonl'), state('events.lock'), state('inbox', 'bravo.md'), state('secret-incidents.jsonl'), state('secret-incidents.lock')];

function payload(event: string, fields: JsonRecord = {}): string {
  return JSON.stringify({ hook_event_name: event, session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT, ...fields });
}

function write(path: string): string {
  return payload('PreToolUse', { tool_name: 'Write', tool_input: { file_path: path, content: '{}' } });
}

function send(to: string, message: string, response?: JsonRecord): string {
  const event = response === undefined ? 'PreToolUse' : 'PostToolUse';
  return payload(event, { tool_name: 'SendMessage', tool_input: { to, message }, ...(response === undefined ? {} : { tool_response: response }) });
}

/** `stdin` handed to a hook in alpha's tab of a team with `config`. */
function asAlpha(stdin: string, config: JsonRecord = TEAM): () => Promise<ServedCall> {
  return () => Promise.resolve({ kit: new CliHarness(config), options: { stdin, env: ALPHA, platform: process.platform } });
}

/** A harness whose `session` read its inbox in the host session `tab`, which binds the two. */
async function bound(session: string, config: JsonRecord = TEAM, tab: string = CLAUDE_SESSION): Promise<CliHarness> {
  const kit = new CliHarness(config);
  ok(await kit.run(['inbox', 'read', '--session', session], { env: { CLAUDE_CODE_SESSION_ID: tab } }));
  return kit;
}

async function refusedPush(): Promise<ServedCall> {
  const kit = new CliHarness({ ...REVIEWED, prompts: { hookAsks: 'refuse' } });
  ok(await kit.run(['add', '--title', 'Ship it', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']));
  ok(await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']));
  return { kit, options: { stdin: bash('git push --force origin main'), env: ALPHA } };
}

async function roleClose(): Promise<ServedCall> {
  const kit = await bound('alpha', { ...TEAM, github: { repos: ['acme/web'] }, serviceRoles: { github: { holders: ['alpha'], commands: ['issue close'] } } });
  const command = 'teamrig issue close acme/web#7 --comment "Fixed in #8" --session alpha';
  return { kit, options: { stdin: payload('PreToolUse', { tool_name: 'Bash', tool_input: { command } }), env: ALPHA } };
}

async function sandboxedAdd(): Promise<ServedCall> {
  const kit = new CliHarness(TEAM);
  await kit.files.write(TRANSCRIPT, '{}\n');
  const host = hostReadingRestriction(() => ({ approval: 'never', sandbox: 'workspace-write', network: false, profile: undefined }), {
    sandboxes: ['read-only', 'workspace-write', 'none'],
    approvals: ['untrusted', 'on-request', 'on-failure', 'never'],
    approvalOrder: [['untrusted'], ['on-request', 'on-failure'], ['never']],
    network: true,
  });
  const command = 'teamrig add --title "Once" --description "Why" --priority p1 --session lead';
  const stdin = payload('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: 'toolu_01' });
  return { kit, options: { stdin, host, env: { TEAMRIG_SESSION: 'lead', CLAUDECODE: '1' } } };
}

async function idleReceiver(): Promise<ServedCall> {
  const kit = await bound('alpha', TEAM, ALPHA_TAB);
  const transcripts = new MemoryTranscripts();
  transcripts.set(join(USER_HOME, '.claude', 'projects', 'work-app', `${ALPHA_TAB}.jsonl`), '{}\n', kit.clock.now() - 125 * 60_000);
  return { kit, options: { stdin: send('app-alpha', 'the ask'), transcripts } };
}

async function closedReceiver(): Promise<ServedCall> {
  const kit = await bound('lead', { ...TEAM, open: { idle: { mode: 'on' } } });
  await new SessionLog(kit.files, state('session-log.jsonl')).append({ kind: 'close', session: 'alpha', by: 'idle-pass', at: '2030-01-08T08:00:00.000Z', hostSession: ALPHA_TAB, idleMinutes: 75, freedMb: 1300 });
  return { kit, options: { stdin: send('app-alpha', 'Review the fix on T1.') } };
}

async function criticalInMeeting(): Promise<ServedCall> {
  const kit = await bound('lead', TEAM, ALPHA_TAB);
  ok(await kit.run(['meeting', 'start', '--session', 'lead']));
  return { kit, options: { stdin: send('lead', 'CRITICAL: the site is down'), env: ALPHA } };
}

/**
 * Alpha's tab with 10M W of its own, on a budget of 1,000M W a week. The week's use stands within a percent, has just
 * passed one, or has ended a rush.
 */
async function helperLaunch(week: 'within a percent' | 'past a percent' | 'past a rush'): Promise<ServedCall> {
  const kit = await bound('alpha', { ...TEAM, budget: { enabled: true, weeklyLimitW: 1_000_000_000 }, burst: { policy: 'lead' } });
  const transcripts = new MemoryTranscripts();
  transcripts.set(TRANSCRIPT, transcript([replyLine({ id: 'a1', requestId: 'q1', at: '2030-01-08T09:00:00.000Z', usage: { input: 10_000_000 } })]), kit.clock.now());
  const used = async (percentage: number): Promise<void> => {
    const sevenDay = { used_percentage: percentage, resets_at: WEEK_END / 1000 };
    ok(await kit.run(['statusline'], { stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, workspace: { current_dir: APP }, rate_limits: { seven_day: sevenDay } }) }));
  };
  if (week === 'past a percent') {
    // The percent passed is logged only while the stored use reaches back to the week's first day.
    const store = new UsageStore(kit.files, state('usage'));
    const byDay = { '2030-01-07': { w: 40_000_000, calls: 1, patterns: emptyPatterns() } };
    assert.ok(await store.save('alpha', { ...EMPTY_USAGE, byDay }, (await store.load('alpha')).rev), "alpha's use saved");
    const start = Date.parse('2030-01-07T01:00:00Z');
    await kit.files.write(state('usage', 'period.json'), formatPeriod({ start, end: WEEK_END, kind: 'week', startPct: 0, lastPct: 4, lastAt: kit.clock.now() }));
    kit.clock.advance(60_000);
  }
  await used(5);
  if (week === 'past a rush') {
    ok(await kit.run(['goal', 'add', 'PROD', '--title', 'Production', '--target', '2030-02-01', '--session', 'lead']));
    ok(await kit.run(['burst', 'start', 'rush', '--goal', 'PROD', '--by', '2030-01-11 16:00', '--stop-pct', '40', '--reason', 'release', '--yes', '--session', 'lead']));
    await used(45);
  }
  return { kit, options: { stdin: payload('PreToolUse', { tool_name: 'Agent', tool_input: { description: 'search', prompt: 'find it' } }), transcripts } };
}

/** Alpha's tab in a long turn: its transcript grew past the size at which a tool's end meters it. */
async function longTurn(): Promise<ServedCall> {
  const kit = await bound('alpha', { ...TEAM, budget: { enabled: true, weeklyLimitW: 1_000_000_000 } });
  const reply = replyLine({ id: 'm1', requestId: 'r1', at: AT, usage: { input: 2_000_000 }, tools: [{ id: 'last', name: 'Read' }] });
  const text = `${transcript([promptLine(AT), reply])}${JSON.stringify({ type: 'summary', pad: 'x'.repeat(MID_TURN_METER_BYTES) })}\n`;
  const transcripts = new MemoryTranscripts();
  transcripts.set(TRANSCRIPT, text, kit.clock.now());
  await kit.files.write(TRANSCRIPT, text);
  return { kit, options: { stdin: payload('PostToolUse', { tool_name: 'Read', tool_use_id: 'last', tool_input: { file_path: 'a.ts' } }), transcripts } };
}

/** A tool's end in alpha's tab with an urgent line waiting for it; `probe`: a day-start probe of this tab waits too. */
async function toolEnd(probe: boolean): Promise<ServedCall> {
  const kit = await bound('alpha');
  await kit.files.write(TRANSCRIPT, transcript([promptLine(AT, 'fix the build')]));
  ok(await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'the api is ready', '--wake', 'now', '--session', 'bravo']));
  if (probe) {
    await kit.files.write(dayProbePath(KIT), formatDayProbe({ moment: kit.clock.now() - 2_000, tab: CLAUDE_SESSION, at: kit.clock.now(), releasedAt: undefined }));
    kit.clock.advance(12_000);
  }
  return { kit, options: { stdin: payload('PostToolUse', { tool_name: 'Bash' }), env: { CLAUDE_PROJECT_DIR: APP } } };
}

async function sessionEnd(): Promise<ServedCall> {
  const kit = new CliHarness(TEAM);
  ok(await kit.run(['hook', 'tab-status'], { stdin: payload('UserPromptSubmit', { prompt: 'go' }), env: ALPHA }));
  return { kit, options: { stdin: payload('SessionEnd'), env: ALPHA } };
}

const leaked = asAlpha(payload('PostToolUse', { tool_use_id: 'toolu_01', tool_name: 'Bash', tool_input: { command: 'run it' }, tool_response: { stdout: `token ${TOKEN}`, stderr: '', interrupted: false, isImage: false } }), REVIEWED);
const noCli = asAlpha(payload('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'teamrig list' }, error: 'Exit code 127\nbash: teamrig: command not found' }));
const unreached = asAlpha(send('app-alpha', 'the ask', { success: false, message: 'No agent named that is reachable.' }));
const USAGE_FILE = state('usage', 'alpha.json');
/** What a reading of the budget rewrites: the tab's usage and the week's summaries, each a whole file. */
const BUDGET_WRITES = [USAGE_FILE, ...['period.json', 'sessions.week.json', 'tasks.week.json', 'team.week.json'].map((name) => state('usage', name))];
/** The host's CPU counters a launch the budget lets go is judged by: a whole file, and a sample lost from it misleads one reading at most. */
const CPU_SAMPLES = join(KIT, 'host.lock.cpu-samples');
const RESTORE_ENTRY = join(restoreSessionsDir(KIT), `${CLAUDE_SESSION}.json`);

const ANSWERS_LOG = 'each line is appended under the log\'s lock, where its archive runs too; no cap counts an allow written twice, as a served run logs no role\'s allow';
const WEEK_SUMMARY = 'made whole from the usage files and only shown or used as a first check; the next reading of the budget writes it again';
const SECRET_RECORD = 'only appended to, under the incidents\' lock: the later run reads the log there and names the task it finds, so a leak gets one task, and a second incident line names the same call';

/**
 * Why a run may still write a path after its client left and ran the hook itself (T8481, C4), for each path of
 * {@link SERVED_CASES} it does write then. Any other path is asked for by `CliRuntime.mayWriteState` and left alone.
 */
const WRITTEN_LATE: ReadonlyMap<string, string> = new Map([
  [state('prompt-answers.jsonl'), ANSWERS_LOG],
  [state('prompt-answers.lock'), ANSWERS_LOG],
  [USAGE_FILE, 'replaced only at the revision the run read, and its totals and read positions change together, so the next run counts again what an older file lacks'],
  [state('usage', 'period.json'), 'moved on from what each reading sees: a reset an older file lacks is seen again at the next one, and a percent logged twice is read once'],
  [state('usage', 'sessions.week.json'), WEEK_SUMMARY],
  [state('usage', 'tasks.week.json'), WEEK_SUMMARY],
  [state('usage', 'team.week.json'), WEEK_SUMMARY],
  [state('usage', 'work.cache.json'), 'holds the stamps of the files it was read from, taken before the read, so an older one is not used'],
  [state('usage', 'meter-log.jsonl'), 'only appended to, and its reader skips a percent it has in that week'],
  [state('usage', 'bursts.jsonl'), 'only appended to, and a second end of the same burst changes nothing'],
  [CPU_SAMPLES, 'a sample lost from it misleads one reading at most'],
  ...SECRET_WRITES.map((path): [string, string] => [path, SECRET_RECORD]),
]);

/** Each hook of {@link SERVED_HOOKS} with calls that reach its writes, and the whole list of the paths it may write. */
const SERVED_CASES: Readonly<Record<string, readonly ServedCase[]>> = {
  guards: [{ what: 'a push to main', line: ['guards', ...SHELL_SET, 'route-allow', 'sandbox-writer'], given: asAlpha(bash('git push origin main')), prints: DENY, writes: [] }],
  'push-guard': [{ what: 'a refusal a reviewer triages', given: refusedPush, prints: DENY, writes: [] }],
  'package-guard': [{ what: 'a tool not installed', given: asAlpha(bash('npx eslint .')), prints: DENY, writes: [] }],
  'secret-guard': [{ what: 'a token in a line', given: asAlpha(bash(`echo ${TOKEN}`)), prints: DENY, writes: [] }],
  'db-write-guard': [{ what: 'a delete by hand', given: asAlpha(bash('psql -c "DELETE FROM orders"')), prints: DENY, writes: [] }],
  'exec-guard': [{ what: 'a line that hides its host', given: asAlpha(bash('env -u CLAUDECODE teamrig list')), prints: DENY, writes: [] }],
  'pass-record-guard': [{ what: 'a write of the delivery ledger', given: asAlpha(write(state('deploys', 'ledger.jsonl'))), prints: DENY, writes: [] }],
  'install-guard': [
    { what: 'a write in a plugin folder', given: asAlpha(write(join(USER_HOME, 'plugins', 'kit', 'hooks', 'hooks.json')), { ...TEAM, pluginDirs: ['~/plugins/kit'] }), prints: DENY, writes: [] },
  ],
  'service-role-guard': [{ what: 'a role grant', given: asAlpha(bash('teamrig roles grant github --holder alpha --yes')), prints: DENY, writes: [] }],
  'picker-guard': [
    { what: 'a question picker', given: asAlpha(payload('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [] } }), { ...TEAM, pickerGuard: { enabled: true } }), prints: DENY, writes: [] },
  ],
  'readonly-allow': [{ what: 'a line that only reads', given: asAlpha(bash('ls'), { ...TEAM, readonlyShell: { enabled: true } }), prints: ALLOW, writes: [] }],
  'route-allow': [
    { what: 'a sanctioned line', given: asAlpha(bash('git -C /w commit -s -m fix'), ASKS_OFF), prints: ALLOW, writes: [state('prompt-answers.jsonl'), state('prompt-answers.lock')] },
    { what: "a role holder's call", given: roleClose, prints: null, writes: [] },
  ],
  'sandbox-writer': [{ what: "a sandboxed session's teamrig line", line: ['guards', 'sandbox-writer'], given: sandboxedAdd, prints: DENY, writes: [] }],
  'cold-send': [
    { what: 'a send to an idle session', given: idleReceiver, prints: null, writes: [] },
    { what: 'a send to a closed session', given: closedReceiver, prints: null, writes: [] },
    { what: 'a CRITICAL send into the meeting', given: criticalInMeeting, prints: null, writes: [state('meeting-breakthrough.json')] },
  ],
  'helper-gate': [
    { what: 'a helper launch', given: () => helperLaunch('within a percent'), prints: /additionalContext/, writes: [...BUDGET_WRITES, state('usage', 'work.cache.json'), CPU_SAMPLES] },
    // Two runs that both log the percent are read as one: the log's reader skips a percent it has in that week.
    { what: 'a helper launch as the week passed a percent', given: () => helperLaunch('past a percent'), prints: /additionalContext/, writes: [...BUDGET_WRITES, state('usage', 'work.cache.json'), state('usage', 'meter-log.jsonl'), CPU_SAMPLES] },
    // The start of the rush read the work before this call, so its cache stands.
    { what: 'a helper launch past the stop of a rush', given: () => helperLaunch('past a rush'), prints: /hookSpecificOutput/, writes: [...BUDGET_WRITES, state('usage', 'bursts.jsonl'), CPU_SAMPLES] },
  ],
  after: [
    { what: 'a result with a token', line: ['after', 'secret-redact', 'loop-nudge', 'missing-cli'], given: leaked, prints: /redacted/, writes: SECRET_WRITES },
    { what: 'a failed send', line: ['after', 'failed-send', 'route-reminder'], given: unreached, prints: /additionalContext/, writes: [] },
  ],
  'secret-redact': [{ what: 'a result with a token', given: leaked, prints: /redacted/, writes: SECRET_WRITES }],
  'loop-nudge': [{ what: 'a call in a long turn', given: longTurn, prints: null, writes: [USAGE_FILE] }],
  'missing-cli': [{ what: 'a shell with no teamrig', given: noCli, prints: /additionalContext/, writes: [] }],
  'failed-send': [{ what: 'a send that reached nobody', given: unreached, prints: /additionalContext/, writes: [] }],
  'route-reminder': [
    {
      what: "a lead's send past a sub-lead",
      given: () => Promise.resolve({ kit: new CliHarness({ ...TEAM, leads: { alpha: ['bravo'] } }), options: { stdin: send('app-bravo', 'take T1', { success: true, message: 'sent' }), env: { TEAMRIG_SESSION: 'lead' } } }),
      prints: /route such work via app-alpha/,
      writes: [],
    },
  ],
  'tool-end': [
    { what: 'an urgent line waiting', given: () => toolEnd(false), prints: null, writes: [RESTORE_ENTRY, TAB_FILE] },
    { what: 'a day-start probe waiting', given: () => toolEnd(true), prints: null, writes: [RESTORE_ENTRY, TAB_FILE, dayProbePath(KIT), `${dayProbePath(KIT)}.lock`, restoreLogPath(KIT)] },
  ],
  'tab-status': [
    { what: 'a prompt', given: asAlpha(payload('UserPromptSubmit', { prompt: 'go' })), prints: null, writes: [TAB_FILE] },
    { what: "a compaction's start", given: asAlpha(payload('PreCompact', { trigger: 'auto' })), prints: null, writes: [] },
    { what: "a compaction's end", given: asAlpha(payload('PostCompact', { trigger: 'auto' })), prints: null, writes: [] },
    { what: "the session's end", given: sessionEnd, prints: null, writes: [TAB_FILE, state('tabs', 'idle-compactions', 'alpha.json')] },
  ],
};

describe('what a hook run in the service may write (T7732)', () => {
  it('has a written list for every served hook, and none for another', () => {
    assert.deepEqual(Object.keys(SERVED_CASES).sort(), [...SERVED_HOOKS].sort());
  });

  it('gives a reason to write late only for a path a served hook writes (T8481)', () => {
    const written = new Set(Object.values(SERVED_CASES).flatMap((cases) => cases.flatMap(({ writes }) => writes)));
    assert.deepEqual([...WRITTEN_LATE.keys()].filter((path) => !written.has(path)), []);
  });

  for (const [hook, cases] of Object.entries(SERVED_CASES)) {
    it(`leaves every path of ${hook} with no written reason alone once its client left (T8481)`, async () => {
      for (const { what, line = [hook], given, writes } of cases) {
        const { kit, options } = await given();
        const files = new RecordingFiles(kit.files);
        const result = await kit.run(['hook', ...line], { ...options, files, mayActOnce: () => false, mayWriteState: () => false });
        assert.equal(result.code, EXIT.ok, what);
        assert.deepEqual(files.written(), writes.filter((path) => WRITTEN_LATE.has(path)).map(normalisePath).sort(), what);
      }
    });

    it(`holds ${hook} to its list`, async () => {
      for (const { what, line = [hook], given, prints, writes } of cases) {
        const { kit, options } = await given();
        const files = new RecordingFiles(kit.files);
        const result = await kit.run(['hook', ...line], { ...options, files, mayActOnce: () => false });
        assert.equal(result.code, EXIT.ok, what);
        assert.deepEqual(files.written(), writes.map(normalisePath).sort(), what);
        if (prints === null) {
          assert.deepEqual(result.stdout, [], what);
        } else {
          assert.match(result.stdout.join('\n'), prints, what);
        }
      }
    });
  }
});
