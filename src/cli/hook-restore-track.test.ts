import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { JsonRecord } from '../core/guards.ts';
import type { Rush } from '../budget/burst-record.ts';
import { TimeZone } from '../core/zone.ts';
import type { ScheduledMeeting } from '../meeting/schedule.ts';
import { defaultPrompt, meetingOnNote, meetPrompt, recoverPrompt, refreshPrompt, rehirePrompt, reopenPrompt, resumePrompt } from '../open/prompt.ts';
import { continuePrompt } from '../restore/plan.ts';
import { PROMPT_MARK_MAX_AGE_MS, PromptMarks, promptMarksDir } from '../restore/prompt-marks.ts';
import { testTask } from '../testing/task.ts';
import { apiRetryPrompt } from '../wake/api-retry.ts';
import { limitResumePrompt } from '../wake/limit-resume.ts';
import { handedPrompt, urgentFirstPrompt, type WakeAsk } from '../wake/asks.ts';
import { dayStartPrompt } from '../wake/day-start.ts';
import { wakePrompt } from '../wake/decide.ts';
import { loginRetryPrompt } from '../wake/login-retry.ts';
import { rushPokePrompt } from '../wake/rush-poke.ts';
import { openingPrompt } from './commands/meetings.ts';
import { teamConfigFile, type Env } from '../core/home.ts';
import { MS_PER_HOUR } from '../core/time.ts';
import { KIT_VERSION } from '../core/version.ts';
import type { ChatWebhook } from '../core/webhook.ts';
import { installKitVersion, kitCurrentPath, kitVersionFolder, useKitVersion } from '../kit/kit-versions.ts';
import { dayProbePath, formatDayProbe, parseDayProbe, type DayProbe } from '../restore/day-probe.ts';
import { formatCutOffNote, parseCutOffNote, type CutOffNote } from '../restore/cut-off-note.ts';
import type { RestoreEntry } from '../restore/entry.ts';
import { cliLauncherFolder, cliLauncherPath, cliShims, KIT_LAUNCHER_FILE } from '../restore/cli-launcher.ts';
import { cliOnPathNote } from '../restore/cli-on-path.ts';
import { CLIENT_MANIFEST, clientRootOf } from '../exec/client-integrity.ts';
import { KIT_SELF_INSTALL_ARGS } from './commands/kit-self-install.ts';
import { restoreLaunchers } from '../restore/install-plan.ts';
import { RESTORE_CHECK_LAUNCHER_SCRIPT } from '../restore/launcher.ts';
import { LAUNCHER_RECORD_FORMAT, launcherRecordPath } from '../restore/launcher-refresh.ts';
import { AUTH_FAILED, loginMarkerPath, parseLoginMarker, type LoginMarker } from '../restore/login.ts';
import { RestoreRegistry, restoreLogPath, restoreSessionsDir, sessionFileIn } from '../restore/registry.ts';
import { shellBlock, systemUserPath } from '../restore/user-path.ts';
import { formatConfig } from '../config/load.ts';
import { APP, CLAUDE_SESSION, CLI_PID, CliHarness, CONFIG_PATH, DEFAULT_KIT, KIT, TEAM, TEAM_HOME, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { FakeUserPath, quietRestore } from '../testing/fake-restore.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FakeWebhook } from '../testing/fake-webhook.ts';
import type { Files } from '../core/files.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { holdFileLock } from '../testing/held-file-lock.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { hostHooking, hostNaming, hostReadingLines, hostTelling, NO_SESSION_HOST, SHIPPED_HOST, SHIPPED_HOST_NAME, shippedHost, testChildEnv, testSessionVariables } from '../testing/host.ts';
import { quietHost } from '../testing/quiet-host.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { kitReleaseLauncher, kitReleaseMain, writeKitRelease } from '../testing/kit-release.ts';
import { MemoryKitTree } from '../testing/memory-kit-tree.ts';
import { installLauncherKit } from '../testing/launcher-kit.ts';
import { MemoryLauncherFiles } from '../testing/memory-launcher-files.ts';
import { parseVerified, VERIFIED_NAME } from '../kit/launcher.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import type { StartOutcome } from '../open/processes.ts';
import { SEEDED_LAUNCHER_TEXT, seedKitHome } from '../testing/kit-home.ts';
import { oldKitSweepStampPath, OLD_KIT_SWEEP_EVERY_MS } from '../kit/old-kit-sweep.ts';
import { KIT_AUTO_INSTALL_EVERY_MS, kitAutoInstallPath, recordKitAutoInstalled } from '../kit/kit-auto-install.ts';
import { kitAutoUpdatePath } from '../kit/kit-auto-update.ts';
import { RecordingMark } from '../testing/recording-mark.ts';
import { kitMarkedPaths } from '../kit/install-mark.ts';
import { treeHarness } from '../testing/team-tree.ts';
import { EXIT } from './runtime.ts';
import { apiErrorLine, promptLine, replyLine, transcript } from '../testing/transcript-lines.ts';

const TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'work-app', `${CLAUDE_SESSION}.jsonl`);
const ENTRY_FILE = join(restoreSessionsDir(KIT), `${CLAUDE_SESSION}.json`);
const LAUNCHED: Env = { CLAUDE_PROJECT_DIR: APP, CLAUDE_CODE_ENTRYPOINT: 'cli', TEAMRIG_TEAM: 'app', TEAMRIG_SESSION: 'alpha' };
const MARKER_FILE = loginMarkerPath(KIT);
const TAB = `app/alpha (${CLAUDE_SESSION})`;

function payload(event: string, extra: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({ hook_event_name: event, session_id: CLAUDE_SESSION, cwd: join(APP, 'sub'), transcript_path: TRANSCRIPT, ...extra });
}

async function track(kit: CliHarness, stdin: string, env: Env = LAUNCHED): Promise<CliResult> {
  const result = await kit.run(['hook', 'restore-track'], { stdin, env, sessionProcesses: new FakeSessionProcesses(7000) });
  assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []], 'a tracker prints nothing and never fails a turn');
  return result;
}

async function entryOf(kit: CliHarness): Promise<RestoreEntry | undefined> {
  return new RestoreRegistry(kit.files, restoreSessionsDir(kit.kitHome)).read(CLAUDE_SESSION);
}

async function markerOf(kit: CliHarness): Promise<LoginMarker | undefined> {
  const text = await kit.files.read(MARKER_FILE);
  return text === undefined ? undefined : parseLoginMarker(text);
}

/** The restore log's login lines, each without its time. */
async function loginLines(kit: CliHarness): Promise<string[]> {
  const text = (await kit.files.read(restoreLogPath(KIT))) ?? '';
  return text
    .split('\n')
    .filter((line) => line.includes(' login: '))
    .map((line) => line.slice(line.indexOf(' ') + 1));
}

/** A tab's Claude session id, `index` of a dozen a day-start wake fails at once. */
function tabId(index: number): string {
  return `0123abcd-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`;
}

describe('hook restore-track', () => {
  it('records a session in a turn from its prompt: where it started, its Claude Code, team and session', async () => {
    const kit = new CliHarness();
    await track(kit, payload('UserPromptSubmit', { prompt: 'ship T1' }));
    const entry = await entryOf(kit);
    assert.equal(entry?.state, 'working');
    assert.equal(entry.projectDir, APP, 'the folder Claude Code started in wins over the current one');
    assert.equal(entry.transcriptPath, TRANSCRIPT);
    assert.equal(entry.entrypoint, 'cli');
    assert.equal(entry.pid, 7000);
    assert.deepEqual([entry.team, entry.session], ['app', 'alpha']);
    assert.equal(entry.createdAt, kit.clock.now());
  });

  it('marks it ready at the turn end, and errored after an API error', async () => {
    const kit = new CliHarness();
    await track(kit, payload('UserPromptSubmit'));
    await track(kit, payload('Stop', { stop_hook_active: false }));
    assert.equal((await entryOf(kit))?.state, 'ready');
    await track(kit, payload('StopFailure', { error: 'overloaded' }));
    assert.equal((await entryOf(kit))?.state, 'error');
  });

  it('records a session of no team, in the folder its payload names, and no id the environment garbles', async () => {
    const kit = new CliHarness(null, null);
    await track(kit, payload('SessionStart', { source: 'startup' }), { TEAMRIG_TEAM: 'Bad Team' });
    const entry = await entryOf(kit);
    assert.equal(entry?.projectDir, join(APP, 'sub'));
    assert.deepEqual([entry.team, entry.session, entry.entrypoint], [undefined, undefined, undefined]);
  });

  it('records what the running host tells of the session, and no variable of a host telling nothing', async () => {
    const started = join(APP, 'started');
    const stdin = payload('UserPromptSubmit');
    const sessionProcesses = new FakeSessionProcesses(7000);
    const told = new CliHarness();
    await told.run(['hook', 'restore-track'], { stdin, env: LAUNCHED, sessionProcesses, host: hostTelling({ projectDir: started, startedAs: 'desk', sessionKind: 'bg' }) });
    const entry = await entryOf(told);
    assert.deepEqual([entry?.projectDir, entry?.entrypoint, entry?.sessionKind], [started, 'desk', 'bg']);
    const untold = new CliHarness();
    await untold.run(['hook', 'restore-track'], { stdin, env: { ...LAUNCHED, CLAUDE_CODE_SESSION_KIND: 'bg' }, sessionProcesses, host: NO_SESSION_HOST });
    const bare = await entryOf(untold);
    assert.deepEqual([bare?.projectDir, bare?.entrypoint, bare?.sessionKind], [join(APP, 'sub'), undefined, undefined], 'the folder its payload names');
  });

  it('records the shipped host the session runs in, so a restore reopens it there, and leaves out the default one (T5059)', async () => {
    const shippedHosts = { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST), 'codex-cli': shippedHost(hostReadingLines({})) };
    const stdin = payload('UserPromptSubmit');
    const codex = new CliHarness({ ...TEAM, hosts: [DEFAULT_HOST, 'codex-cli'] });
    await codex.run(['hook', 'restore-track', '--host', 'codex-cli'], { stdin, env: LAUNCHED, sessionProcesses: new FakeSessionProcesses(7000), shippedHosts });
    assert.equal((await entryOf(codex))?.host, 'codex-cli');
    const plain = new CliHarness({ ...TEAM, hosts: [DEFAULT_HOST, 'codex-cli'] });
    await plain.run(['hook', 'restore-track'], { stdin, env: LAUNCHED, sessionProcesses: new FakeSessionProcesses(7000), shippedHosts });
    const entry = await entryOf(plain);
    assert.equal(entry?.state, 'working');
    assert.equal('host' in entry, false);
  });

  it('records the host program above the shell a host runs its hooks in, at the start, and keeps it through later events (T6195)', async () => {
    const kit = new CliHarness();
    const host = hostHooking('shell', 'codex');
    const underShell = (shell: number): FakeSessionProcesses => new FakeSessionProcesses(shell).add({ pid: 6900, parentPid: 1, name: 'codex', commandLine: 'codex' }).add({ pid: shell, parentPid: 6900, name: 'cmd.exe', commandLine: 'cmd /C hook' });
    await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, sessionProcesses: underShell(6911), host });
    assert.equal((await entryOf(kit))?.pid, 6900);
    const later = underShell(6922);
    await kit.run(['hook', 'restore-track'], { stdin: payload('UserPromptSubmit'), env: LAUNCHED, sessionProcesses: later, host });
    const entry = await entryOf(kit);
    assert.deepEqual([entry?.state, entry?.pid], ['working', 6900]);
    assert.deepEqual(later.lineages, [], 'only a start lists processes');
  });

  it('records the host modes the session runs in, so a restore resumes it in them, and none for a plain session (T6048)', async () => {
    // Its start names them: a session teamrig first sees mid-run records none (T6500).
    const begin = (kit: CliHarness, env: Env): Promise<CliResult> =>
      kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env, sessionProcesses: new FakeSessionProcesses(7000) });
    const codeModeEnv = { ...LAUNCHED, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    const codeMode = new CliHarness();
    await begin(codeMode, codeModeEnv);
    await track(codeMode, payload('UserPromptSubmit'), codeModeEnv);
    assert.deepEqual((await entryOf(codeMode))?.modes, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
    const plain = new CliHarness();
    await begin(plain, LAUNCHED);
    await track(plain, payload('UserPromptSubmit'));
    assert.deepEqual((await entryOf(plain))?.modes, {}, 'ran in none, so a restore resumes it without the mode');
    const midRun = new CliHarness();
    await track(midRun, payload('UserPromptSubmit'), codeModeEnv);
    assert.equal((await entryOf(midRun))?.modes, undefined, 'first seen mid-run: its modes are unknown');
  });

  it('keeps the modes a host session began with through a resume, and records none for a resume no entry holds (T6500)', async () => {
    const codeMode = { ...LAUNCHED, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    const startAs = (kit: CliHarness, source: string, env: Env): Promise<CliResult> =>
      kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source }), env, sessionProcesses: new FakeSessionProcesses(7000) });
    const kit = new CliHarness();
    await startAs(kit, 'startup', LAUNCHED);
    await startAs(kit, 'resume', codeMode);
    await track(kit, payload('UserPromptSubmit'), codeMode);
    assert.deepEqual((await entryOf(kit))?.modes, {});
    const unheld = new CliHarness();
    await startAs(unheld, 'resume', codeMode);
    const entry = await entryOf(unheld);
    assert.ok(entry !== undefined, 'the resume writes its entry');
    assert.equal('modes' in entry, false, 'its modes are unknown, so a restore resumes it in the restoring environment');
    unheld.clock.advance(MS_PER_HOUR);
    await track(unheld, payload('UserPromptSubmit'), codeMode);
    const later = await entryOf(unheld);
    assert.deepEqual([later?.state, later?.modes], ['working', undefined], 'a later event never guesses them');
  });

  it("records the resuming environment's modes on a host that declares modes but not that a resume keeps them (T6500)", async () => {
    const { session, parked, login } = testChildEnv();
    const host = hostNaming(testSessionVariables(), {}, { session, parked, login, modes: ['CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'] });
    const kit = new CliHarness();
    const codeMode = { ...LAUNCHED, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'resume' }), env: codeMode, sessionProcesses: new FakeSessionProcesses(7000), host });
    assert.deepEqual((await entryOf(kit))?.modes, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
    const held = new CliHarness();
    for (const [source, env] of [['startup', LAUNCHED], ['resume', codeMode]] as const) {
      await held.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source }), env, sessionProcesses: new FakeSessionProcesses(7000), host });
    }
    assert.deepEqual((await entryOf(held))?.modes, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' }, 'a resume of a held entry too');
  });

  it('names a tab opened by hand in its log lines by the session that read its inbox there, and keeps that out of its entry (#820)', async () => {
    const kit = new CliHarness();
    const byHand: Env = { CLAUDE_PROJECT_DIR: APP, CLAUDE_CODE_ENTRYPOINT: 'cli' };
    const read = await kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
    assert.equal(read.code, EXIT.ok, read.stderr.join('\n'));
    await track(kit, payload('StopFailure', { error: 'server_error' }), byHand);
    const failed = await entryOf(kit);
    assert.ok(failed?.apiError !== undefined, 'the failed turn records its error');
    await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write({ ...failed, apiError: { ...failed.apiError, retries: 3, retriedAt: kit.clock.now() } });
    kit.clock.advance(MS_PER_HOUR);
    await track(kit, payload('StopFailure', { error: 'server_error' }), byHand);
    assert.deepEqual(await apiErrorLines(kit), [`api-error: gave up on app/lead (${CLAUDE_SESSION}): its turn ended on server_error after 3 retries`]);
    const entry = await entryOf(kit);
    assert.deepEqual([entry?.team, entry?.session], [undefined, undefined], 'its entry names no launch, so a restore resumes it as it ran');
  });

  it('still logs a tab opened by hand, by its Claude session alone, when finding its session fails (#820)', async () => {
    const kit = new CliHarness();
    const byHand: Env = { CLAUDE_PROJECT_DIR: APP, CLAUDE_CODE_ENTRYPOINT: 'cli' };
    await track(kit, payload('StopFailure', { error: 'server_error' }), byHand);
    const failed = await entryOf(kit);
    assert.ok(failed?.apiError !== undefined, 'the failed turn records its error');
    await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write({ ...failed, apiError: { ...failed.apiError, retries: 3, retriedAt: kit.clock.now() } });
    kit.clock.advance(MS_PER_HOUR);
    const files = new FaultyFiles(kit.files).fail('read', join(TEAM_HOME, 'state', 'inbox-marks.jsonl'), systemError('EACCES'));
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('StopFailure', { error: 'server_error' }), env: byHand, files });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []], 'a tracker never fails a turn');
    assert.deepEqual(await apiErrorLines(kit), [`api-error: gave up on ${CLAUDE_SESSION}: its turn ended on server_error after 3 retries`]);
    assert.equal((await entryOf(kit))?.apiError?.failedAt, kit.clock.now(), 'its entry is written');
  });

  it("looks for a hand-opened tab's team only when a log line or a login page needs it, never to write its entry (#820)", async () => {
    const kit = new CliHarness();
    const byHand: Env = { CLAUDE_PROJECT_DIR: APP, CLAUDE_CODE_ENTRYPOINT: 'cli' };
    const marks = join(TEAM_HOME, 'state', 'inbox-marks.jsonl');
    /** Whether a hook event read the inbox marks the lookup reads: a stalled read never lets the call end. */
    const looks = async (stdin: string): Promise<boolean> => {
      const files = new FaultyFiles(kit.files);
      const looked = files.stall('read', marks).then(() => true);
      const ended = kit.run(['hook', 'restore-track'], { stdin, env: byHand, files, sessionProcesses: new FakeSessionProcesses(7000) }).then(() => false);
      return Promise.race([looked, ended]);
    };
    assert.equal(await looks(payload('UserPromptSubmit')), false, 'a first entry looks for nothing');
    assert.equal(await looks(payload('Stop', { stop_hook_active: false })), false, 'a turn end that logs nothing looks for nothing');
    assert.equal(await looks(payload('PostToolUse', { tool_name: 'Bash' })), false, 'a tool end looks for nothing');
    assert.equal(await looks(payload('StopFailure', { error: AUTH_FAILED })), true, 'an expired login looks for the team to page');
    assert.equal(await looks(payload('StopFailure', { error: 'server_error' })), true, 'a failed turn looks for the session to note it for (T8061)');
  });

  it("leaves a session in a turn as it was at a compaction's start, which comes mid-turn", async () => {
    const kit = new CliHarness();
    await track(kit, payload('UserPromptSubmit'));
    await track(kit, payload('SessionStart', { source: 'compact' }));
    assert.equal((await entryOf(kit))?.state, 'working');
    await track(kit, payload('SessionStart', { source: 'resume' }));
    assert.equal((await entryOf(kit))?.state, 'ready');
  });

  it('forgets a session at an end the person chose, and stamps any other end', async () => {
    const kit = new CliHarness();
    await track(kit, payload('UserPromptSubmit'));
    await track(kit, payload('SessionEnd', { reason: 'other' }));
    assert.equal((await entryOf(kit))?.endedAt, kit.clock.now());
    await track(kit, payload('SessionEnd', { reason: 'clear' }));
    assert.equal(await kit.files.read(ENTRY_FILE), undefined);
  });

  it('writes nothing for a payload of no session id, an event it does not track, or no folder', async () => {
    const kit = new CliHarness();
    await track(kit, JSON.stringify({ hook_event_name: 'Stop', session_id: '../../x', cwd: APP }));
    await track(kit, payload('PreToolUse', { tool_name: 'Bash' }));
    await track(kit, 'not json');
    await track(kit, JSON.stringify({ hook_event_name: 'Stop', session_id: CLAUDE_SESSION }), {});
    assert.deepEqual(await kit.files.list(restoreSessionsDir(KIT)), []);
  });

  it('lets the turn go on when the registry cannot be written', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('write', ENTRY_FILE, systemError('EACCES'));
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('UserPromptSubmit'), env: LAUNCHED, files });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
    assert.equal(await entryOf(kit), undefined);
  });
});

/** Where a prompt builder's output reaches a tab: as `launch`'s first prompt, or as the wake check's answer. */
type Submitted = 'launch' | 'wake';

const COLD = { w: 210_000, cold: true, weekPct: 0.021 };
const ASK: WakeAsk = { from: 'teamrig', text: 'The idle pass closed bravo.', at: Date.parse('2030-01-08T09:00:00Z') };
const TASK = testTask({ id: 'T2', priority: 2, goals: ['PROD'], status: 'in-progress' });
const RUSH: Rush = {
  kind: 'rush',
  sessions: ['alpha'],
  helpers: 0,
  hires: 0,
  dailyPct: 5,
  stopPct: 98,
  endsAt: Date.parse('2030-01-08T14:00:00Z'),
  tasks: [],
  goal: 'PROD',
  reason: 'ship PROD',
  by: 'lead',
  at: Date.parse('2030-01-08T08:00:00Z'),
};
const MEETING: ScheduledMeeting = {
  id: 'M1',
  session: 'alpha',
  at: Date.parse('2030-01-08T10:00:00Z'),
  minutes: 30,
  about: 'the cache design',
  with: [],
  tasks: [],
  brief: null,
  status: 'started',
  notifiedAt: null,
  by: 'lead',
  startedAt: Date.parse('2030-01-08T10:00:00Z'),
  changedAt: Date.parse('2030-01-08T10:00:00Z'),
  note: null,
};

/**
 * Every prompt builder whose output teamrig submits to a tab, with one output and where it is submitted (#921). The
 * spec below holds this table to every `export function <name>Prompt` under src/, so a new builder fails it until it
 * is listed here, and so goes through a place that marks it.
 */
const BUILT: Readonly<Record<string, { readonly text: string; readonly via: Submitted }>> = {
  defaultPrompt: { text: defaultPrompt('app', 'alpha'), via: 'launch' },
  refreshPrompt: { text: refreshPrompt('app', 'alpha', '/kit/teams/app/handover/alpha.md'), via: 'launch' },
  rehirePrompt: { text: rehirePrompt('app', 'alpha', '/kit/teams/app/handover/alpha.md'), via: 'launch' },
  reopenPrompt: { text: `${reopenPrompt('app', 'alpha', SHIPPED_HOST_NAME)} ${meetingOnNote('M1', 'Tue 01-08 14:00 UTC')}`, via: 'launch' },
  resumePrompt: { text: resumePrompt('app', 'alpha', SHIPPED_HOST_NAME), via: 'launch' },
  recoverPrompt: { text: recoverPrompt('app', 'alpha', SHIPPED_HOST_NAME), via: 'launch' },
  meetPrompt: { text: meetPrompt('app', 'alpha', 'the owner'), via: 'launch' },
  urgentFirstPrompt: { text: urgentFirstPrompt([ASK], defaultPrompt('app', 'alpha'), TimeZone.UTC, 2000), via: 'launch' },
  continuePrompt: { text: continuePrompt({ cause: 'killed', apiError: undefined, cutOff: undefined }, { background: 0, crons: 0, wake: false }, undefined), via: 'launch' },
  wakePrompt: { text: wakePrompt('alpha', [TASK], COLD), via: 'wake' },
  handedPrompt: { text: handedPrompt('alpha', [TASK], [ASK], COLD, TimeZone.UTC), via: 'wake' },
  openingPrompt: { text: handedPrompt('alpha', [], [{ ...ASK, from: 'lead', text: openingPrompt(MEETING) }], COLD, TimeZone.UTC), via: 'wake' },
  rushPokePrompt: { text: rushPokePrompt('alpha', RUSH, TASK, 12 * 60_000, COLD), via: 'wake' },
  dayStartPrompt: { text: dayStartPrompt('alpha', 'app-alpha', [{ kind: 'day-start', at: Date.parse('2030-01-08T06:00:00Z') }], [TASK], COLD, TimeZone.UTC), via: 'wake' },
  loginRetryPrompt: { text: loginRetryPrompt('alpha', Date.parse('2030-01-08T09:00:00Z'), 'recovered', COLD, TimeZone.UTC, undefined), via: 'wake' },
  apiRetryPrompt: { text: apiRetryPrompt('alpha', { code: 'server_error', failAt: Date.parse('2030-01-08T09:00:00Z'), n: 1, limit: 3 }, COLD, TimeZone.UTC, undefined), via: 'wake' },
  limitResumePrompt: { text: limitResumePrompt('alpha', { code: 'rate_limit', failAt: Date.parse('2030-01-08T09:00:00Z'), resetAt: Date.parse('2030-01-08T10:00:00Z') }, COLD, TimeZone.UTC, undefined), via: 'wake' },
};

/** Exported functions named `<name>Prompt` that build no prompt for a tab: codecs, readers, a log and text and state tests. */
const NOT_BUILDERS: ReadonlySet<string> = new Set(['encodePrompt', 'decodePrompt', 'parseWakePrompt', 'formatWakePrompt', 'isPushedPrompt', 'logPrompt', 'onEmptyPrompt', 'titleAtPrompt']);

/** Every `export function <name>Prompt` in src/, tests aside. */
async function exportedPromptFunctions(): Promise<Set<string>> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const names = new Set<string>();
  for (const file of await readdir(root, { recursive: true })) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) {
      continue;
    }
    for (const match of (await readFile(join(root, file), 'utf8')).matchAll(/export (?:async )?function (\w+Prompt)\b/g)) {
      names.add(match[1] ?? '');
    }
  }
  return names;
}

describe('hook restore-track: who prompted (#921)', () => {
  it("stamps the owner's prompt and a prompt teamrig marked apart: the owner's moves ownerPromptAt, teamrig's keeps it", async () => {
    const kit = new CliHarness();
    await track(kit, payload('UserPromptSubmit', { prompt: 'walk me through the plan' }));
    const ownerAt = kit.clock.now();
    assert.deepEqual([(await entryOf(kit))?.ownerPromptAt, (await entryOf(kit))?.lastPromptByKit], [ownerAt, false]);
    kit.clock.advance(60_000);
    await new PromptMarks(kit.files, promptMarksDir(KIT)).mark({ tab: CLAUDE_SESSION }, 'New work was handed to you.', kit.clock.now());
    await track(kit, payload('UserPromptSubmit', { prompt: 'New work was handed to you.' }));
    assert.deepEqual([(await entryOf(kit))?.ownerPromptAt, (await entryOf(kit))?.lastPromptByKit], [ownerAt, true]);
    await track(kit, payload('Stop', { stop_hook_active: false }));
    await track(kit, payload('SessionStart', { source: 'resume' }));
    assert.deepEqual([(await entryOf(kit))?.ownerPromptAt, (await entryOf(kit))?.lastPromptByKit], [ownerAt, true], 'a turn end and a resume keep both');
    kit.clock.advance(60_000);
    await track(kit, payload('UserPromptSubmit', { prompt: 'New work was handed to you.' }));
    assert.deepEqual([(await entryOf(kit))?.ownerPromptAt, (await entryOf(kit))?.lastPromptByKit], [kit.clock.now(), false], 'the mark marks one prompt only');
  });

  it('recognises the output of every prompt builder teamrig submits, wherever it submits it, as teamrig\'s', async () => {
    const listed = new Set([...Object.keys(BUILT), ...NOT_BUILDERS]);
    const unlisted = [...(await exportedPromptFunctions())].filter((name) => !listed.has(name));
    assert.deepEqual(unlisted, [], 'a new prompt builder: list it in BUILT with where it is submitted, or in NOT_BUILDERS');
    for (const [name, { text, via }] of Object.entries(BUILT)) {
      const kit = new CliHarness();
      await track(kit, payload('UserPromptSubmit', { prompt: 'walk me through the plan' }));
      const key = via === 'launch' ? { team: 'app', session: 'alpha' } : { tab: CLAUDE_SESSION };
      await new PromptMarks(kit.files, promptMarksDir(KIT)).mark(key, text, kit.clock.now());
      kit.clock.advance(60_000);
      await track(kit, payload('UserPromptSubmit', { prompt: text }));
      assert.equal((await entryOf(kit))?.lastPromptByKit, true, name);
      assert.equal((await entryOf(kit))?.ownerPromptAt, kit.clock.now() - 60_000, name);
    }
  });

  it("stamps a prompt of a tab teamrig did not launch as the owner's, and only a prompt event stamps", async () => {
    const kit = new CliHarness();
    await new PromptMarks(kit.files, promptMarksDir(KIT)).mark({ team: 'app', session: 'alpha' }, defaultPrompt('app', 'alpha'), kit.clock.now());
    await track(kit, payload('UserPromptSubmit', { prompt: defaultPrompt('app', 'alpha') }), { CLAUDE_PROJECT_DIR: APP });
    assert.equal((await entryOf(kit))?.lastPromptByKit, false, "no team session to find a fresh launch's mark by");
    const other = new CliHarness();
    await track(other, payload('SessionStart', { source: 'startup' }));
    assert.deepEqual([(await entryOf(other))?.ownerPromptAt, (await entryOf(other))?.lastPromptByKit], [undefined, undefined]);
  });

  it("removes the tab's mark at its session's end, and keeps another tab's", async () => {
    const kit = new CliHarness();
    const other = '0123abcd-0000-4000-8000-0000000000ff';
    const marks = new PromptMarks(kit.files, promptMarksDir(KIT));
    await track(kit, payload('SessionStart', { source: 'startup' }));
    await marks.mark({ tab: CLAUDE_SESSION }, 'New work was handed to you.', kit.clock.now());
    await marks.mark({ tab: other }, 'New work was handed to you.', kit.clock.now());
    await track(kit, payload('Stop', { stop_hook_active: false }));
    assert.notEqual(await marks.read({ tab: CLAUDE_SESSION }), undefined, 'a turn end keeps it');
    await track(kit, payload('SessionEnd', { reason: 'other' }));
    assert.equal(await marks.read({ tab: CLAUDE_SESSION }), undefined);
    assert.notEqual(await marks.read({ tab: other }), undefined);
  });

  it("stamps a prompt whose mark is more than a few minutes old as the owner's", async () => {
    const kit = new CliHarness();
    await new PromptMarks(kit.files, promptMarksDir(KIT)).mark({ tab: CLAUDE_SESSION }, 'New work was handed to you.', kit.clock.now());
    kit.clock.advance(PROMPT_MARK_MAX_AGE_MS + 1);
    await track(kit, payload('UserPromptSubmit', { prompt: 'New work was handed to you.' }));
    assert.deepEqual([(await entryOf(kit))?.ownerPromptAt, (await entryOf(kit))?.lastPromptByKit], [kit.clock.now(), false]);
  });

  it("stamps a prompt whose mark cannot be read as the owner's: an unread mark proves nothing", async () => {
    const kit = new CliHarness();
    const text = 'New work was handed to you.';
    await new PromptMarks(kit.files, promptMarksDir(KIT)).mark({ tab: CLAUDE_SESSION }, text, kit.clock.now());
    const files = new FaultyFiles(kit.files).fail('read', sessionFileIn(promptMarksDir(KIT), CLAUDE_SESSION), systemError('EACCES'));
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('UserPromptSubmit', { prompt: text }), env: LAUNCHED, files });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
    assert.deepEqual([(await entryOf(kit))?.ownerPromptAt, (await entryOf(kit))?.lastPromptByKit], [kit.clock.now(), false]);
  });
});

describe('hook restore-track: the login', () => {
  it('marks the login expired and the tab stuck when a turn ends on Login expired', async () => {
    const kit = new CliHarness();
    await track(kit, payload('StopFailure', { error: AUTH_FAILED }));
    const now = kit.clock.now();
    assert.deepEqual(await markerOf(kit), { expiredAt: now, lastFailAt: now, recoveredAt: undefined, stranded: new Map([[CLAUDE_SESSION, now]]), pagedAt: undefined, probe: undefined, lastRetryAt: undefined, retried: new Map() });
    assert.deepEqual(await loginLines(kit), [`login: expired, ${TAB} ended its turn on Login expired; 1 tab(s) stuck`]);
    assert.equal((await entryOf(kit))?.state, 'error', 'the entry is kept as before');
  });

  it("reads the transcript's failed turn when the payload names no error", async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, transcript([promptLine('2030-01-08T09:59:50Z'), apiErrorLine('2030-01-08T10:00:00Z', CLAUDE_SESSION)]));
    await track(kit, payload('StopFailure'));
    assert.deepEqual([...((await markerOf(kit))?.stranded.keys() ?? [])], [CLAUDE_SESSION]);
  });

  it('writes no marker for a turn that failed on anything but the login', async () => {
    const kit = new CliHarness();
    await track(kit, payload('StopFailure', { error: 'overloaded' }));
    await kit.files.write(TRANSCRIPT, transcript([apiErrorLine('2030-01-08T10:00:00Z', CLAUDE_SESSION, 'server_error', 'API Error: 500')]));
    await track(kit, payload('StopFailure'));
    await track(kit, payload('Stop'));
    assert.equal(await kit.files.read(MARKER_FILE), undefined);
    assert.deepEqual(await loginLines(kit), []);
  });

  it('keeps one expiry when a dozen tabs fail at once, and logs it once and each other tab after it', async () => {
    const kit = new CliHarness();
    // The tabs' hooks take the marker's lock as this CLI: a holder it sees dead would be taken over, with no exclusion.
    kit.sessionProcesses.add({ pid: CLI_PID, parentPid: 1, name: 'node', commandLine: 'node teamrig hook' });
    const tabs = Array.from({ length: 12 }, (_, index) => tabId(index + 1));
    const start = kit.clock.now();
    const results = await Promise.all(tabs.map(async (tab) => kit.run(['hook', 'restore-track'], { stdin: payload('StopFailure', { session_id: tab, error: AUTH_FAILED }), env: LAUNCHED })));
    assert.deepEqual(results.map((result) => result.code), tabs.map(() => 0));
    const marker = await markerOf(kit);
    assert.equal(marker?.expiredAt, start);
    assert.deepEqual([...marker.stranded.keys()].sort(), tabs);
    const lines = await loginLines(kit);
    assert.deepEqual([lines.filter((line) => line.startsWith('login: expired,')).length, lines.length], [1, 12]);
    assert.match(lines.at(-1) ?? '', /; 12 tab\(s\) stuck$/);
  });

  it("logs the login working again at a later good turn end, and frees that tab", async () => {
    const kit = new CliHarness();
    await track(kit, payload('StopFailure', { error: AUTH_FAILED }));
    kit.clock.advance(6 * MS_PER_HOUR);
    await track(kit, payload('Stop'));
    const marker = await markerOf(kit);
    assert.deepEqual([marker?.recoveredAt, marker?.stranded.size], [kit.clock.now(), 0]);
    assert.equal((await loginLines(kit)).at(-1), `login: works again, ${TAB} answered; 0 tab(s) stuck`);
    await track(kit, payload('Stop'));
    assert.equal((await loginLines(kit)).length, 2, 'a good turn with the login working logs nothing');
  });

  it("updates the entry and exits 0 when the marker's lock stays busy", async () => {
    const kit = new CliHarness();
    await holdFileLock(kit, `${MARKER_FILE}.lock`);
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('StopFailure', { error: AUTH_FAILED }), env: LAUNCHED });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
    assert.equal((await entryOf(kit))?.state, 'error');
    assert.equal(await kit.files.read(MARKER_FILE), undefined);
  });

  it('writes the marker when the entry cannot be written', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('write', ENTRY_FILE, systemError('EACCES'));
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('StopFailure', { error: AUTH_FAILED }), env: LAUNCHED, files });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
    assert.equal(await entryOf(kit), undefined);
    assert.equal((await markerOf(kit))?.stranded.has(CLAUDE_SESSION), true);
  });
});

/** The restore log's API error lines, each without its time. */
async function apiErrorLines(kit: CliHarness): Promise<string[]> {
  const text = (await kit.files.read(restoreLogPath(KIT))) ?? '';
  return text
    .split('\n')
    .filter((line) => line.includes(' api-error: '))
    .map((line) => line.slice(line.indexOf(' ') + 1));
}

/** A tab whose turn failed on `code`, its entry then given `retries` retries by the wake check. */
async function retriedTab(kit: CliHarness, code: string, retries: number): Promise<void> {
  await track(kit, payload('StopFailure', { error: code }));
  const entry = await entryOf(kit);
  assert.ok(entry?.apiError !== undefined, 'the failed turn records its error');
  await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write({ ...entry, apiError: { ...entry.apiError, retries, retriedAt: kit.clock.now() } });
}

describe('hook restore-track: a transient API error', () => {
  it('logs the tab left for the person when its turn fails again after the last retry', async () => {
    const kit = new CliHarness();
    await retriedTab(kit, 'server_error', 3);
    assert.deepEqual(await apiErrorLines(kit), [], 'the first failure is for the wake check to retry');
    kit.clock.advance(MS_PER_HOUR);
    await track(kit, payload('StopFailure', { error: 'server_error' }));
    assert.deepEqual(await apiErrorLines(kit), [`api-error: gave up on ${TAB}: its turn ended on server_error after 3 retries`]);
    assert.deepEqual((await entryOf(kit))?.apiError, { code: 'server_error', failure: 'transient', failedAt: kit.clock.now(), retries: 3, retriedAt: kit.clock.now() - MS_PER_HOUR });
  });

  it('logs the tab left for the person at the first failure on an error no retry cures', async () => {
    const kit = new CliHarness();
    await track(kit, payload('StopFailure', { error: 'invalid_request' }));
    assert.deepEqual(await apiErrorLines(kit), [`api-error: gave up on ${TAB}: its turn ended on invalid_request, which no retry cures`]);
  });

  it('logs nothing while a retry is left, for a usage limit, or at a good turn end', async () => {
    const cases: ReadonlyArray<readonly [string, number, string]> = [
      ['overloaded', 2, 'StopFailure'],
      ['rate_limit', 3, 'StopFailure'],
      ['server_error', 3, 'Stop'],
    ];
    for (const [code, retries, next] of cases) {
      const kit = new CliHarness();
      await retriedTab(kit, code, retries);
      await track(kit, payload(next, next === 'Stop' ? { stop_hook_active: false } : { error: code }));
      assert.deepEqual(await apiErrorLines(kit), [], `${code} after ${retries} retries, then ${next}`);
    }
    const kit = new CliHarness();
    await retriedTab(kit, 'server_error', 3);
    await track(kit, payload('Stop', { stop_hook_active: false }));
    assert.equal((await entryOf(kit))?.apiError, undefined, 'a good turn clears the count');
  });

  it('still records a failed turn whose payload names no error and whose transcript cannot be read, with no error named', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('readTail', TRANSCRIPT, systemError('EACCES'));
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('StopFailure'), env: LAUNCHED, files });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
    const entry = await entryOf(kit);
    assert.equal(entry?.state, 'error');
    assert.deepEqual(entry.apiError, { code: undefined, failure: 'unnamed', failedAt: kit.clock.now(), retries: 0, retriedAt: undefined });
    assert.equal(await kit.files.read(MARKER_FILE), undefined, 'an unnamed error is no expired login');
  });

  it('takes an error that is no plain word as unnamed, so its text reaches neither the entry nor the log (T8061)', async () => {
    for (const error of ['odd_error\nsecond line', 'x'.repeat(65)]) {
      const kit = new CliHarness();
      await retriedTab(kit, 'odd_error', 1);
      await track(kit, payload('StopFailure', { error }));
      const apiError = (await entryOf(kit))?.apiError;
      assert.deepEqual([apiError?.code, apiError?.failure], [undefined, 'unnamed'], JSON.stringify(error));
      assert.deepEqual(await apiErrorLines(kit), [`api-error: gave up on ${TAB}: its turn ended on unnamed after 1 retry`]);
    }
  });
});

const NOTE_FILE = join(TEAM_HOME, 'handover', 'alpha', 'alpha.cut-off.json');
const OPEN_CALL = transcript([promptLine('2030-01-08T09:59:00Z'), replyLine({ at: '2030-01-08T09:59:10Z', usage: {}, tools: [{ id: 'call-1', name: 'Bash' }] })]);

async function noteOf(kit: CliHarness): Promise<CutOffNote | undefined> {
  const text = await kit.files.read(NOTE_FILE);
  return text === undefined ? undefined : parseCutOffNote(text, new Set(['Bash']));
}

describe('hook restore-track: the cut-off note (T8061)', () => {
  it('notes a failed turn beside the handover: its class, its open call, the refresh phase and the tasks in progress', async () => {
    const kit = new CliHarness();
    const added = await kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    const started = await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
    assert.equal(started.code, EXIT.ok, started.stderr.join('\n'));
    await kit.files.write(TRANSCRIPT, OPEN_CALL);
    await track(kit, payload('StopFailure', { error: 'server_error' }));
    assert.deepEqual(await noteOf(kit), {
      hostSession: CLAUDE_SESSION,
      at: kit.clock.now(),
      failure: 'transient',
      retries: 0,
      turn: { state: 'call-open', tool: 'Bash' },
      phase: 'none',
      tasks: ['T1'],
    });
  });

  it('keeps the open call of the first turn when its retry fails before any call, and counts the retry', async () => {
    const kit = new CliHarness();
    await kit.files.write(TRANSCRIPT, OPEN_CALL);
    await retriedTab(kit, 'server_error', 1);
    await kit.files.write(TRANSCRIPT, transcript([promptLine('2030-01-08T10:01:00Z')]));
    await track(kit, payload('StopFailure', { error: 'overloaded' }));
    const note = await noteOf(kit);
    assert.deepEqual([note?.turn, note?.retries], [{ state: 'call-open', tool: 'Bash' }, 1]);
  });

  it('removes the note at the next good turn end, after a start that dropped the error too', async () => {
    const kit = new CliHarness();
    await track(kit, payload('StopFailure', { error: 'server_error' }));
    const failed = await entryOf(kit);
    assert.ok(failed !== undefined && (await noteOf(kit)) !== undefined, 'the failed turn is recorded and noted');
    await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write({ ...failed, restoredAt: kit.clock.now() });
    await track(kit, payload('SessionStart', { source: 'resume' }));
    assert.equal((await entryOf(kit))?.apiError, undefined, 'a start after a restore drops the error');
    assert.notEqual(await noteOf(kit), undefined, 'a start keeps the note');
    await track(kit, payload('Stop', { stop_hook_active: false }));
    assert.equal(await kit.files.read(NOTE_FILE), undefined);
  });

  it("leaves another conversation's note alone at a good turn end", async () => {
    const kit = new CliHarness();
    await track(kit, payload('StopFailure', { error: 'server_error' }));
    const note = await noteOf(kit);
    assert.ok(note !== undefined);
    const other = formatCutOffNote({ ...note, hostSession: tabId(1) });
    await kit.files.write(NOTE_FILE, other);
    await track(kit, payload('Stop', { stop_hook_active: false }));
    assert.equal(await kit.files.read(NOTE_FILE), other);
  });

  it('writes no note for a tab of no team session', async () => {
    const kit = new CliHarness();
    await track(kit, payload('StopFailure', { error: 'server_error' }), { CLAUDE_PROJECT_DIR: APP, CLAUDE_CODE_ENTRYPOINT: 'cli' });
    assert.equal((await entryOf(kit))?.state, 'error');
    assert.deepEqual(kit.files.paths().filter((path) => path.endsWith('.cut-off.json')), []);
  });

  it('reads the turn as unknown when the transcript cannot be read, and fails neither the hook nor the entry when the note cannot be written', async () => {
    const kit = new CliHarness();
    const failing = async (files: Files): Promise<void> => {
      const result = await kit.run(['hook', 'restore-track'], { stdin: payload('StopFailure', { error: 'server_error' }), env: LAUNCHED, files });
      assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
      assert.equal((await entryOf(kit))?.state, 'error');
    };
    await failing(new FaultyFiles(kit.files).fail('write', NOTE_FILE, systemError('EACCES')));
    assert.equal(await noteOf(kit), undefined);
    await failing(new FaultyFiles(kit.files).fail('readTail', TRANSCRIPT, systemError('EACCES')));
    assert.deepEqual((await noteOf(kit))?.turn, { state: 'call-open', tool: undefined });
  });
});

const PROBE_FILE = dayProbePath(KIT);

/** A day-start probe `tab` claimed just now, with no reply yet. */
async function probeClaimed(kit: CliHarness, tab: string): Promise<DayProbe> {
  const probe: DayProbe = { moment: kit.clock.now() - 2_000, tab, at: kit.clock.now(), releasedAt: undefined };
  await kit.files.write(PROBE_FILE, formatDayProbe(probe));
  return probe;
}

async function probeOf(kit: CliHarness): Promise<DayProbe | undefined> {
  const text = await kit.files.read(PROBE_FILE);
  return text === undefined ? undefined : parseDayProbe(text);
}

describe('hook restore-track: the day-start probe', () => {
  it("is released at the probe tab's first tool end, and logged", async () => {
    const kit = new CliHarness();
    await probeClaimed(kit, CLAUDE_SESSION);
    kit.clock.advance(12_000);
    await track(kit, payload('PostToolUse'));
    assert.equal((await probeOf(kit))?.releasedAt, kit.clock.now());
    const text = (await kit.files.read(restoreLogPath(KIT))) ?? '';
    assert.match(text, new RegExp(`day-probe: released, ${TAB.replace(/[()]/g, '\\$&')} ran a tool 12 s after the claim\\n$`));
  });

  it("stays out at another tab's or a helper's tool end, and is released by any tab's good turn end", async () => {
    const kit = new CliHarness();
    await probeClaimed(kit, tabId(1));
    kit.clock.advance(5_000);
    await track(kit, payload('PostToolUse'));
    await track(kit, payload('PostToolUse', { session_id: tabId(1), agent_id: 'helper-1' }));
    assert.equal((await probeOf(kit))?.releasedAt, undefined);
    await track(kit, payload('Stop'));
    assert.equal((await probeOf(kit))?.releasedAt, kit.clock.now());
  });
});

const HOOK_FILE = '/chat/hook';
const HOOK_URL = 'https://chat.example/x';
const PAGED_BY_FILE = "login: paged the owner through app's alerts.pageWebhookFile";

interface FailOptions {
  readonly env?: Env;
  readonly stdin?: string;
  readonly timeZone?: string;
}

/** A turn of the tab that ends on Login expired, its hook posting to `webhook`. */
async function failTurn(kit: CliHarness, webhook: ChatWebhook, { env = LAUNCHED, stdin = payload('StopFailure', { error: AUTH_FAILED }), timeZone = 'UTC' }: FailOptions = {}): Promise<void> {
  const result = await kit.run(['hook', 'restore-track'], { stdin, env, webhook, timeZone });
  assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []], 'a page never fails a turn');
}

/** The harness with app's alerts naming a page webhook file that holds the URL. */
async function pagedHarness(): Promise<CliHarness> {
  const kit = new CliHarness({ ...TEAM, alerts: { pageWebhookFile: HOOK_FILE } });
  await kit.files.write(HOOK_FILE, `\n${HOOK_URL}\n`);
  return kit;
}

describe("hook restore-track: the owner's page", () => {
  it("pages the owner once when a dozen tabs fail at once, through the URL the team's file holds", async () => {
    const kit = await pagedHarness();
    kit.sessionProcesses.add({ pid: CLI_PID, parentPid: 1, name: 'node', commandLine: 'node teamrig hook' });
    const webhook = new FakeWebhook();
    const tabs = Array.from({ length: 12 }, (_, index) => tabId(index + 1));
    // The clock moves while the tabs wait for the marker's lock: the claim is the first failure's.
    const start = kit.clock.now();
    await Promise.all(tabs.map(async (tab) => failTurn(kit, webhook, { stdin: payload('StopFailure', { session_id: tab, error: AUTH_FAILED }) })));
    assert.deepEqual(webhook.posts, [{ url: HOOK_URL, content: 'Claude Code login expired: app/alpha ended its turn on Login expired at 10:00 UTC. Run /login in any tab; teamrig holds the day-start wakes and retries the stuck tabs once the login works.' }]);
    assert.equal((await markerOf(kit))?.pagedAt, start);
    const lines = await loginLines(kit);
    assert.deepEqual([lines.filter((line) => line === PAGED_BY_FILE).length, lines.length], [1, 13]);
  });

  it('pages no more for a later failure of the same expiry, and anew for the next expiry', async () => {
    const kit = await pagedHarness();
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook);
    kit.clock.advance(MS_PER_HOUR);
    await failTurn(kit, webhook);
    assert.equal(webhook.posts.length, 1);
    kit.clock.advance(MS_PER_HOUR);
    await track(kit, payload('Stop'));
    kit.clock.advance(MS_PER_HOUR);
    await failTurn(kit, webhook);
    assert.equal(webhook.posts.length, 2, 'the login worked again in between');
  });

  it('logs a failed page and gives its claim back, so the next failure pages', async () => {
    const kit = await pagedHarness();
    await failTurn(kit, new FakeWebhook('the webhook answered HTTP 500'));
    assert.equal((await loginLines(kit)).at(-1), 'login: the page to the owner failed (the webhook answered HTTP 500); the next failure pages');
    assert.equal((await markerOf(kit))?.pagedAt, undefined);
    kit.clock.advance(MS_PER_HOUR);
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook);
    assert.equal(webhook.posts.length, 1);
    assert.equal((await loginLines(kit)).at(-1), PAGED_BY_FILE);
  });

  it('pages through the URL the environment variable alerts.pageWebhookEnv names holds', async () => {
    const kit = new CliHarness({ ...TEAM, alerts: { pageWebhookEnv: 'CHAT_PAGE_URL' } });
    const unset = new FakeWebhook();
    await failTurn(kit, unset);
    assert.deepEqual(unset.posts, []);
    assert.equal((await loginLines(kit)).at(-1), 'login: the page to the owner failed (alerts.pageWebhookEnv names CHAT_PAGE_URL, which is not set); the next failure pages');
    kit.clock.advance(MS_PER_HOUR);
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { env: { ...LAUNCHED, CHAT_PAGE_URL: 'https://chat.example/env' } });
    assert.deepEqual(webhook.posts.map((post) => post.url), ['https://chat.example/env']);
    assert.equal((await loginLines(kit)).at(-1), "login: paged the owner through app's alerts.pageWebhookEnv");
  });

  it("names neither the file's path nor a URL when the file is missing", async () => {
    const kit = new CliHarness({ ...TEAM, alerts: { pageWebhookFile: HOOK_FILE, pageWebhookEnv: 'CHAT_PAGE_URL' } });
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { env: { ...LAUNCHED, CHAT_PAGE_URL: 'https://chat.example/env' } });
    assert.deepEqual(webhook.posts, [], 'the file key wins over the environment key');
    const log = (await kit.files.read(restoreLogPath(KIT))) ?? '';
    assert.match(log, /login: the page to the owner failed \(the file alerts\.pageWebhookFile names is missing or empty\)/);
    assert.equal(log.includes(HOOK_FILE) || log.includes('chat.example'), false);
  });

  it("pages through the URL alerts.pageWebhookKey's key holds in a secrets file of many keys (T2426)", async () => {
    const kit = new CliHarness({ ...TEAM, alerts: { pageWebhookFile: HOOK_FILE, pageWebhookKey: 'PAGE_URL' } });
    const secrets = (value: string): string => ['apiVersion: v1', 'kind: Secret', 'stringData:', '  OTHER_URL: "https://chat.example/other"', `  PAGE_URL: ${value}`, ''].join('\r\n');
    await kit.files.write(HOOK_FILE, secrets(`"${HOOK_URL}"`));
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook);
    assert.deepEqual(webhook.posts.map((post) => post.url), [HOOK_URL]);
    assert.equal((await loginLines(kit)).at(-1), PAGED_BY_FILE);
    const log = (await kit.files.read(restoreLogPath(KIT))) ?? '';
    assert.equal(log.includes(HOOK_FILE) || log.includes('chat.example'), false);
  });

  it('names the problem, never a value, when the key is missing, empty or no https URL, and pages nothing (T2426)', async () => {
    const kit = new CliHarness({ ...TEAM, alerts: { pageWebhookFile: HOOK_FILE, pageWebhookKey: 'PAGE_URL' } });
    const webhook = new FakeWebhook();
    for (const [text, problem] of [
      ['OTHER_URL: "https://chat.example/other"\n', 'the file alerts.pageWebhookFile names has no PAGE_URL line, or its quote is not closed'],
      ['PAGE_URL: ""\n', 'the file alerts.pageWebhookFile names gives PAGE_URL no value'],
      ['PAGE_URL: "http://chat.example/x"\n', 'the webhook URL alerts.pageWebhookFile gives is not an https URL'],
    ] as const) {
      await kit.files.write(HOOK_FILE, text);
      await failTurn(kit, webhook);
      assert.equal((await loginLines(kit)).at(-1), `login: the page to the owner failed (${problem}); the next failure pages`);
      kit.clock.advance(MS_PER_HOUR);
    }
    assert.deepEqual(webhook.posts, []);
    const log = (await kit.files.read(restoreLogPath(KIT))) ?? '';
    assert.equal(log.includes('chat.example'), false);
  });

  it('pages no one through a first line or a variable that is no https URL', async () => {
    const kit = new CliHarness({ ...TEAM, alerts: { pageWebhookEnv: 'CHAT_PAGE_URL' } });
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { env: { ...LAUNCHED, CHAT_PAGE_URL: 'chat.example/env' } });
    assert.deepEqual(webhook.posts, []);
    assert.equal((await loginLines(kit)).at(-1), 'login: the page to the owner failed (the webhook URL alerts.pageWebhookEnv gives is not an https URL); the next failure pages');
  });

  it('pages no one for a tab of no team, and claims no page for it', async () => {
    const kit = await pagedHarness();
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { env: { CLAUDE_PROJECT_DIR: APP } });
    assert.deepEqual(webhook.posts, []);
    assert.equal((await markerOf(kit))?.pagedAt, undefined);
  });

  it("pages through a team above's key, with the time on the tab's own team clock", async () => {
    const kit = await treeHarness({ timeZone: 'UTC', alerts: { pageWebhookFile: HOOK_FILE } });
    await kit.files.write(HOOK_FILE, HOOK_URL);
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { env: { CLAUDE_PROJECT_DIR: APP, TEAMRIG_TEAM: 'ui', TEAMRIG_SESSION: 'pixel' }, timeZone: 'Asia/Jerusalem' });
    assert.deepEqual(webhook.posts.map((post) => post.content), ['Claude Code login expired: ui/pixel ended its turn on Login expired at 12:00 IST. Run /login in any tab; teamrig holds the day-start wakes and retries the stuck tabs once the login works.']);
    assert.equal((await loginLines(kit)).at(-1), PAGED_BY_FILE);
  });

  it('pages for a tab opened by hand, naming it by the session that read its inbox there (#820)', async () => {
    const kit = await pagedHarness();
    const read = await kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
    assert.equal(read.code, EXIT.ok, read.stderr.join('\n'));
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { env: { CLAUDE_PROJECT_DIR: APP } });
    assert.match(webhook.posts[0]?.content ?? '', /^Claude Code login expired: app\/lead ended its turn on Login expired/);
    assert.match((await loginLines(kit)).join('\n'), new RegExp(`app/lead \\(${CLAUDE_SESSION}\\)`), 'its login log line names it too');
    const entry = await entryOf(kit);
    assert.deepEqual([entry?.team, entry?.session], [undefined, undefined], 'its entry names no launch');
  });

  it('names a tab its launch gave no session as a tab of its team', async () => {
    const kit = await pagedHarness();
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { env: { CLAUDE_PROJECT_DIR: APP, TEAMRIG_TEAM: 'app' } });
    assert.match(webhook.posts[0]?.content ?? '', /^Claude Code login expired: a tab of team app ended its turn/);
  });

  it('pages for a turn whose failure only the transcript records', async () => {
    const kit = await pagedHarness();
    await kit.files.write(TRANSCRIPT, transcript([promptLine('2030-01-08T09:59:50Z'), apiErrorLine('2030-01-08T10:00:00Z', CLAUDE_SESSION)]));
    const webhook = new FakeWebhook();
    await failTurn(kit, webhook, { stdin: payload('StopFailure') });
    assert.equal(webhook.posts.length, 1);
  });
});

describe('hook restore-track: the launcher refresh', () => {
  const { check: CHECK } = restoreLaunchers(DEFAULT_KIT);
  const RECORD = launcherRecordPath(DEFAULT_KIT);
  const OLDER_TEXT = '// an older launcher\n';
  const OLDER_RECORD = `${JSON.stringify({ v: LAUNCHER_RECORD_FORMAT, version: '0.0.1', at: '2030-01-01T10:00:00.000Z' })}\n`;

  /** A kit launcher the harness's running client ships, at the client root its script sits in, which no start copies. */
  const BUILT_LAUNCHER = join(clientRootOf(quietHost('').self.script), KIT_LAUNCHER_FILE);

  /** The default kit home with old launchers; `seeded`, an intact current version and its kit launcher on PATH, as an install leaves it. */
  async function oldLauncherKit(config: JsonRecord = TEAM, seeded = true): Promise<CliHarness> {
    const kit = await new CliHarness(config).atDefaultHome();
    if (seeded) await seedKitHome(kit.files, DEFAULT_KIT, KIT_VERSION);
    await kit.files.write(CHECK.path, OLDER_TEXT);
    await kit.files.write(RECORD, OLDER_RECORD);
    return kit;
  }

  /**
   * Starts a session of `env` on `userPath`, a user PATH of no folders unless given; the PATH it leaves, whether a
   * launcher was written and what the start printed. `files` is what the CLI sees, `kit.files` unless given.
   */
  async function startOnEmptyPath(
    kit: CliHarness,
    env: Env,
    userPath = new FakeUserPath(),
    files: Files = kit.files,
  ): Promise<{ readonly path: readonly string[]; readonly launcher: boolean; readonly stdout: readonly string[] }> {
    const restore = quietRestore();
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env, restore: { ...restore, userPath }, platform: 'win32', files });
    assert.deepEqual([result.code, result.stderr], [0, []]);
    const shims = cliShims(kit.kitHome, 'win32');
    const written = await Promise.all(shims.map(async (shim) => (await kit.files.read(shim.path)) !== undefined));
    return { path: userPath.folders, launcher: written.some(Boolean), stdout: result.stdout };
  }

  it("writes its launchers and leaves the user's PATH alone at a start in a kit home that is not the default one", async () => {
    const kit = new CliHarness();
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    assert.deepEqual(await startOnEmptyPath(kit, LAUNCHED), { path: [], launcher: true, stdout: [] });
  });

  it("keeps the default kit home's block in the shell's start file at a start in another kit home", async () => {
    const kit = new CliHarness();
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    const profile = join(USER_HOME, '.profile');
    const text = `alias ll='ls -l'\n\n${shellBlock(cliLauncherFolder(DEFAULT_KIT))}\n`;
    await kit.files.write(profile, text);
    const userPath = systemUserPath('linux', async () => assert.fail('off Windows no program runs'), kit.files, USER_HOME);
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, restore: { ...quietRestore(), userPath } });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
    assert.equal(kit.files.get(profile), text);
  });

  it('adds one PATH entry for all teams of the default kit home: a start of a second team finds it there', async () => {
    const kit = await oldLauncherKit();
    await kit.files.write(teamConfigFile(DEFAULT_KIT, 'site'), formatConfig(TEAM));
    const userPath = new FakeUserPath();
    assert.deepEqual((await startOnEmptyPath(kit, LAUNCHED, userPath)).path, [cliLauncherFolder(DEFAULT_KIT)]);
    await kit.files.write(RECORD, OLDER_RECORD);
    const second = await startOnEmptyPath(kit, { ...LAUNCHED, TEAMRIG_TEAM: 'site' }, userPath);
    assert.deepEqual([second.path, second.stdout], [[cliLauncherFolder(DEFAULT_KIT)], []]);
  });

  it('puts teamrig on the PATH at a start of a team that leaves cliOnPath on, and of no team (T5095)', async () => {
    for (const env of [LAUNCHED, { CLAUDE_PROJECT_DIR: APP }]) {
      const { path, launcher } = await startOnEmptyPath(await oldLauncherKit(), env);
      assert.deepEqual({ path, launcher }, { path: [cliLauncherFolder(DEFAULT_KIT)], launcher: true });
    }
  });

  it('writes teamrig.mjs from the intact current copy under the install lock, never from the running client, then puts it on the PATH (T5842)', async () => {
    const kit = await oldLauncherKit();
    kit.files.removeAll(cliLauncherPath(DEFAULT_KIT));
    await kit.files.write(BUILT_LAUNCHER, '// the running client’s launcher\n');
    const mark = new RecordingMark();
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, platform: 'win32', installMark: mark });
    assert.deepEqual([result.code, result.stderr], [0, []]);
    assert.equal(await kit.files.read(cliLauncherPath(DEFAULT_KIT)), SEEDED_LAUNCHER_TEXT);
    const log = (await kit.files.read(restoreLogPath(DEFAULT_KIT))) ?? '';
    assert.ok(log.includes(` kit: wrote the kit launcher ${cliLauncherPath(DEFAULT_KIT)} of teamrig ${KIT_VERSION}\n`), log);
    assert.ok(mark.log.length >= 2 && mark.log.every((line) => line.startsWith('lift ') || line.startsWith('set ')), mark.log.join('\n'));
  });

  it('keeps the folder off the PATH while no intact version is current, writes no record, and a later start adds it (T5842)', async () => {
    const kit = await oldLauncherKit(TEAM, false);
    const userPath = new FakeUserPath();
    assert.deepEqual(await startOnEmptyPath(kit, LAUNCHED, userPath), { path: [], launcher: false, stdout: [] });
    const log = (await kit.files.read(restoreLogPath(DEFAULT_KIT))) ?? '';
    assert.ok(log.includes(`FAILED reading what is out of date: the kit launcher ${cliLauncherPath(DEFAULT_KIT)} is not written yet`), log);
    assert.ok(log.includes(' kit: the kit launcher is not written: no teamrig version is current'), log);
    assert.equal(await kit.files.read(RECORD), OLDER_RECORD, 'the next session start tries again');
    await seedKitHome(kit.files, DEFAULT_KIT, KIT_VERSION);
    assert.deepEqual((await startOnEmptyPath(kit, LAUNCHED, userPath)).path, [cliLauncherFolder(DEFAULT_KIT)]);
  });

  it('keeps the folder off the PATH when the kit launcher cannot be read (T5842)', async () => {
    const kit = await oldLauncherKit();
    const files = new FaultyFiles(kit.files).fail('read', cliLauncherPath(DEFAULT_KIT), systemError('EACCES'));
    assert.deepEqual((await startOnEmptyPath(kit, LAUNCHED, new FakeUserPath(), files)).path, []);
    assert.equal(await kit.files.read(RECORD), OLDER_RECORD);
  });

  it('says once, to the person and the model, that the start put teamrig on the PATH; a later start says nothing (T5095)', async () => {
    const kit = await oldLauncherKit();
    const userPath = new FakeUserPath();
    const first = await startOnEmptyPath(kit, LAUNCHED, userPath);
    const note = cliOnPathNote(cliLauncherFolder(DEFAULT_KIT), userPath.where);
    assert.equal(first.stdout.length, 1, first.stdout.join('\n'));
    const reply: unknown = JSON.parse(first.stdout[0] ?? '');
    assert.ok(JSON.stringify(reply).includes(JSON.stringify(note).slice(1, -1)), first.stdout[0]);
    await kit.files.write(RECORD, OLDER_RECORD);
    const later = await startOnEmptyPath(kit, LAUNCHED, userPath);
    assert.deepEqual([later.path, later.stdout], [[cliLauncherFolder(DEFAULT_KIT)], []]);
  });

  it('writes no launcher and no PATH entry at a start of a team that turns cliOnPath off, or whose config cannot be read (T5095)', async () => {
    const off = await oldLauncherKit({ ...TEAM, cliOnPath: { enabled: false } });
    assert.deepEqual(await startOnEmptyPath(off, LAUNCHED), { path: [], launcher: false, stdout: [] });
    assert.equal(await off.files.read(CHECK.path), RESTORE_CHECK_LAUNCHER_SCRIPT, 'the other launchers are still refreshed');
    const broken = await new CliHarness('{ not json').atDefaultHome();
    await broken.files.write(RECORD, OLDER_RECORD);
    assert.deepEqual(await startOnEmptyPath(broken, LAUNCHED), { path: [], launcher: false, stdout: [] });
  });

  it('rewrites an old launcher at the first session start after a version change, logs it and records the version', async () => {
    const kit = await oldLauncherKit();
    await track(kit, payload('SessionStart', { source: 'startup' }));
    assert.equal(await kit.files.read(CHECK.path), RESTORE_CHECK_LAUNCHER_SCRIPT);
    const log = (await kit.files.read(restoreLogPath(DEFAULT_KIT))) ?? '';
    assert.ok(log.includes(` launchers: 0.0.1 -> ${KIT_VERSION}: WRITE ${CHECK.path}\n`), log);
    assert.ok((await kit.files.read(RECORD))?.includes(`"version": "${KIT_VERSION}"`));
    assert.equal((await entryOf(kit))?.state, 'ready', 'the entry is recorded beside the refresh');
  });

  it('refreshes nothing at a prompt or at the start a compaction makes', async () => {
    const kit = await oldLauncherKit();
    await track(kit, payload('UserPromptSubmit'));
    await track(kit, payload('SessionStart', { source: 'compact' }));
    assert.deepEqual([await kit.files.read(CHECK.path), await kit.files.read(RECORD)], [OLDER_TEXT, OLDER_RECORD]);
  });

  it('leaves the refresh to another start holding its lock, and still records the session', async () => {
    const kit = await oldLauncherKit();
    await holdFileLock(kit, `${RECORD}.lock`);
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, [], []]);
    assert.deepEqual([await kit.files.read(CHECK.path), await kit.files.read(RECORD)], [OLDER_TEXT, OLDER_RECORD]);
    assert.equal((await entryOf(kit))?.state, 'ready');
  });
});

describe('hook restore-track: the kit self-install (T5278)', () => {
  const PLUGIN_ROOT = '/plugins/teamrig';
  const SELF = { node: '/usr/bin/node', script: join(PLUGIN_ROOT, 'dist', 'cli', 'main.js'), execArgv: [] };
  const SELF_INSTALL = { command: SELF.node, args: [SELF.script, ...KIT_SELF_INSTALL_ARGS], cwd: '/usr/bin', env: { TEAMRIG_HOME: KIT, ...LAUNCHED } };

  /** Runs the hidden `kit self-install` a start asked for, as the host would once the hook returned. */
  async function selfInstallChild(kit: CliHarness, tree: MemoryKitTree, installMark: RecordingMark, processes: FakeProcesses): Promise<CliResult> {
    return kit.run([...KIT_SELF_INSTALL_ARGS], { env: LAUNCHED, self: SELF, kitTree: tree, installMark, processes });
  }

  /** A session start, then the self-install child it started hidden, if it started one. */
  async function startFrom(kit: CliHarness, tree: MemoryKitTree, source = 'startup', installMark = new RecordingMark(), processes = new FakeProcesses()): Promise<CliResult> {
    const before = processes.hidden.length;
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source }), env: LAUNCHED, self: SELF, kitTree: tree, installMark, processes });
    assert.deepEqual([result.code, result.stderr], [0, []]);
    if (processes.hidden.slice(before).some((request) => request.args.includes(KIT_SELF_INSTALL_ARGS[1]))) {
      await selfInstallChild(kit, tree, installMark, processes);
    }
    return result;
  }

  const logOf = async (kit: CliHarness): Promise<string> => (await kit.files.read(restoreLogPath(KIT))) ?? '';

  const MARKED = kitMarkedPaths(KIT)
    .map((marked) => marked.path)
    .join(' ');

  it("lifts the install's read-only mark once for the copy and the kit launcher it moves, then sets it again (T5828, T5842)", async () => {
    const kit = new CliHarness();
    const mark = new RecordingMark();
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await startFrom(kit, new MemoryKitTree(kit.files), 'startup', mark);
    assert.deepEqual(mark.log, [`lift ${MARKED}`, `set ${MARKED}`]);
    assert.equal(await kit.files.read(kitCurrentPath(KIT)), `${KIT_VERSION}\n`);
    assert.equal(await kit.files.read(cliLauncherPath(KIT)), kitReleaseLauncher(KIT_VERSION));
  });

  it('seeds the launcher speed cache in the self-install, while its lock holds the mark lifted (T7214)', async () => {
    const kit = new CliHarness();
    const launcherFiles = installLauncherKit(new MemoryLauncherFiles(), KIT, KIT_VERSION);
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    const result = await kit.run([...KIT_SELF_INSTALL_ARGS], { env: LAUNCHED, self: SELF, kitTree: new MemoryKitTree(kit.files), installMark: new RecordingMark(), processes: new FakeProcesses(), launcherFiles });
    assert.equal(result.code, 0, result.stdout.join('\n'));
    assert.equal(await kit.files.read(kitCurrentPath(KIT)), `${KIT_VERSION}\n`);
    assert.ok(parseVerified(launcherFiles.text(join(kitVersionFolder(KIT, KIT_VERSION), VERIFIED_NAME))));
  });

  it('takes no lock and lifts no mark at a start that finds the version and its launcher current', async () => {
    const kit = new CliHarness();
    const mark = new RecordingMark();
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await startFrom(kit, new MemoryKitTree(kit.files), 'startup', mark);
    mark.log.length = 0;
    await startFrom(kit, new MemoryKitTree(kit.files), 'startup', mark);
    assert.deepEqual(mark.log, []);
  });

  it('logs a mark it could not set again, and the start and its install still go through', async () => {
    const kit = new CliHarness();
    const mark = new RecordingMark();
    mark.failSet = true;
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await startFrom(kit, new MemoryKitTree(kit.files), 'startup', mark);
    assert.equal(await kit.files.read(kitCurrentPath(KIT)), `${KIT_VERSION}\n`);
    assert.ok(((await kit.files.read(restoreLogPath(KIT))) ?? '').includes(' set refused; the next session start sets it again\n'));
  });

  it('copies the running plugin into versions/<v>, names it current and logs it', async () => {
    const kit = new CliHarness();
    const tree = new MemoryKitTree(kit.files);
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await startFrom(kit, tree);
    assert.equal(await kit.files.read(kitCurrentPath(KIT)), `${KIT_VERSION}\n`);
    assert.equal(await kit.files.read(join(kitVersionFolder(KIT, KIT_VERSION), 'dist', 'cli', 'main.js')), kitReleaseMain(KIT_VERSION));
    const log = await logOf(kit);
    assert.ok(log.includes(` kit: copying ${KIT_VERSION}\n`), log);
    assert.ok(log.indexOf(` kit: copying ${KIT_VERSION}\n`) < log.indexOf(` kit: none -> ${KIT_VERSION}: current\n`), log);
    assert.equal((await entryOf(kit))?.state, 'ready', 'the entry is recorded beside the install');
  });

  it("copies nothing in the start's hook: it starts kit self-install hidden, from node's folder (#3399)", async () => {
    const kit = new CliHarness();
    const tree = new MemoryKitTree(kit.files);
    const processes = new FakeProcesses();
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, self: SELF, kitTree: tree, processes });
    assert.deepEqual([result.code, result.stderr, tree.copies, await kit.files.read(kitCurrentPath(KIT))], [0, [], [], undefined]);
    assert.deepEqual(processes.hidden, [SELF_INSTALL]);
    assert.equal((await entryOf(kit))?.state, 'ready', 'the start goes on while the copy runs');
  });

  it('logs a self-install that did not start, naming why, and the start goes on', async () => {
    const outcomes: ReadonlyArray<readonly [StartOutcome, string]> = [
      [{ kind: 'failed', error: 'EPERM: spawn' }, 'EPERM: spawn'],
      [{ kind: 'missing' }, 'node was not found'],
    ];
    for (const [outcome, why] of outcomes) {
      const kit = new CliHarness();
      await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
      // The hook alone: a self-install that never started runs no child, so startFrom would copy where none ran.
      const processes = new FakeProcesses().onStart(SELF.node, outcome);
      const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, self: SELF, kitTree: new MemoryKitTree(kit.files), processes });
      assert.deepEqual([result.code, result.stderr, processes.hidden], [0, [], [SELF_INSTALL]]);
      const log = await logOf(kit);
      assert.ok(log.includes(` kit: failed: the copy of ${KIT_VERSION} did not start: ${why}\n`), log);
      assert.equal(await kit.files.read(kitCurrentPath(KIT)), undefined);
    }
  });

  it('logs a self-install read that failed as kit: failed, and the start goes on', async () => {
    const kit = new CliHarness();
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    const files = new FaultyFiles(kit.files).fail('read', join(PLUGIN_ROOT, CLIENT_MANIFEST), systemError('EACCES'));
    const processes = new FakeProcesses();
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, self: SELF, kitTree: new MemoryKitTree(kit.files), processes, files });
    assert.deepEqual([result.code, result.stderr, processes.hidden], [0, [], []]);
    assert.ok((await logOf(kit)).includes(' kit: failed: EACCES: simulated\n'), await logOf(kit));
  });

  it('logs a copy started again over one a killed process left partway, then its outcome', async () => {
    const kit = new CliHarness();
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await kit.files.write(join(`${kitVersionFolder(KIT, KIT_VERSION)}.partial`, 'dist', 'cli', 'main.js'), 'half\n');
    await startFrom(kit, new MemoryKitTree(kit.files));
    const log = await logOf(kit);
    assert.ok(log.includes(` kit: copying ${KIT_VERSION} again: a stopped copy (versions/${KIT_VERSION}.partial) was left\n`), log);
    assert.ok(log.includes(` kit: none -> ${KIT_VERSION}: current\n`), log);
  });

  it('fails a refused self-install, logging why, and leaves current alone', async () => {
    const kit = new CliHarness();
    const tree = new MemoryKitTree(kit.files);
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await kit.files.write(SELF.script, 'hot patch\n');
    const result = await selfInstallChild(kit, tree, new RecordingMark(), new FakeProcesses());
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout.join('\n'), new RegExp(`^FAILED kit self-install of ${KIT_VERSION.replaceAll('.', '\\.')}: refused$`));
    assert.match(await logOf(kit), / kit: refused: the copy of .* is not whole/);
    assert.equal(await kit.files.read(kitCurrentPath(KIT)), undefined);
  });

  it('copies nothing at the start a compaction makes, or from a plugin with no integrity list', async () => {
    const kit = new CliHarness();
    const tree = new MemoryKitTree(kit.files);
    const processes = new FakeProcesses();
    await kit.files.write(SELF.script, kitReleaseMain(KIT_VERSION));
    await startFrom(kit, tree, 'startup', new RecordingMark(), processes);
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await startFrom(kit, tree, 'compact', new RecordingMark(), processes);
    assert.deepEqual([tree.copies, await kit.files.read(kitCurrentPath(KIT)), processes.hidden], [[], undefined, []]);
  });

  it('says at each start after the copy, to the person and the model, that a pinned install left a newer version unused', async () => {
    const kit = new CliHarness();
    const tree = new MemoryKitTree(kit.files);
    const older = '0.1.0';
    await writeKitRelease(kit.files, '/plugins/older', older);
    await installKitVersion({ files: kit.files, tree, kitHome: KIT, from: '/plugins/older', version: older, source: { kind: 'claude-code-plugin' }, lock: new InlineMutex() });
    await useKitVersion({ files: kit.files, kitHome: KIT, lock: new InlineMutex() }, { kind: 'version', version: older });
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    assert.deepEqual((await startFrom(kit, tree)).stdout, [], 'the start that copies leaves the outcome to the hidden copy, which logs it');
    assert.ok((await logOf(kit)).includes(` kit: ${KIT_VERSION} kept; current pinned at ${older}\n`));
    for (let start = 0; start < 2; start += 1) {
      const { stdout } = await startFrom(kit, tree);
      assert.equal(stdout.length, 1, stdout.join('\n'));
      assert.ok((stdout[0] ?? '').includes(`teamrig pinned at ${older}; ${KIT_VERSION} is installed`), stdout[0]);
    }
    assert.equal(await kit.files.read(kitCurrentPath(KIT)), `${older}\n`);
  });
});

describe('hook restore-track: the old-version sweep (T5813)', () => {
  const PLUGIN_ROOT = '/plugins/teamrig';
  const SELF = { node: '/usr/bin/node', script: join(PLUGIN_ROOT, 'dist', 'cli', 'main.js'), execArgv: [] };
  const SWEEP = { command: SELF.node, args: [SELF.script, 'kit', 'sweep', '--yes'], cwd: '/usr/bin', env: { TEAMRIG_HOME: KIT, ...LAUNCHED } };

  const SELF_INSTALL = { command: SELF.node, args: [SELF.script, ...KIT_SELF_INSTALL_ARGS], cwd: '/usr/bin', env: { TEAMRIG_HOME: KIT, ...LAUNCHED } };

  async function hookRun(kit: CliHarness, processes: FakeProcesses, stdin: string): Promise<void> {
    const result = await kit.run(['hook', 'restore-track'], { stdin, env: LAUNCHED, self: SELF, kitTree: new MemoryKitTree(kit.files), processes });
    assert.deepEqual([result.code, result.stderr], [0, []]);
  }

  /** A first start, then the hidden `kit self-install` it started, whose install makes this version current. */
  async function firstStart(kit: CliHarness, processes: FakeProcesses): Promise<void> {
    await writeKitRelease(kit.files, PLUGIN_ROOT, KIT_VERSION);
    await hookRun(kit, processes, payload('SessionStart', { source: 'startup' }));
    const child = await kit.run([...KIT_SELF_INSTALL_ARGS], { env: LAUNCHED, self: SELF, kitTree: new MemoryKitTree(kit.files), processes });
    assert.deepEqual([child.code, child.stdout], [0, [`DONE kit self-install of ${KIT_VERSION}: installed`]]);
  }

  it('starts the sweep hidden from the self-install whose install made this version current', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await firstStart(kit, processes);
    assert.deepEqual(processes.hidden, [SELF_INSTALL, SWEEP]);
    assert.equal(await kit.files.read(oldKitSweepStampPath(KIT)), `${kit.clock.now()}\n`);
  });

  it("starts the self-install and the sweep from node's folder, never inside the kit home, so the kit home can be removed while they run", async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await firstStart(kit, processes);
    const cwds = processes.hidden.map((request) => request.cwd);
    assert.deepEqual(cwds, ['/usr/bin', '/usr/bin']);
    assert.ok(cwds.every((cwd) => cwd !== KIT && !cwd.startsWith(`${KIT}/`)), 'a working folder inside the kit home pins it on Windows');
  });

  it('starts it again at a prompt or a turn end only once 10 minutes passed, and never at a tool call', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    await hookRun(kit, processes, payload('UserPromptSubmit', { prompt: 'ship T1' }));
    await hookRun(kit, processes, payload('Stop'));
    assert.equal(processes.hidden.length, 1, 'the first prompt swept; the turn end within 10 minutes did not');
    kit.clock.advance(OLD_KIT_SWEEP_EVERY_MS);
    await hookRun(kit, processes, payload('PostToolUse', { tool_name: 'Bash' }));
    assert.equal(processes.hidden.length, 1, 'a tool call never sweeps');
    await hookRun(kit, processes, payload('Stop'));
    assert.deepEqual(processes.hidden, [SWEEP, SWEEP]);
  });

  it('starts none and takes no claim in an older version, so it never holds back the current one', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await seedKitHome(kit.files, KIT, '999.0.0');
    await hookRun(kit, processes, payload('UserPromptSubmit', { prompt: 'ship T1' }));
    assert.deepEqual([processes.hidden, await kit.files.read(oldKitSweepStampPath(KIT))], [[], undefined]);
  });

  it('lets the turn go on, starting no sweep, when its claim cannot be written', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    const files = new FaultyFiles(kit.files).fail('write', oldKitSweepStampPath(KIT), systemError('EACCES'));
    const result = await kit.run(['hook', 'restore-track'], {
      stdin: payload('UserPromptSubmit', { prompt: 'ship T1' }),
      env: LAUNCHED,
      self: SELF,
      kitTree: new MemoryKitTree(kit.files),
      processes,
      files,
    });
    assert.deepEqual([result.code, result.stdout, result.stderr, processes.hidden], [0, [], [], []]);
  });
});

describe('hook restore-track: the auto-install (T6180)', () => {
  const PLUGIN_ROOT = '/plugins/teamrig';
  const SELF = { node: '/usr/bin/node', script: join(PLUGIN_ROOT, 'dist', 'cli', 'main.js'), execArgv: [] };
  const AUTO = { command: SELF.node, args: [SELF.script, 'kit', 'auto-install'], cwd: '/usr/bin', env: { TEAMRIG_HOME: KIT, ...LAUNCHED } };

  async function start(kit: CliHarness, processes: FakeProcesses): Promise<CliResult> {
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, self: SELF, kitTree: new MemoryKitTree(kit.files), processes });
    assert.deepEqual([result.code, result.stderr], [0, []]);
    return result;
  }

  it('starts no check while auto-update is off', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    await start(kit, processes);
    assert.ok(processes.hidden.every((request) => !request.args.includes('auto-install')));
    assert.equal(await kit.files.read(kitAutoInstallPath(KIT)), undefined);
  });

  it('starts kit auto-install hidden once in 6 hours when it is on, and tells of a release it installed once', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    await kit.files.write(kitAutoUpdatePath(KIT), JSON.stringify({ v: 1, on: true, channel: 'stable' }));
    await start(kit, processes);
    await start(kit, processes);
    assert.deepEqual(processes.hidden.filter((request) => request.args.includes('auto-install')), [AUTO]);
    await recordKitAutoInstalled(kit.files, KIT, { version: '999.0.0', previous: KIT_VERSION });
    kit.clock.advance(KIT_AUTO_INSTALL_EVERY_MS);
    const told = await start(kit, processes);
    assert.ok(told.stdout.join('\n').includes(`INSTALLED teamrig 999.0.0 automatically (teamrig kit auto-update is on); to go back: teamrig kit use ${KIT_VERSION}`), told.stdout.join('\n'));
    assert.equal(processes.hidden.filter((request) => request.args.includes('auto-install')).length, 2);
    const again = await start(kit, processes);
    assert.ok(!again.stdout.join('\n').includes('INSTALLED'), again.stdout.join('\n'));
  });

  it("shows the channel the team suggests once while auto-update is off, and again only for another channel", async () => {
    const HINT = 'NOTE team app suggests teamrig kit auto-update on the preview channel: a session start then installs each verified release by itself; to turn it on, type: teamrig kit auto-update on --channel preview --yes';
    const hinted = (result: CliResult): number => result.stdout.join('\n').split('suggests teamrig kit auto-update').length - 1;
    const processes = new FakeProcesses();
    const kit = new CliHarness({ ...TEAM, autoUpdate: { suggestedChannel: 'preview' } });
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    const first = await start(kit, processes);
    assert.ok(first.stdout.join('\n').includes(HINT), first.stdout.join('\n'));
    assert.equal(hinted(await start(kit, processes)), 0);
    const stable = new CliHarness({ ...TEAM, autoUpdate: { suggestedChannel: 'stable' } });
    await seedKitHome(stable.files, KIT, KIT_VERSION);
    await stable.files.write(kitAutoInstallPath(KIT), (await kit.files.read(kitAutoInstallPath(KIT))) ?? '');
    assert.ok(hinted(await start(stable, processes)) > 0);
    assert.ok(processes.hidden.every((request) => !request.args.includes('auto-install')), 'a hint never starts a check');
  });

  it('shows no suggestion once the person turned auto-update on, nor for a team that suggests none', async () => {
    const processes = new FakeProcesses();
    const on = new CliHarness({ ...TEAM, autoUpdate: { suggestedChannel: 'preview' } });
    await seedKitHome(on.files, KIT, KIT_VERSION);
    await on.files.write(kitAutoUpdatePath(KIT), JSON.stringify({ v: 1, on: true, channel: 'stable' }));
    assert.ok(!(await start(on, processes)).stdout.join('\n').includes('suggests'));
    const none = new CliHarness();
    await seedKitHome(none.files, KIT, KIT_VERSION);
    assert.ok(!(await start(none, processes)).stdout.join('\n').includes('suggests'));
  });

  it("shows no suggestion, failing nothing, when the team's config cannot be read", async () => {
    const kit = new CliHarness({ ...TEAM, autoUpdate: { suggestedChannel: 'preview' } });
    await seedKitHome(kit.files, KIT, KIT_VERSION);
    const files = new FaultyFiles(kit.files).fail('read', CONFIG_PATH, systemError('EACCES'));
    const result = await kit.run(['hook', 'restore-track'], { stdin: payload('SessionStart', { source: 'startup' }), env: LAUNCHED, self: SELF, kitTree: new MemoryKitTree(kit.files), processes: new FakeProcesses(), files });
    assert.deepEqual([result.code, result.stderr], [0, []]);
    assert.ok(!result.stdout.join('\n').includes('suggests'), result.stdout.join('\n'));
  });
});
