import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { projectTranscriptPath } from '../adapters/hosts/claude-code/transcript-layout.ts';
import { referenceTerminal } from '../conformance/index.ts';
import { HostPanes, NO_HOST_SESSION, type HostSession } from '../open/host-panes.ts';
import type { TerminalPort } from '../plugin-api/index.ts';
import { SessionLog } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { TabNeedStore } from '../tabs/need.ts';
import { TEST_OWNER_CARD_FLAGS } from '../testing/card.ts';
import { APP, CLAUDE_SESSION, CliHarness, HIDING_HOSTS, KIT, TEAM, TEAM_HEAD, TEAM_HOME, USER_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakePathProbe, FakeProcesses } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FakeTerminalHosts } from '../testing/fake-terminal-hosts.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { ok } from '../testing/hired-team.ts';
import { EXIT } from './runtime.ts';

const MINUTE_MS = 60_000;
/** The harness clock's now. */
const NOW = Date.parse('2030-01-08T10:00:00.000Z');
const PATH = '/opt/term/host';
const RECORD = join(TEAM_HOME, 'state', 'host-panes.json');
const BRAVO_TAB = '0123abcd-0000-4000-8000-0000000000b2';
const TAB = { pid: 8000, parentPid: 7900, name: 'powershell.exe', commandLine: `powershell -NoExit -Command claude --resume ${CLAUDE_SESSION}` };
const CLAUDE = { pid: 8100, parentPid: TAB.pid, name: 'claude.exe', commandLine: `claude --resume ${CLAUDE_SESSION}` };
const TRANSCRIPT = projectTranscriptPath(join(USER_HOME, '.claude', 'projects'), APP, CLAUDE_SESSION);
const REPLY = `${JSON.stringify({ type: 'assistant', isSidechain: false, message: { role: 'assistant', usage: { input_tokens: 2, cache_read_input_tokens: 40_000, output_tokens: 50 } } })}\n`;

/** A team whose alpha runs, quiet for 75 minutes, in pane `pane-1` of the pinned host `term`, beside a pane nobody recorded. */
class HostedAlpha {
  readonly kit = new CliHarness({ ...TEAM, ...HIDING_HOSTS, open: { terminalHost: 'term' } });
  readonly hosts = new FakeTerminalHosts();
  readonly running = new FakeSessionProcesses().add(TAB).add(CLAUDE);
  readonly processes = new FakeProcesses();
  readonly focused: string[] = [];
  readonly world;

  private constructor(answers: Partial<TerminalPort>) {
    const { port, world } = referenceTerminal();
    this.world = world;
    const focus = (pane: string): ReturnType<TerminalPort['focus']> => {
      this.focused.push(pane);
      return port.focus(pane);
    };
    this.hosts.terminal = { ...port, focus, ...answers };
  }

  static async start(answers: Partial<TerminalPort> = {}): Promise<HostedAlpha> {
    const alpha = new HostedAlpha(answers);
    for (const title of ['[app] alpha', 'own notes']) {
      await alpha.hosts.terminal.open({ title, folder: APP, argv: ['run'], window: undefined, focus: 'keep', identity: {}, wakeToken: 'none' });
    }
    await alpha.record({ pane: { host: 'term', path: PATH, pane: 'pane-1', at: NOW - 120 * MINUTE_MS }, attempt: undefined });
    const store = new SessionRecordStore(alpha.kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') });
    await store.write('alpha', { claudePid: CLAUDE.pid, hostSession: CLAUDE_SESSION, at: '2030-01-08T08:00:00.000Z' });
    await alpha.kit.files.write(TRANSCRIPT, REPLY);
    return alpha;
  }

  async record(session: HostSession): Promise<void> {
    await new HostPanes(RECORD, this.kit.files, new InlineMutex()).change('alpha', async () => session);
  }

  async held(): Promise<HostSession | undefined> {
    const read = await new HostPanes(RECORD, this.kit.files, new InlineMutex()).read();
    return read.kind === 'read' ? read.sessions.get('alpha') : undefined;
  }

  async panes(): Promise<readonly string[]> {
    return (await this.world.panes()).map(({ title }) => title);
  }

  run(args: readonly string[], more: RunOptions = {}): Promise<CliResult> {
    return this.kit.run([...args], {
      platform: 'win32',
      probe: new FakePathProbe({ folders: [APP] }),
      memory: new FakeHostMemory().lists([{ pid: CLAUDE.pid, parent: TAB.pid, bytes: 1100 * 2 ** 20 }]),
      sessionProcesses: this.running,
      transcripts: new MemoryTranscripts({ [TRANSCRIPT]: REPLY }, NOW - 75 * MINUTE_MS),
      processes: this.processes,
      terminalHosts: this.hosts,
      ...more,
    });
  }

  close(): Promise<CliResult> {
    return this.run(['close', 'alpha', '--yes', '--session', TEAM_HEAD]);
  }

  /** The band's Focus on alpha, which asks for a permission, from bravo's tab. */
  async focusFromBand(): Promise<CliResult> {
    await this.run(['inbox', 'read', '--session', 'bravo'], { env: { CLAUDE_CODE_SESSION_ID: BRAVO_TAB } });
    const tabs = new TabNeedStore(this.kit.files, { tabs: join(TEAM_HOME, 'state', 'tabs') });
    await tabs.record({ session: 'alpha', state: 'waiting', kind: 'permission', text: 'Bash: ls', task: null, pid: CLAUDE.pid, since: '2030-01-08T09:58:00.000Z' });
    return this.run(['hook', 'needs-you-focus'], { stdin: JSON.stringify({ session_id: BRAVO_TAB, cwd: APP, session: 'alpha' }) });
  }
}

describe('teamrig close of a session in an outside terminal host', () => {
  it('ends its process, then closes the recorded pane and ends the record', async () => {
    const alpha = await HostedAlpha.start();
    const closed = ok(await alpha.close());
    assert.match(closed.stdout.join('\n'), /^CLOSED app-alpha \(session alpha\)/);
    assert.deepEqual([alpha.running.alive(CLAUDE.pid), (await alpha.panes()), await alpha.held(), closed.stderr], [false, ['own notes'], undefined, []]);
  });

  it('closes the pane of a session the idle pass closes too', async () => {
    const alpha = await HostedAlpha.start();
    ok(await alpha.run(['idle-close', 'alpha', '--team', 'app', '--project', APP]));
    assert.deepEqual([(await alpha.panes()), await alpha.held()], [['own notes'], undefined]);
  });

  it('is closed all the same when the host does not close the pane, and says what still stands', async () => {
    const alpha = await HostedAlpha.start({ close: async () => ({ kind: 'failed', why: 'no display' }) });
    const closed = await alpha.close();
    assert.equal(closed.code, EXIT.ok);
    assert.deepEqual(closed.stderr, ['WARN alpha is closed; its earlier pane pane-1 of the terminal host term was not closed and may still stand there: no display']);
    assert.equal(await alpha.held(), undefined);
    const log = new SessionLog(alpha.kit.files, join(TEAM_HOME, 'state', 'session-log.jsonl'));
    assert.deepEqual((await log.read()).records.map(({ kind }) => kind), ['close']);
  });

  it('keeps the pane when the record does not read, and says so', async () => {
    const alpha = await HostedAlpha.start();
    await alpha.kit.files.write(RECORD, '[]');
    const closed = await alpha.close();
    assert.equal(closed.code, EXIT.ok);
    assert.match(closed.stderr.join('\n'), /^WARN a pane of alpha may still stand in a terminal host: /);
    assert.equal((await alpha.panes()).length, 2);
  });
});

describe('bringing a session in an outside terminal host to the front', () => {
  it('goes by the recorded pane from the band, from meet and from a meeting, and searches no tab', async () => {
    const alpha = await HostedAlpha.start();
    const band = await alpha.focusFromBand();
    assert.match(band.stdout.join('\n'), /"kind":"focused","text":"focused \[app\] alpha"/);
    ok(await alpha.run(['add', '--title', 'Pick the tier', '--description', 'which ships first', '--priority', 'p1', '--session', 'alpha']));
    ok(await alpha.run(['set', 'T1', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'two options', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']));
    const line = "FOCUSED app-alpha's pane pane-1 of the terminal host term, [app] alpha";
    assert.equal(ok(await alpha.run(['meet', 'alpha'])).stdout[0], line);
    const met = await alpha.run(['meeting', 'start', '--about', 'the tiers', '--meets', 'alpha', '--session', TEAM_HEAD]);
    assert.ok(met.stdout.includes(line), [...met.stdout, ...met.stderr].join('\n'));
    assert.deepEqual([alpha.focused, alpha.processes.ranHidden], [['pane-1', 'pane-1', 'pane-1'], []]);
  });

  it('looks for its tab once the host no longer has the pane, and says both when there is none', async () => {
    const alpha = await HostedAlpha.start({ focus: async () => ({ kind: 'gone' }) });
    alpha.processes.onRun('powershell.exe', { kind: 'exited', code: 0 });
    assert.match((await alpha.focusFromBand()).stdout.join('\n'), /"kind":"focused"/);
    assert.equal(alpha.processes.ranHidden.length, 1);
    alpha.processes.onRun('powershell.exe', { kind: 'exited', code: 1 });
    assert.match((await alpha.focusFromBand()).stdout.join('\n'), /"kind":"none".*pane pane-1 of the terminal host term is no longer there; windows-terminal/);
  });

  it('searches nothing while the record does not read', async () => {
    const alpha = await HostedAlpha.start();
    await alpha.kit.files.write(RECORD, '[]');
    assert.match((await alpha.focusFromBand()).stdout.join('\n'), /"kind":"none"/);
    assert.deepEqual([alpha.focused, alpha.processes.ranHidden], [[], []]);
  });
});

describe('teamrig sessions with an outside terminal host', () => {
  const lines = async (alpha: HostedAlpha): Promise<readonly string[]> => ok(await alpha.run(['sessions'])).stdout.filter((line) => line.startsWith('terminal host'));

  it("names a pane no team's record names, and records none", async () => {
    const alpha = await HostedAlpha.start();
    assert.deepEqual(await lines(alpha), ["terminal host term: 1 pane(s) no team's record names: pane-2 (idle); teamrig neither focuses nor closes them"]);
    assert.equal((await alpha.held())?.pane?.pane, 'pane-1');
  });

  it("leaves out a pane another team's record names, and names only the first five of many", async () => {
    const alpha = await HostedAlpha.start();
    const other = new HostPanes(join(KIT, 'teams', 'crew', 'state', 'host-panes.json'), alpha.kit.files, new InlineMutex());
    await other.change('worker', async () => ({ pane: { host: 'tiles', path: PATH, pane: 'pane-2', at: 5 }, attempt: undefined }));
    assert.deepEqual(await lines(alpha), []);
    const panes = Array.from({ length: 7 }, (_, at) => ({ pane: `own-${at}`, state: 'busy' as const, identity: {} }));
    alpha.hosts.terminal = { ...alpha.hosts.terminal, list: async () => ({ kind: 'listed', panes }) };
    assert.match((await lines(alpha)).join('\n'), /: 7 pane\(s\) .*own-4 \(busy\) and 2 more; /);
  });

  it('says why the panes could not be compared, and says nothing of a host that lists none', async () => {
    const failed = await HostedAlpha.start({ list: async () => ({ kind: 'failed', why: 'no display' }) });
    const thrown = await HostedAlpha.start({ list: () => Promise.reject(new Error('no such program')) });
    const broken = await HostedAlpha.start();
    await broken.kit.files.write(RECORD, '[]');
    const why = 'terminal host term: its panes could not be compared with the records: ';
    assert.deepEqual(await lines(failed), [`${why}no display`]);
    assert.deepEqual(await lines(thrown), [`${why}no such program`]);
    assert.ok((await lines(broken))[0]?.startsWith(why));
    assert.deepEqual(await lines(await HostedAlpha.start({ list: async () => ({ kind: 'unserved' }) })), []);
  });

  it('asks no host for a team that uses none', async () => {
    const kit = new CliHarness({ ...TEAM, ...HIDING_HOSTS });
    const hosts = new FakeTerminalHosts();
    ok(await kit.run(['sessions'], { terminalHosts: hosts }));
    assert.deepEqual(hosts.ported, []);
  });
});

describe('a session whose last open got no answer', () => {
  it('keeps the note of an open that may still answer when it is closed, and ends an older one', async () => {
    for (const [minutes, kept] of [[3, true], [30, false]] as const) {
      const alpha = await HostedAlpha.start();
      await alpha.record({ ...NO_HOST_SESSION, attempt: { id: 'a1', host: 'term', path: PATH, at: NOW - minutes * MINUTE_MS } });
      const closed = await alpha.close();
      assert.equal(closed.code, EXIT.ok);
      assert.match(closed.stderr.join('\n'), /^WARN alpha is closed; an open of it in the terminal host term at .* got no answer, so a pane of it may still stand there/);
      assert.equal((await alpha.held()) !== undefined, kept, `${minutes} min`);
      assert.equal((await alpha.panes()).length, 2, 'a pane whose id is not known is never closed');
    }
  });
});
