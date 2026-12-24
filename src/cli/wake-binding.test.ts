import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { projectTranscriptPath } from '../adapters/hosts/claude-code/transcript-layout.ts';
import { isRecord } from '../core/guards.ts';
import type { CommitCharge } from '../delivery/memory.ts';
import { SessionLog, type CloseRecord } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { TEST_OWNER_CARD_FLAGS } from '../testing/card.ts';
import { APP, CLAUDE_SESSION, CliHarness, KIT, TEAM_HOME, USER_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakePathProbe, FakeProcesses, NO_POWERSHELL } from '../testing/fake-processes.ts';
import { ok } from '../testing/hired-team.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';

/**
 * The session the pane is tied to in a tab teamrig wakes or opens (T7715): `self` of `read sessions --conversation`,
 * asked after each step a real tab goes through, so a step that stops naming the tab's session fails here.
 */

const HOUR_MS = 3_600_000;
const MB = 2 ** 20;
const SESSIONS = join(TEAM_HOME, 'state', 'sessions');
const TRANSCRIPT = projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), APP, CLAUDE_SESSION);
const CHARGE: CommitCharge = { usedMb: 40_000, limitMb: 100_700 };
/** Alpha, closed by the lead in Claude Code session CLAUDE_SESSION, small and recent enough that a wake resumes it. */
const CLOSED: CloseRecord = { kind: 'close', session: 'alpha', by: 'lead', at: '2030-01-08T08:00:00.000Z', hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300 };
/** The conversation a tab opened fresh gets: one no record of the team names yet. */
const FRESH_SESSION = '0123abcd-0000-4000-8000-00000000000b';
const CLAUDE_PID = 8100;
const ALPHA = { team: 'app', session: 'alpha' };
const REPLY = `${JSON.stringify({ type: 'assistant', isSidechain: false, message: { role: 'assistant', usage: { input_tokens: 2, cache_read_input_tokens: 39_998, output_tokens: 50 } } })}\n`;

/** A host where `rows` run and a new Windows Terminal tab opens plainly, so its arguments show. */
function hostOf(rows: readonly { pid: number; parent: number; bytes: number }[]): { options: RunOptions; processes: FakeProcesses } {
  const processes = new FakeProcesses().onRun('powershell.exe', NO_POWERSHELL).onStart('wt.exe', { kind: 'started', end: 'exited' });
  const transcripts = new MemoryTranscripts({ [TRANSCRIPT]: REPLY }, Date.parse(CLOSED.at) - 2 * HOUR_MS);
  return { processes, options: { platform: 'win32', probe: new FakePathProbe({ folders: [APP] }), memory: new FakeHostMemory().lists(rows, CHARGE), processes, transcripts } };
}

/** A team whose alpha holds a card for the owner and was closed. */
async function closedAlpha(): Promise<CliHarness> {
  const kit = new CliHarness();
  ok(await kit.run(['add', '--title', 'Pick the pricing tier', '--description', 'which tier ships first', '--priority', 'p1', '--session', 'alpha']));
  ok(await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'two options', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']));
  await new SessionLog(kit.files, join(TEAM_HOME, 'state', 'session-log.jsonl')).append(CLOSED);
  await kit.files.write(TRANSCRIPT, REPLY);
  return kit;
}

/** The session the pane of the tab holding `conversation` is told it is in. */
async function selfOf(kit: CliHarness, conversation: string): Promise<unknown> {
  const answer: unknown = JSON.parse(ok(await kit.run(['read', 'sessions', '--json', '--conversation', conversation])).stdout[0] ?? '');
  assert.ok(isRecord(answer));
  return answer['self'];
}

/** Runs the launch line the opened tab carries, and gives the environment its Claude Code starts in. */
async function launchedEnvOf(kit: CliHarness, tab: readonly string[]): Promise<Record<string, string>> {
  const launch = tab.indexOf('launch');
  assert.notEqual(launch, -1, `the tab runs teamrig launch: ${tab.join(' ')}`);
  // The tab names the kit home with its drive on Windows; the harness holds its files under the same home without one.
  const args = tab.slice(launch).map((arg) => (arg === resolve(KIT) ? KIT : arg));
  const processes = new FakeProcesses();
  const probe = new FakePathProbe({ folders: [APP], files: ['/usr/local/bin/claude'] });
  ok(await kit.run(args, { probe, processes, env: { PATH: '/usr/local/bin' } }));
  const env = processes.ran[0]?.env ?? {};
  return Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])));
}

/** Every way teamrig opens a tab for a closed session, with the conversation that tab then holds. */
const OPENS: readonly { readonly name: string; readonly argv: readonly string[]; readonly conversation: string; readonly source: string }[] = [
  { name: 'owner wake ([Wake])', argv: ['owner', 'wake', 'alpha'], conversation: CLAUDE_SESSION, source: 'resume' },
  { name: 'meet ([Meet])', argv: ['meet', 'alpha'], conversation: FRESH_SESSION, source: 'startup' },
  { name: 'the idle pass, for a line that wakes it', argv: ['idle-open', 'alpha', '--team', 'app', '--project', APP], conversation: CLAUDE_SESSION, source: 'resume' },
];

describe('the session a woken or opened tab is tied to (T7715)', () => {
  for (const { name, argv, conversation, source } of OPENS) {
    it(`a closed session opened by ${name}: self is that session from the tab's start on`, async () => {
      const kit = await closedAlpha();
      ok(await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'Answer the review on T1', '--wake', 'now', '--session', 'lead'], hostOf([]).options));
      const { options, processes } = hostOf([]);
      ok(await kit.run(argv, options));
      const tab = processes.started[0]?.args ?? [];
      assert.equal(tab.includes('--resume'), source === 'resume', tab.join(' '));
      assert.equal(await selfOf(kit, conversation), null, 'nothing ties the conversation to a session before the tab starts');

      const env = await launchedEnvOf(kit, tab);
      ok(await kit.run(['hook', 'session-start'], { stdin: JSON.stringify({ cwd: APP, session_id: conversation, source }), env }));
      assert.deepEqual(await selfOf(kit, conversation), ALPHA);
    });
  }

  it('an idle tab started by hand binds at the prompt its wake types, though it has no start record', async () => {
    const kit = new CliHarness();
    ok(await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'Answer the review on T1', '--wake', 'now', '--session', 'lead'], hostOf([]).options));
    assert.equal(await selfOf(kit, CLAUDE_SESSION), null);
    const prompt = JSON.stringify({ cwd: APP, session_id: CLAUDE_SESSION, session_title: 'app-alpha' });
    assert.match(ok(await kit.run(['hook', 'inbox-reminder'], { stdin: prompt })).stdout.join('\n'), /Answer the review on T1/);
    assert.equal(await new SessionRecordStore(kit.files, { sessions: SESSIONS }).read('alpha'), undefined);
    assert.deepEqual(await selfOf(kit, CLAUDE_SESSION), ALPHA);
  });

  for (const argv of [['owner', 'wake', 'alpha'], ['meet', 'alpha']]) {
    it(`an idle running session woken by ${argv.join(' ')} keeps its tab's session, over an older start under another`, async () => {
      const kit = await closedAlpha();
      const records = new SessionRecordStore(kit.files, { sessions: SESSIONS });
      await records.write('alpha', { claudePid: CLAUDE_PID, hostSession: CLAUDE_SESSION, at: '2030-01-08T08:30:00.000Z' });
      // The same conversation once started as bravo, later than alpha's record: only the mark tells the two apart.
      await records.write('bravo', { claudePid: 7, hostSession: CLAUDE_SESSION, at: '2030-01-08T09:00:00.000Z' });
      ok(await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } }));
      const { options, processes } = hostOf([{ pid: CLAUDE_PID, parent: 8000, bytes: 1100 * MB }]);
      assert.match(ok(await kit.run(argv, options)).stdout.join('\n'), /WAKES app-alpha/);
      assert.deepEqual(processes.started, [], 'a running session gets no second tab');
      ok(await kit.run(['hook', 'inbox-reminder'], { stdin: JSON.stringify({ cwd: APP, session_id: CLAUDE_SESSION, session_title: 'app-alpha' }) }));
      assert.deepEqual(await selfOf(kit, CLAUDE_SESSION), ALPHA);
    });
  }
});
