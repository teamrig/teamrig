import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readConfigDir } from '../budget/config-dir.ts';
import { isRecord } from '../core/guards.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { hostHooking, hostNaming, hostReadingLines, NO_PATHS_HOST, SHIPPED_HOST, shippedHost, testChildEnv, testSessionVariables } from '../testing/host.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { APP, CLAUDE_SESSION, CliHarness, notesOf, contextOf, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';

const SESSIONS = join(TEAM_HOME, 'state', 'sessions');
const CONFIG_DIR_RECORD = join(TEAM_HOME, 'state', 'usage', 'claude-config-dir.json');
const AS_ALPHA = { TEAMRIG_SESSION: 'alpha' };
/** The Claude Code session a /clear starts. */
const CLEARED = '0123abcd-0000-4000-8000-00000000000b';

/** The hook, started by Claude Code (6900) itself. */
const UNDER_CLAUDE = (): FakeSessionProcesses => new FakeSessionProcesses(6900);

/** A SessionStart payload; `transcript` undefined leaves out its transcript_path. */
function start(source: string, session: string = CLAUDE_SESSION, transcript?: string): string {
  return JSON.stringify({ session_id: session, cwd: APP, source, ...(transcript === undefined ? {} : { transcript_path: transcript }) });
}

/** The transcript of Claude Code session `session` in a worktree, not the team's project folder. */
function worktreeTranscript(session: string): string {
  return join('/', 'claude', 'projects', 'w-fix', `${session}.jsonl`);
}


describe('the SessionStart hook records where the session started', () => {
  it('records its Claude Code process, session and transcript, and a /clear in that process records the new session', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    const started = start('startup', CLAUDE_SESSION, worktreeTranscript(CLAUDE_SESSION));
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: started, sessionProcesses: UNDER_CLAUDE() }));
    assert.deepEqual(await store.read('alpha'), { claudePid: 6900, hostSession: CLAUDE_SESSION, at: '2030-01-08T10:00:00.000Z', transcript: worktreeTranscript(CLAUDE_SESSION), modes: {} });
    kit.clock.advance(60_000);
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED, worktreeTranscript(CLEARED)), sessionProcesses: UNDER_CLAUDE() }));
    assert.deepEqual(await store.read('alpha'), { claudePid: 6900, hostSession: CLEARED, at: '2030-01-08T10:01:00.000Z', transcript: worktreeTranscript(CLEARED), modes: {} });
    kit.clock.advance(60_000);
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('compact', CLEARED), sessionProcesses: UNDER_CLAUDE() }));
    assert.deepEqual(await store.read('alpha'), { claudePid: 6900, hostSession: CLEARED, at: '2030-01-08T10:02:00.000Z', modes: {} }, 'a payload naming no transcript records none');
  });

  it('records the shipped host the session runs in, and leaves out the default one (T5059)', async () => {
    // Each host's hooks file names its host on the hook line, and the team lists every host it runs.
    const kit = new CliHarness({ ...TEAM, hosts: [DEFAULT_HOST, 'codex-cli'] });
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    const shippedHosts = { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST), 'codex-cli': shippedHost(hostReadingLines({})) };
    contextOf(await kit.run(['hook', 'session-start', '--host', 'codex-cli'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE(), shippedHosts }));
    assert.equal((await store.read('alpha'))?.host, 'codex-cli');
    kit.clock.advance(60_000);
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), sessionProcesses: UNDER_CLAUDE(), shippedHosts }));
    assert.deepEqual(await store.read('alpha'), { claudePid: 6900, hostSession: CLEARED, at: '2030-01-08T10:01:00.000Z', modes: {} });
  });

  it('records the host modes the session runs in, a blank one as none, and none on a host that declares none (T6048)', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    const codeMode = { ...AS_ALPHA, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    contextOf(await kit.run(['hook', 'session-start'], { env: codeMode, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE() }));
    assert.deepEqual((await store.read('alpha'))?.modes, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
    contextOf(await kit.run(['hook', 'session-start'], { env: { ...codeMode, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: ' ' }, stdin: start('clear', CLEARED), sessionProcesses: UNDER_CLAUDE() }));
    assert.deepEqual((await store.read('alpha'))?.modes, {});
    const { session, parked, login } = testChildEnv();
    const modeless = hostNaming(testSessionVariables(), {}, { session, parked, login });
    contextOf(await kit.run(['hook', 'session-start'], { env: codeMode, stdin: start('clear', CLAUDE_SESSION), sessionProcesses: UNDER_CLAUDE(), host: modeless }));
    assert.equal((await store.read('alpha'))?.modes, undefined);
  });

  it('keeps the modes a host session began with through a resume and a compaction, and says which ones the start set in vain (T6500)', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    const codeMode = { ...AS_ALPHA, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    assert.equal(notesOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE() })), undefined);
    const resumed = await kit.run(['hook', 'session-start'], { env: codeMode, stdin: start('resume'), sessionProcesses: UNDER_CLAUDE() });
    assert.deepEqual((await store.read('alpha'))?.modes, {});
    assert.equal(
      notesOf(resumed),
      'Session alpha resumed a Claude Code session that keeps the modes it began with, so CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 from this start\'s environment does not apply: ' +
        'it runs with no mode variable, as it began. To run in them, start a fresh one: teamrig open alpha --fresh.',
    );
    contextOf(await kit.run(['hook', 'session-start'], { env: codeMode, stdin: start('compact'), sessionProcesses: UNDER_CLAUDE() }));
    assert.deepEqual((await store.read('alpha'))?.modes, {}, 'a compaction keeps them too');
    assert.equal(notesOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('resume'), sessionProcesses: UNDER_CLAUDE() })), undefined, 'an environment that sets none says nothing');
    assert.deepEqual((await store.read('alpha'))?.modes, {});
  });

  it("records the resuming environment's modes on a host that declares modes but not that a resume keeps them (T6500)", async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    const { session, parked, login } = testChildEnv();
    const fromEnvironment = hostNaming(testSessionVariables(), {}, { session, parked, login, modes: ['CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'] });
    const codeMode = { ...AS_ALPHA, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE(), host: fromEnvironment }));
    assert.deepEqual((await store.read('alpha'))?.modes, {});
    const resumed = await kit.run(['hook', 'session-start'], { env: codeMode, stdin: start('resume'), sessionProcesses: UNDER_CLAUDE(), host: fromEnvironment });
    assert.deepEqual((await store.read('alpha'))?.modes, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
    assert.equal(notesOf(resumed), undefined, 'modes the resume runs in are no modes set in vain');
  });

  it('records no modes for a resume of a host session no record holds, and says so when the start set some (T6500)', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    const result = await kit.run(['hook', 'session-start'], { env: { ...AS_ALPHA, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' }, stdin: start('resume'), sessionProcesses: UNDER_CLAUDE() });
    assert.equal((await store.read('alpha'))?.hostSession, CLAUDE_SESSION);
    assert.equal((await store.read('alpha'))?.modes, undefined);
    assert.match(notesOf(result) ?? '', /CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 from this start's environment does not apply: teamrig cannot tell which modes it runs in, as no record holds its first start\. /);
    kit.clock.advance(60_000);
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('resume'), sessionProcesses: UNDER_CLAUDE() }));
    assert.equal((await store.read('alpha'))?.modes, undefined, 'a later resume still knows none');
  });

  it('records nothing for a tab that is no session', async () => {
    const kit = new CliHarness(TEAM);
    contextOf(await kit.run(['hook', 'session-start'], { stdin: start('startup'), sessionProcesses: UNDER_CLAUDE() }));
    assert.deepEqual(kit.files.paths().filter((path) => path.startsWith(SESSIONS)), []);
    assert.equal(await readConfigDir(kit.files, CONFIG_DIR_RECORD), undefined);
  });

  it('records the Claude config dir the session runs in, so another team tells which login the team is on', async () => {
    const kit = new CliHarness(TEAM);
    const workDir = join('/', 'claude-work');
    contextOf(await kit.run(['hook', 'session-start'], { env: { ...AS_ALPHA, CLAUDE_CONFIG_DIR: workDir }, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE() }));
    assert.equal(await readConfigDir(kit.files, CONFIG_DIR_RECORD), workDir);
  });

  it('records the session and no config dir on a host that tells none of its folders', async () => {
    const kit = new CliHarness(TEAM);
    const env = { ...AS_ALPHA, CLAUDE_CONFIG_DIR: join('/', 'claude-work') };
    contextOf(await kit.run(['hook', 'session-start'], { env, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE(), host: NO_PATHS_HOST }));
    assert.equal((await new SessionRecordStore(kit.files, { sessions: SESSIONS }).read('alpha'))?.hostSession, CLAUDE_SESSION);
    assert.equal(await readConfigDir(kit.files, CONFIG_DIR_RECORD), undefined);
  });

  it('still starts the session when the record cannot be written, and says why', async () => {
    const kit = new CliHarness(TEAM);
    const files = new FaultyFiles(kit.files).fail('write', join(SESSIONS, 'alpha.json'), systemError('EACCES'));
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE(), files });
    assert.match(contextOf(result), /You are the `alpha` session/);
    assert.match(notesOf(result) ?? '', /^teamrig could not record the Claude Code process of session alpha \(.*EACCES.*\)\.$/);
  });

  it('names the host the session starts in when the record cannot be written (T6154)', async () => {
    const kit = new CliHarness(TEAM);
    const files = new FaultyFiles(kit.files).fail('write', join(SESSIONS, 'alpha.json'), systemError('EACCES'));
    const shippedHosts = { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST, [], 'Other CLI') };
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: UNDER_CLAUDE(), files, shippedHosts });
    assert.match(notesOf(result) ?? '', /^teamrig could not record the Other CLI process of session alpha \(.*EACCES.*\)\.$/);
  });

  it('records the host program above the shell a host runs its hooks in, not the shell, and nothing with none above (T6195)', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    const host = hostHooking('shell', 'codex');
    const underShell = (): FakeSessionProcesses => new FakeSessionProcesses(6911).add({ pid: 6900, parentPid: 1, name: 'codex', commandLine: 'codex' }).add({ pid: 6911, parentPid: 6900, name: 'cmd.exe', commandLine: 'cmd /C hook' });
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: underShell(), host }));
    assert.equal((await store.read('alpha'))?.claudePid, 6900);
    const orphan = new CliHarness(TEAM);
    const result = await orphan.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: new FakeSessionProcesses(6911).add({ pid: 6911, parentPid: 1, name: 'cmd.exe', commandLine: 'cmd /C hook' }), host });
    assert.match(notesOf(result) ?? '', /^teamrig could not record the .* process of session alpha \(no .* process above this hook\)\.$/);
    assert.equal(await new SessionRecordStore(orphan.files, { sessions: SESSIONS }).read('alpha'), undefined);
  });
});

describe('the SessionStart hook of a session that runs in another Claude Code', () => {
  /** Alpha's record: Claude Code 6800, started an hour before the harness clock. */
  const LIVE = { claudePid: 6800, hostSession: 'c0', at: '2030-01-08T09:00:00.000Z' };
  const STOP =
    'STOP: session alpha already runs in Claude Code process 6800, so this Claude Code (process 6900) is a second one, which would work beside it on the same tasks; ' +
    "teamrig kept the session's record on the first. Do no work here: tell the user to use that tab and close this one.";

  /** A hook under Claude Code 6900, started by `parent`, beside alpha's Claude Code 6800 when `live`. */
  function host(live: boolean, parent: number = 1, commandLine: string = 'claude') {
    const processes = UNDER_CLAUDE().add({ pid: 6900, parentPid: parent, name: 'claude.exe', commandLine });
    const rows = [{ pid: 6900, parent, bytes: 1, startedMs: Date.parse('2030-01-08T09:59:00Z') }];
    if (!live) {
      return { sessionProcesses: processes, memory: new FakeHostMemory().lists(rows) };
    }
    return {
      sessionProcesses: processes.add({ pid: 6800, parentPid: 1, name: 'claude.exe', commandLine: 'claude' }),
      memory: new FakeHostMemory().lists([{ pid: 6800, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T08:59:00Z') }, ...rows]),
    };
  }

  it('keeps the live record and tells this second one, and the user, to stop', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    await store.write('alpha', LIVE);
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), ...host(true) });
    assert.ok(contextOf(result).includes(STOP));
    assert.equal(notesOf(result), STOP);
    assert.deepEqual(await store.read('alpha'), LIVE);
  });

  it("names the live run's host by its record and this run's host by its own, in a team mixing AI CLIs (T6154)", async () => {
    const kit = new CliHarness(TEAM);
    await new SessionRecordStore(kit.files, { sessions: SESSIONS }).write('alpha', { ...LIVE, host: 'codex-cli' });
    const shippedHosts = { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST, [], 'Other CLI'), 'codex-cli': shippedHost(hostReadingLines({}), [], 'Codex CLI') };
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), shippedHosts, ...host(true) });
    assert.match(notesOf(result) ?? '', /^STOP: session alpha already runs in Codex CLI process 6800, so this Other CLI \(process 6900\) is a second one, /);
  });

  it('keeps the live record silently for a Claude Code that session started, such as a claude -p', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    await store.write('alpha', LIVE);
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), ...host(true, 6800) });
    assert.ok(!contextOf(result).includes('STOP:'));
    assert.equal(notesOf(result), undefined);
    assert.deepEqual(await store.read('alpha'), LIVE);
  });

  const FORK = `/opt/claude/versions/2.1 --session-id ${CLEARED} --fork-session --resume ${worktreeTranscript('c0')}`;

  it('takes a fork of the recorded session as the same one: no stop, the record kept', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    await store.write('alpha', LIVE);
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...host(true, 1, FORK) });
    assert.ok(!contextOf(result).includes('STOP:'));
    assert.equal(notesOf(result), undefined);
    assert.deepEqual(await store.read('alpha'), LIVE);
    const byId = FORK.replace(worktreeTranscript('c0'), 'c0');
    assert.equal(notesOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...host(true, 1, byId) })), undefined);
  });

  it('stops a fork of another session, and a start that only names --fork-session', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    await store.write('alpha', LIVE);
    const other = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...host(true, 1, FORK.replace('c0.jsonl', 'zz.jsonl')) });
    assert.equal(notesOf(other), STOP);
    const plain = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), ...host(true, 1, '/x/claude --fork-session') });
    assert.equal(notesOf(plain), STOP);
  });

  it("takes a fork the running host spells by its own flag as the same session, and stops it under a host that reads none", async () => {
    const BRANCH = 'agent-desk --branch-from c0';
    const ownHost = hostReadingLines({ isForkOf: (commandLine, session) => commandLine === `agent-desk --branch-from ${session}` });
    const kit = new CliHarness(TEAM);
    await new SessionRecordStore(kit.files, { sessions: SESSIONS }).write('alpha', LIVE);
    const own = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), host: ownHost, ...host(true, 1, BRANCH) });
    assert.equal(notesOf(own), undefined);
    const shipped = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...host(true, 1, BRANCH) });
    assert.equal(notesOf(shipped), STOP);
  });

  describe('a background job', () => {
    /** The Claude Code session the tab handed its conversation to (`/bg`), as Claude Code's background host runs it. */
    const JOB = '0123abcd-0000-4000-8000-0000000000b9';
    const TAB_TRANSCRIPT = worktreeTranscript('c0');
    const TURN = JSON.stringify({ type: 'assistant', sessionId: 'c0', entrypoint: 'cli' });
    const HANDED = (to: string) => JSON.stringify({ type: 'continued-in', sessionId: 'c0', continuedInSessionId: to });
    const HOST_LINE = (session: string) =>
      `claude bg-pty-host --bg-pty-host /tmp/cc-daemon-1000/3c2b/pty/0123abcd.sock 77 25 -- /opt/claude/versions/2.1 --session-id ${session} --fork-session --resume ${TAB_TRANSCRIPT}`;

    /**
     * Alpha's live tab (6800, its record naming its transcript) beside the hook's Claude Code 6900, which runs `jobLine`
     * under Claude Code's background host (6950, `hostLine`) when one is given, else under init. The host's daemon was
     * replaced, so init adopted it: neither is in the tab's tree. The tab's transcript ends with `tail`.
     */
    async function beside(kit: CliHarness, tail: readonly string[], hostLine: string | undefined, jobLine = 'claude') {
      await new SessionRecordStore(kit.files, { sessions: SESSIONS }).write('alpha', { ...LIVE, transcript: TAB_TRANSCRIPT });
      await kit.files.write(TAB_TRANSCRIPT, `${tail.join('\n')}\n`);
      const live = host(true, hostLine === undefined ? 1 : 6950, jobLine);
      if (hostLine !== undefined) {
        live.sessionProcesses.add({ pid: 6950, parentPid: 1, name: 'claude', commandLine: hostLine });
      }
      return live;
    }

    it('is the tab its conversation was handed to: a /clear there keeps the record silently', async () => {
      const kit = new CliHarness(TEAM);
      const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
      const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...(await beside(kit, [TURN, HANDED(JOB)], HOST_LINE(JOB))) });
      assert.equal(notesOf(result), undefined);
      assert.ok(!contextOf(result).includes('STOP:'));
      assert.deepEqual(await store.read('alpha'), { ...LIVE, transcript: TAB_TRANSCRIPT });
    });

    it('takes the session from the job itself when its host names none', async () => {
      const kit = new CliHarness(TEAM);
      const hostLine = 'claude bg-pty-host --bg-pty-host /tmp/cc-daemon-1000/3c2b/pty/0123abcd.sock 77 25';
      const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...(await beside(kit, [TURN, HANDED(JOB)], hostLine, `/x/claude --session-id=${JOB}`)) });
      assert.equal(notesOf(result), undefined);
    });

    it('stops a background job of another session, and one the tab took its conversation back from', async () => {
      const kit = new CliHarness(TEAM);
      const other = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...(await beside(kit, [TURN, HANDED('0123abcd-0000-4000-8000-0000000000c1')], HOST_LINE(JOB))) });
      assert.equal(notesOf(other), STOP);
      const back = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...(await beside(kit, [TURN, HANDED(JOB), TURN], HOST_LINE(JOB))) });
      assert.equal(notesOf(back), STOP);
      const never = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...(await beside(kit, [TURN], HOST_LINE(JOB))) });
      assert.equal(notesOf(never), STOP);
    });

    it('stops a second Claude Code that runs as the handed-off session but under no background host', async () => {
      const kit = new CliHarness(TEAM);
      const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), ...(await beside(kit, [TURN, HANDED(JOB)], undefined, `/x/claude --session-id ${JOB}`)) });
      assert.equal(notesOf(result), STOP);
    });

    it('stops it when the record names no transcript, or the host cannot list its processes', async () => {
      const kit = new CliHarness(TEAM);
      const untracked = await beside(kit, [TURN, HANDED(JOB)], HOST_LINE(JOB));
      await new SessionRecordStore(kit.files, { sessions: SESSIONS }).write('alpha', LIVE);
      assert.equal(notesOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...untracked })), STOP);
      const unlisted = await beside(kit, [TURN, HANDED(JOB)], HOST_LINE(JOB));
      unlisted.sessionProcesses.hideLineage();
      assert.equal(notesOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), ...unlisted })), STOP);
    });
  });

  it('records this one once the recorded Claude Code ended', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    await store.write('alpha', LIVE);
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), ...host(false) });
    assert.equal(notesOf(result), undefined);
    assert.deepEqual(await store.read('alpha'), { claudePid: 6900, hostSession: CLAUDE_SESSION, at: '2030-01-08T10:00:00.000Z', modes: {} });
  });

  it('keeps the record, with a note, while the system cannot tell whether the recorded Claude Code still runs (T4041)', async () => {
    for (const [cause, unsure] of [
      ['the system would not describe it', () => {
        const live = host(true);
        live.sessionProcesses.failLookups(1);
        return live;
      }],
      ["the host's processes could not be listed", () => ({ ...host(true), memory: new FakeHostMemory().lists(undefined) })],
    ] as const) {
      const kit = new CliHarness(TEAM);
      const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
      await store.write('alpha', LIVE);
      const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), ...unsure() });
      assert.equal(notesOf(result), `teamrig kept session alpha's record on Claude Code process 6800: ${cause}, so it cannot tell whether that one still runs; the next start records again.`);
      assert.deepEqual(await store.read('alpha'), LIVE);
    }
  });
});

describe('a prompt whose session record names another conversation, as after a /clear whose start hook was cut (T8030)', () => {
  const store = (kit: CliHarness): SessionRecordStore => new SessionRecordStore(kit.files, { sessions: SESSIONS });
  const prompt = (session: string): string => JSON.stringify({ session_id: session, cwd: APP, prompt: 'carry on', transcript_path: worktreeTranscript(session) });

  /** A harness whose session alpha recorded its start in Claude Code 6900, then ran for a minute. */
  async function started(): Promise<CliHarness> {
    const kit = new CliHarness(TEAM);
    contextOf(await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup', CLAUDE_SESSION, worktreeTranscript(CLAUDE_SESSION)), sessionProcesses: UNDER_CLAUDE() }));
    kit.clock.advance(60_000);
    return kit;
  }

  it('moves the record to the conversation the prompt came from, its transcript too', async () => {
    const kit = await started();
    const result = await kit.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin: prompt(CLEARED), sessionProcesses: UNDER_CLAUDE() });
    assert.equal(result.code, 0, result.stderr.join('\n'));
    assert.deepEqual(await store(kit).read('alpha'), { claudePid: 6900, hostSession: CLEARED, at: '2030-01-08T10:01:00.000Z', transcript: worktreeTranscript(CLEARED), modes: {} });
  });

  it('records a session no start recorded', async () => {
    const kit = new CliHarness(TEAM);
    await kit.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin: prompt(CLEARED), sessionProcesses: UNDER_CLAUDE() });
    assert.equal((await store(kit).read('alpha'))?.hostSession, CLEARED);
  });

  it('leaves a record that already names this conversation as its start wrote it', async () => {
    const kit = await started();
    await kit.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin: prompt(CLAUDE_SESSION), sessionProcesses: UNDER_CLAUDE() });
    assert.equal((await store(kit).read('alpha'))?.at, '2030-01-08T10:00:00.000Z');
  });

  it('answers the prompt, says nothing and keeps the record while the record cannot be read', async () => {
    const kit = await started();
    const files = new FaultyFiles(kit.files).fail('read', join(SESSIONS, 'alpha.json'), systemError('EACCES'));
    const result = await kit.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin: prompt(CLEARED), sessionProcesses: UNDER_CLAUDE(), files });
    assert.equal(result.code, 0, result.stderr.join('\n'));
    assert.doesNotMatch([...result.stdout, ...result.stderr].join('\n'), /could not record|EACCES/);
    assert.equal((await store(kit).read('alpha'))?.hostSession, CLAUDE_SESSION);
  });

  it("leaves the live tab's record alone for a prompt of a claude -p the session started", async () => {
    const kit = new CliHarness(TEAM);
    const live = { claudePid: 6800, hostSession: 'c0', at: '2030-01-08T09:00:00.000Z' };
    await store(kit).write('alpha', live);
    const sessionProcesses = new FakeSessionProcesses(6900)
      .add({ pid: 6900, parentPid: 6800, name: 'claude.exe', commandLine: 'claude -p' })
      .add({ pid: 6800, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });
    const memory = new FakeHostMemory().lists([
      { pid: 6800, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T08:59:00Z') },
      { pid: 6900, parent: 6800, bytes: 1, startedMs: Date.parse('2030-01-08T09:59:00Z') },
    ]);
    await kit.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin: prompt(CLEARED), sessionProcesses, memory });
    assert.deepEqual(await store(kit).read('alpha'), live);
  });
});

describe('the SessionStart hook of a session whose record names a process that ended, while its launcher runs a tab (T7569)', () => {
  /** Alpha's record from a run that ended: its Claude Code 6800 runs no more, as when both tabs' start hooks timed out. */
  const STALE = { claudePid: 6800, hostSession: 'c0', at: '2030-01-07T09:00:00.000Z' };
  const launch = (pid: number, startedMs: number) => ({ info: { pid, parentPid: 10, name: 'node.exe', commandLine: 'node C:\\kit\\main.js launch alpha --team app' }, startedMs });

  /** Tab one: launcher 20 since 09:00, its Claude Code 6700; tab two: launcher 30 since 09:30, its Claude Code 6900. The hook runs under `under`. */
  function twoTabs(under: number): FakeSessionProcesses {
    const processes = new FakeSessionProcesses(under).add({ pid: 10, parentPid: 1, name: 'WindowsTerminal.exe', commandLine: 'wt' }, Date.parse('2030-01-08T08:00:00Z'));
    for (const [launcher, claude, at] of [
      [20, 6700, '2030-01-08T09:00:00Z'],
      [30, 6900, '2030-01-08T09:30:00Z'],
    ] as const) {
      const { info, startedMs } = launch(launcher, Date.parse(at));
      processes.add(info, startedMs).add({ pid: claude, parentPid: launcher, name: 'claude.exe', commandLine: 'claude' }, startedMs + 1000);
    }
    return processes;
  }

  it('tells the later tab to stop, naming the earlier tab its launcher runs, and keeps the record', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    await store.write('alpha', STALE);
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('startup'), sessionProcesses: twoTabs(6900), memory: new FakeHostMemory().lists([]) });
    assert.match(notesOf(result) ?? '', /^STOP: session alpha already runs in Claude Code process 6700, so this Claude Code \(process 6900\) is a second one, /);
    assert.deepEqual(await store.read('alpha'), STALE);
  });

  it('records the earlier tab as the live one, never told it is a second', async () => {
    const kit = new CliHarness(TEAM);
    const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
    await store.write('alpha', STALE);
    const result = await kit.run(['hook', 'session-start'], { env: AS_ALPHA, stdin: start('clear', CLEARED), sessionProcesses: twoTabs(6700), memory: new FakeHostMemory().lists([]) });
    assert.equal(notesOf(result), undefined);
    assert.equal((await store.read('alpha'))?.claudePid, 6700);
  });
});
