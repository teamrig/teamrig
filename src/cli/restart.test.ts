import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { EffortLevel } from '../config/types.ts';
import { isRecord, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import { decodePrompt, refreshPrompt } from '../open/prompt.ts';
import type { ProcessInfo } from '../open/session-processes.ts';
import { askFileOf } from '../mod/clear-hand.ts';
import { ClearAsks, clearAskDir } from '../refresh/clear-asks.ts';
import { RefreshStore } from '../refresh/store.ts';
import { RestoreRegistry, restoreSessionsDir } from '../restore/registry.ts';
import { APP, AUTO_RESTART_TEAM, CLAUDE_SESSION, CliHarness, HIDING_HOSTS, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { WakeAsks } from '../wake/asks.ts';
import { FakeProcesses, NO_POWERSHELL } from '../testing/fake-processes.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { NO_FILE_ROUTES_HOST } from '../testing/host.ts';
import { EXIT } from './runtime.ts';

const AT = '2030-01-08T09:59:59.000Z';
const TRANSCRIPT = join('/', 'u', '.claude', 'projects', 'app', 'session.jsonl');
const INBOX = join(TEAM_HOME, 'state', 'inbox', 'alpha.md');
const RESTART_LOG = join(TEAM_HOME, 'state', 'refresh', 'restarts.jsonl');
const CLAUDE: ProcessInfo = { pid: 4100, parentPid: 4000, name: 'claude.exe', commandLine: 'claude' };
const SHELL: ProcessInfo = { pid: 4000, parentPid: 1, name: 'powershell.exe', commandLine: 'powershell -NoExit -Command claude --resume x' };
const RESTART_ALPHA = ['restart', 'alpha', '--team', 'app', '--at', AT, '--project', APP];

/** A team whose session alpha wrote its handover and asked for its restart, with its Claude Code running. */
async function armed(supervised: boolean, config: JsonRecord = AUTO_RESTART_TEAM, effort: EffortLevel | null = null, session = 'alpha'): Promise<{ kit: CliHarness; store: RefreshStore; processes: FakeSessionProcesses }> {
  const kit = new CliHarness(config);
  // A finished turn: the restart waits while one still runs.
  await kit.files.write(TRANSCRIPT, '{"type":"user"}\n{"type":"system","subtype":"turn_duration"}\n');
  const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
  await store.setState(session, { phase: 'ready', task: 'T3', at: AT, tokens: null, noticed: true, transcript: null, claudePid: null });
  await store.setRestart(session, { phase: 'pending', at: AT, pid: CLAUDE.pid, hostSession: CLAUDE_SESSION, transcript: TRANSCRIPT, cwd: APP, supervised, effort });
  return { kit, store, processes: new FakeSessionProcesses().add(SHELL).add(CLAUDE) };
}

describe('teamrig restart', () => {
  it('ends a session under launch after the delay, leaving launch to start it again', async () => {
    const { kit, store, processes } = await armed(true);
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32' });
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['RESTARTED app-alpha in the same tab'], stderr: [] });
    assert.deepEqual(processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
    assert.equal((await store.restart('alpha'))?.phase, 'ending');
    assert.equal(kit.files.get(INBOX), undefined);
  });

  it("leaves the session to its tab when the tab's mod claims the ask, writing no inbox line", async () => {
    const { kit, store, processes } = await armed(true);
    const asks = new ClearAsks(kit.files, clearAskDir(KIT));
    let posted: unknown;
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      const text = kit.files.get(askFileOf(clearAskDir(KIT), CLAUDE_SESSION) ?? '');
      posted = text === undefined ? posted : JSON.parse(text);
      if ((await asks.ask(CLAUDE_SESSION)) !== undefined && (await asks.claim(CLAUDE_SESSION))) {
        await store.clearRestart('alpha');
        // The /clear's new session: its SessionStart clear hook takes the refresh.
        await store.setState('alpha', { phase: 'refreshed', task: 'T3', at: AT });
      }
    };
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', sleep });
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['CLEARED app-alpha: its tab ran /clear'], stderr: [] });
    assert.deepEqual(isRecord(posted) ? posted['hold'] : undefined, { countdownMs: 20_000, afterActivityMs: 1_800_000 }, "the team's default hold, for the tab's mod");
    assert.equal(isRecord(posted) ? posted['askEveryMs'] : undefined, 15_000, "the team's default quiet delay, for the tab's band");
    assert.deepEqual(processes.ends, []);
    assert.equal(await store.restart('alpha'), undefined);
    assert.equal(kit.files.get(INBOX), undefined);
  });

  it("ends a session that runs at another effort level than its config's, when the tab's mod claims the end ask (T2444)", async () => {
    const { kit, store, processes } = await armed(true, { ...AUTO_RESTART_TEAM, launch: { alpha: { effort: 'medium' } } }, 'xhigh');
    const asks = new ClearAsks(kit.files, clearAskDir(KIT));
    const modes: string[] = [];
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      const ask = await asks.ask(CLAUDE_SESSION);
      if (ask !== undefined && modes.length === 0) {
        modes.push(ask.mode);
        assert.equal(await asks.claimEnd(CLAUDE_SESSION), true);
      }
    };
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', sleep });
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['RESTARTED app-alpha in the same tab'], stderr: [] });
    assert.deepEqual(modes, ['end'], "the config's level, read by the command, differs from the running one");
    assert.deepEqual(processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
    assert.equal((await store.restart('alpha'))?.phase, 'ending', 'launch starts it again');
  });

  it('opens a new tab that launches the session, then closes the old tab', async () => {
    const { kit, store, processes } = await armed(false);
    const tabs = new FakeProcesses().onRun('powershell.exe', NO_POWERSHELL).onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, processes: tabs, platform: 'win32' });
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['RESTARTED app-alpha in a new tab'], stderr: [] });
    assert.deepEqual(tabs.keptFocus, ['wt.exe'], 'a restart never takes the focus (T2510)');
    const [tab] = tabs.started;
    assert.ok(tab);
    assert.deepEqual(tab.args.slice(0, 7), ['-w', '0', 'new-tab', '--title', '[app] alpha', '-d', APP]);
    assert.ok(tab.args.includes('launch'));
    const encoded = tab.args[tab.args.indexOf('--encoded-prompt') + 1] ?? '';
    assert.equal(decodePrompt(encoded), refreshPrompt('app', 'alpha', store.handoverPath('alpha')), 'the new session starts at its handover');
    assert.deepEqual(processes.ends, [{ pid: SHELL.pid, how: 'ask' }]);
    assert.equal(await store.restart('alpha'), undefined);
  });

  it("opens the new tab in the team's own Windows Terminal window when open.teamWindow is on (T1427)", async () => {
    const { kit, processes } = await armed(false, { ...AUTO_RESTART_TEAM, open: { teamWindow: true } });
    const tabs = new FakeProcesses().onRun('powershell.exe', NO_POWERSHELL).onStart('wt.exe', { kind: 'started', end: 'exited' });
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, processes: tabs, platform: 'win32' });
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['RESTARTED app-alpha in a new tab'], stderr: [] });
    assert.deepEqual(tabs.started[0]?.args.slice(0, 3), ['-w', 'teamrig-app', 'new-tab']);
  });

  it('tells the session in its inbox when no restart happened, and exits 1', async () => {
    const { kit, processes } = await armed(false);
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, processes: new FakeProcesses().onRun('powershell.exe', NO_POWERSHELL), platform: 'win32' });
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout[0] ?? '', /^FAILED the restart of app-alpha: no new tab opened/);
    assert.deepEqual(processes.ends, []);
    assert.match(kit.files.get(INBOX) ?? '', /^- 2030-01-08 10:00Z? teamrig: the automatic restart did not happen: no new tab opened .*; type \/clear for a fresh start\n$/);
  });

  describe('a session whose place is an outside terminal host', () => {
    const HOSTED: JsonRecord = { ...AUTO_RESTART_TEAM, ...HIDING_HOSTS, open: { terminalHost: 'term' } };
    const tabsOf = (): FakeProcesses => new FakeProcesses().onRun('powershell.exe', NO_POWERSHELL).onStart('wt.exe', { kind: 'started', end: 'exited' });

    it('ends nothing and opens no tab elsewhere when the restart needs a new pane, and tells the session what works', async () => {
      const { kit, processes } = await armed(false, HOSTED);
      const tabs = tabsOf();
      const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, processes: tabs, platform: 'win32' });
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual([processes.ends, tabs.started], [[], []]);
      assert.match(kit.files.get(INBOX) ?? '', /its place is the terminal host term, where a restart opens no new pane yet.*; type \/clear for a fresh start\n$/);
    });

    it('does so too while the record holds its pane, whatever the config names now, or does not read', async () => {
      const pane = { host: 'tiles', path: '/opt/tiles/host', pane: 'p-1', at: Date.parse(AT) };
      const records = [
        [JSON.stringify({ version: 1, sessions: { alpha: { pane } } }), /its place is the terminal host tiles,/],
        ['half a rec', /its place is a terminal host that is not known, as .* is not a record of host panes teamrig can read,/],
      ] as const;
      for (const [text, why] of records) {
        const { kit, processes } = await armed(false);
        await kit.files.write(join(TEAM_HOME, 'state', 'host-panes.json'), text);
        const tabs = tabsOf();
        const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, processes: tabs, platform: 'win32' });
        assert.match(result.stdout[0] ?? '', why);
        assert.deepEqual([processes.ends, tabs.started], [[], []]);
      }
    });

    it('starts it again in its own pane under launch, and opens a tab for one with a terminal of its own', async () => {
      const supervised = await armed(true, HOSTED);
      const same = await supervised.kit.run(RESTART_ALPHA, { sessionProcesses: supervised.processes, platform: 'win32' });
      assert.deepEqual(same.stdout, ['RESTARTED app-alpha in the same tab']);
      const own = await armed(false, { ...HOSTED, launch: { alpha: { terminal: 'windows-terminal' } } });
      const moved = await own.kit.run(RESTART_ALPHA, { sessionProcesses: own.processes, processes: tabsOf(), platform: 'win32' });
      assert.deepEqual(moved.stdout, ['RESTARTED app-alpha in a new tab']);
    });
  });

  it('tells the restarted session when refresh.endCommand failed', async () => {
    const { kit, processes } = await armed(true, { ...TEAM, refresh: { autoRestart: true, endCommand: ['node', 'end.cjs'] } });
    processes.onFeed('node', { kind: 'failed', error: 'exit code 1' });
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32' });
    assert.equal(result.code, EXIT.ok);
    assert.match(kit.files.get(INBOX) ?? '', /teamrig: you were restarted, but refresh\.endCommand failed \(exit code 1\)/);
  });

  it('runs refresh.endCommand without the credential variables delivery.passEnv does not name', async () => {
    const { kit, processes } = await armed(true, { ...TEAM, refresh: { autoRestart: true, endCommand: ['node', 'end.cjs'] }, delivery: { passEnv: ['NPM_TOKEN'] } });
    const env = { GH_TOKEN: 'not-a-real-credential', NPM_TOKEN: 'not-a-real-credential' };
    assert.equal((await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', env })).code, EXIT.ok);
    assert.deepEqual([processes.fed[0]?.env['GH_TOKEN'], processes.fed[0]?.env['NPM_TOKEN']], [undefined, 'not-a-real-credential']);
  });

  it('runs refresh.endCommand without the variables a pinned terminal host says hold its secret', async () => {
    const { kit, processes } = await armed(true, { ...TEAM, ...HIDING_HOSTS, refresh: { autoRestart: true, endCommand: ['node', 'end.cjs'] } });
    const env = { TERM_CHANNEL: 'not-a-real-secret', TERM: 'xterm' };
    assert.equal((await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', env })).code, EXIT.ok);
    assert.deepEqual([processes.fed[0]?.env['TERM_CHANNEL'], processes.fed[0]?.env['TERM']], [undefined, 'xterm']);
  });

  it("restarts the lead by default and cancels a member's restart, the default automatic restart being on for the lead only", async () => {
    const lead = await armed(true, TEAM, null, 'lead');
    const restarted = await lead.kit.run(['restart', 'lead', '--team', 'app', '--at', AT, '--project', APP], { sessionProcesses: lead.processes, platform: 'win32' });
    assert.deepEqual(restarted.stdout, ['RESTARTED app-lead in the same tab']);
    const member = await armed(true, TEAM);
    const cancelled = await member.kit.run(RESTART_ALPHA, { sessionProcesses: member.processes });
    assert.match(cancelled.stdout[0] ?? '', /^CANCELLED the restart of app-alpha: the automatic restart is off/);
  });

  it('cancels, clearing the request, when the automatic restart is off', async () => {
    const { kit, store, processes } = await armed(true, TEAM);
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes });
    assert.deepEqual(result.stdout, ['CANCELLED the restart of app-alpha: the automatic restart is off (refresh.autoRestart in the team config)']);
    assert.deepEqual(processes.ends, []);
    assert.equal(await store.restart('alpha'), undefined);
  });

  const outcomes: readonly { readonly name: string; readonly supervised: boolean; readonly config: JsonRecord; readonly kind: string; readonly why: RegExp | undefined }[] = [
    { name: 'a restart', supervised: true, config: AUTO_RESTART_TEAM, kind: 'restarted', why: undefined },
    { name: 'a restart that did not happen', supervised: false, config: AUTO_RESTART_TEAM, kind: 'failed', why: /^no new tab opened/ },
    { name: 'a restart while the automatic restart is off', supervised: true, config: TEAM, kind: 'cancelled', why: /^the automatic restart is off/ },
  ];
  for (const outcome of outcomes) {
    it(`logs ${outcome.name} to the restart log`, async () => {
      const { kit, processes } = await armed(outcome.supervised, outcome.config);
      await kit.run(RESTART_ALPHA, { sessionProcesses: processes, processes: new FakeProcesses().onRun('powershell.exe', NO_POWERSHELL), platform: 'win32' });
      const lines = (kit.files.get(RESTART_LOG) ?? '').split('\n').filter((line) => line !== '');
      assert.equal(lines.length, 1);
      const entry: unknown = JSON.parse(lines[0] ?? '');
      assert.ok(isRecord(entry));
      assert.equal(stringField(entry, 'session'), 'alpha');
      assert.equal(stringField(entry, 'at'), AT);
      assert.ok(Date.parse(stringField(entry, 'endedAt') ?? '') >= Date.parse(AT));
      const result = recordField(entry, 'result');
      assert.ok(result !== undefined);
      assert.equal(stringField(result, 'kind'), outcome.kind);
      if (outcome.why !== undefined) {
        assert.match(stringField(result, 'why') ?? '', outcome.why);
      }
    });
  }

  it('still restarts when the restart log cannot be written, and says so', async () => {
    const { kit, processes } = await armed(true);
    const files = new FaultyFiles(kit.files).fail('append', RESTART_LOG, systemError('EACCES', 'EACCES: permission denied'));
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', files });
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['RESTARTED app-alpha in the same tab'], stderr: ['WARN the restart log was not written: EACCES: permission denied'] });
    assert.deepEqual(processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
  });

  /** Runs the restart of `session` while its tab holds each ask for `why`, a helper that ends after 3 hours. */
  async function heldByHelper(session: string, config: JsonRecord, why: string): Promise<CliHarness> {
    const { kit, store, processes } = await armed(true, config, null, session);
    const asks = new ClearAsks(kit.files, clearAskDir(KIT));
    const since = kit.clock.now();
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      if ((await asks.ask(CLAUDE_SESSION)) === undefined) {
        return;
      }
      if (kit.clock.now() - since < 3 * 3_600_000) {
        await asks.hold(CLAUDE_SESSION, why, since);
      } else if (await asks.claim(CLAUDE_SESSION)) {
        await store.clearRestart(session);
        await store.setState(session, { phase: 'refreshed', task: 'T3', at: AT });
      }
    };
    const result = await kit.run(['restart', session, '--team', 'app', '--at', AT, '--project', APP], { sessionProcesses: processes, platform: 'win32', sleep });
    assert.deepEqual([result.code, result.stderr], [EXIT.ok, []]);
    return kit;
  }

  /** The lines of a session's inbox. */
  function inboxLines(kit: CliHarness, session: string): readonly string[] {
    return (kit.files.get(join(TEAM_HOME, 'state', 'inbox', `${session}.md`)) ?? '').split('\n').filter((line) => line !== '');
  }

  it("tells the session's own leader once that a helper holds its refresh past 2 hours, by default", async () => {
    const why = '1 agent of this session still live: Explore running "Find the band"';
    const led = { ...AUTO_RESTART_TEAM, leads: { bravo: ['alpha'] } };
    for (const { session, config, leader } of [
      { session: 'alpha', config: AUTO_RESTART_TEAM, leader: 'lead' },
      { session: 'alpha', config: led, leader: 'bravo' },
      { session: 'lead', config: AUTO_RESTART_TEAM, leader: 'lead' },
    ]) {
      const kit = await heldByHelper(session, config, why);
      const [line, ...more] = inboxLines(kit, leader);
      assert.deepEqual(more, [], `${session} to ${leader}`);
      assert.match(line ?? '', new RegExp(`teamrig: app-${session}'s refresh is held since \\d\\d:\\d\\d \\S+, past refresh\\.helperHoldMaxMinutes \\(120 min\\): ${why}\\. Its restart still waits`));
      assert.deepEqual(['lead', 'alpha', 'bravo'].filter((id) => id !== leader).flatMap((id) => inboxLines(kit, id)), [], 'nobody else');
    }
  });

  it("leaves the helpers' descriptions out of a line the secret check refuses", async () => {
    const token = ['xoxb', '-', '1'.repeat(12), '-abc'].join('');
    const kit = await heldByHelper('alpha', AUTO_RESTART_TEAM, `1 agent of this session still live: Explore running "try ${token}"`);
    const lines = inboxLines(kit, 'lead');
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /\(120 min\): 1 agent of this session still live\. Its restart still waits/);
    assert.equal(lines[0]?.includes(token), false);
  });

  it('tells nobody with refresh.helperHoldMaxMinutes 0', async () => {
    const { kit, processes } = await armed(true, { ...TEAM, refresh: { autoRestart: true, helperHoldMaxMinutes: 0 } });
    const asks = new ClearAsks(kit.files, clearAskDir(KIT));
    const since = kit.clock.now();
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      if ((await asks.ask(CLAUDE_SESSION)) !== undefined) {
        await asks.hold(CLAUDE_SESSION, 'a helper', since);
      }
    };
    const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', sleep });
    assert.match(result.stdout[0] ?? '', /^FAILED the restart of app-alpha: it stayed busy for 60 minutes/);
    assert.deepEqual(inboxLines(kit, 'lead'), []);
  });

  describe('a late take: the tab ran /clear, but its SessionStart hook ran out of time to take the refresh (#2999)', () => {
    const FRESH = join('/', 'u', '.claude', 'projects', 'app', 'cleared.jsonl');
    /** The session the /clear started in the same process: the restore registry keeps only an id of Claude Code's form. */
    const CLEARED_SESSION = '6f1c2d3e-4a5b-4c6d-8e7f-0011223344aa';
    const LATE_NOTE = join(TEAM_HOME, 'handover', 'alpha.start.md');
    const READ_FIRST = 'Read a file with the Read tool before you Edit or Write it';
    const WAKE_ASKS = join(TEAM_HOME, 'state', 'wake-asks');
    const cron = { cron: '3 13 * * *', prompt: 'budget check', recurring: true };

    /** Alpha armed, its old transcript holding a scheduled job; the tab's mod claims the ask and its /clear starts a session the restore registry records. */
    async function cleared(wake: boolean): Promise<{ kit: CliHarness; store: RefreshStore; processes: FakeSessionProcesses; sleep: (ms: number) => Promise<void> }> {
      const { kit, store, processes } = await armed(true, { ...AUTO_RESTART_TEAM, wake: { enabled: wake } });
      // The job made earlier in a turn that has finished, so the restart does not wait on it.
      await kit.files.write(
        TRANSCRIPT,
        `${JSON.stringify({ type: 'assistant', timestamp: '2030-01-08T09:00:00.000Z', message: { content: [{ type: 'tool_use', id: 'toolu_cron', name: 'CronCreate', input: cron }] } })}\n` +
          `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_cron', content: 'ok' }] }, toolUseResult: { id: 'c1', humanSchedule: cron.cron, recurring: true } })}\n` +
          '{"type":"user"}\n{"type":"system","subtype":"turn_duration"}\n',
      );
      await store.setState('alpha', { phase: 'ready', task: 'T3', at: AT, tokens: null, noticed: true, transcript: TRANSCRIPT, claudePid: null });
      const asks = new ClearAsks(kit.files, clearAskDir(KIT));
      const restore = new RestoreRegistry(kit.files, restoreSessionsDir(KIT));
      const sleep = async (ms: number): Promise<void> => {
        await kit.clock.sleep(ms);
        if ((await asks.ask(CLAUDE_SESSION)) !== undefined && (await asks.claim(CLAUDE_SESSION))) {
          const now = kit.clock.now();
          await restore.write({ hostSession: CLEARED_SESSION, projectDir: APP, transcriptPath: FRESH, entrypoint: 'cli', sessionKind: undefined, pid: CLAUDE.pid, team: 'app', session: 'alpha', state: 'ready', createdAt: now, updatedAt: now, restoreAttempts: 0, restoredAt: undefined, endedAt: undefined, endReason: undefined });
        }
      };
      return { kit, store, processes, sleep };
    }

    it('takes the refresh, writes the rest of the start note for the cleared session, and wakes it by inbox line and wake ask', async () => {
      const { kit, store, processes, sleep } = await cleared(true);
      const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', sleep });
      assert.deepEqual(result, { code: EXIT.ok, stdout: ['CLEARED app-alpha: its tab ran /clear'], stderr: [] });
      assert.equal((await store.state('alpha'))?.phase, 'refreshed');
      // lateNote: the old transcript's job, read as a cleared start, and the carry record moved to the fresh transcript.
      assert.match(kit.files.get(LATE_NOTE) ?? '', /- cron "3 13 \* \* \*"/);
      assert.equal((await store.carried('alpha'))?.transcript, FRESH);
      // wake: the line is the record; the ask makes it wake the tab.
      const inbox = kit.files.get(INBOX) ?? '';
      assert.match(inbox, /You were started fresh after your context refresh at T3/);
      assert.ok(inbox.includes(LATE_NOTE), inbox);
      assert.ok(inbox.includes(READ_FIRST), inbox);
      const woken = await new WakeAsks(kit.files, WAKE_ASKS).read('alpha');
      assert.equal(woken.length, 1);
      assert.match(woken[0]?.ask?.text ?? '', /You were started fresh after your context refresh at T3/);
      assert.ok(woken[0]?.ask?.text.includes(READ_FIRST));
    });

    it('says nothing on reading a file before an edit on a host with no such rule', async () => {
      const { kit, processes, sleep } = await cleared(true);
      const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', sleep, host: NO_FILE_ROUTES_HOST });
      assert.deepEqual(result, { code: EXIT.ok, stdout: ['CLEARED app-alpha: its tab ran /clear'], stderr: [] });
      const inbox = kit.files.get(INBOX) ?? '';
      assert.match(inbox, /then carry on with its next steps\. Your SessionStart hook ran out of time/);
      assert.ok(!inbox.includes(READ_FIRST), inbox);
    });

    it('writes the inbox line but posts no wake ask when wakes are off (wake.enabled)', async () => {
      const { kit, processes, sleep } = await cleared(false);
      const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', sleep });
      assert.deepEqual(result, { code: EXIT.ok, stdout: ['CLEARED app-alpha: its tab ran /clear'], stderr: [] });
      assert.match(kit.files.get(INBOX) ?? '', /You were started fresh after your context refresh at T3/);
      assert.deepEqual(await new WakeAsks(kit.files, WAKE_ASKS).read('alpha'), []);
    });

    it('warns, without throwing or waking, when the inbox line cannot be written', async () => {
      const { kit, processes, sleep } = await cleared(true);
      const files = new FaultyFiles(kit.files).fail('append', INBOX, systemError('EACCES', 'EACCES: permission denied'));
      const result = await kit.run(RESTART_ALPHA, { sessionProcesses: processes, platform: 'win32', sleep, files });
      assert.deepEqual(result, { code: EXIT.ok, stdout: ['CLEARED app-alpha: its tab ran /clear'], stderr: ['WARN the wake line to app-alpha was not written: EACCES: permission denied'] });
      assert.deepEqual(await new WakeAsks(kit.files, WAKE_ASKS).read('alpha'), []);
    });
  });

  it('refuses a time that is not one', async () => {
    const { kit } = await armed(true);
    const result = await kit.run(['restart', 'alpha', '--team', 'app', '--at', 'soon', '--project', APP]);
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--at "soon" is not a time/);
  });
});
