import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { referenceTerminal } from '../conformance/index.ts';
import { HOST_TOKENS } from '../core/home.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { HOST_OPEN_WAIT_MS } from '../open/host-open.ts';
import { parseHostTokens } from '../open/host-tokens.ts';
import type { OpenAnswer, TerminalPort } from '../plugin-api/index.ts';
import { SessionLog } from '../sessions/log.ts';
import { APP, CliHarness, HIDING_HOSTS, KIT, TEAM, TEAM_HEAD, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';
import { FakeFolderPrivacy } from '../testing/fake-folder-privacy.ts';
import { FakePathProbe, FakeProcesses } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FakeTerminalHosts } from '../testing/fake-terminal-hosts.ts';
import { EXIT } from './runtime.ts';

const HOSTED: JsonRecord = { ...TEAM, ...HIDING_HOSTS, open: { terminalHost: 'term' } };
const RECORD = join(TEAM_HOME, 'state', 'host-panes.json');
const TAB_HOLDS = join(KIT, 'host.lock.tabs');
const HERE = ['--terminal', 'windows-terminal'] as const;

/** A team whose sessions open in the host `term`, which `answers` in place of the reference terminal. */
class HostedTeam {
  readonly kit: CliHarness;
  readonly hosts = new FakeTerminalHosts();
  readonly world;
  readonly processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
  readonly running = new FakeSessionProcesses();
  readonly privacy = new FakeFolderPrivacy();

  constructor(config: JsonRecord = HOSTED, answers: Partial<TerminalPort> = {}) {
    this.kit = new CliHarness(config);
    const { port, world } = referenceTerminal();
    this.world = world;
    this.hosts.terminal = { ...port, ...answers };
  }

  run(...args: readonly string[]): Promise<CliResult> {
    return this.kit.run([...args], {
      probe: new FakePathProbe({ folders: [APP] }),
      processes: this.processes,
      platform: 'win32',
      terminalHosts: this.hosts,
      sessionProcesses: this.running,
      folderPrivacy: this.privacy,
    });
  }

  open(...extra: readonly string[]): Promise<CliResult> {
    return this.run('open', 'alpha', ...extra);
  }

  /** What the record holds of alpha. */
  held(): JsonRecord | undefined {
    const file: unknown = JSON.parse(this.kit.files.get(RECORD) ?? '{}');
    const sessions = isRecord(file) ? file['sessions'] : undefined;
    const alpha = isRecord(sessions) ? sessions['alpha'] : undefined;
    return isRecord(alpha) ? alpha : undefined;
  }

  tokens(): readonly string[] {
    return (parseHostTokens(this.kit.files.get(join(KIT, HOST_TOKENS)) ?? '') ?? []).map(({ pane }) => pane);
  }

  holds(): Promise<readonly string[]> {
    return this.kit.files.list(TAB_HOLDS);
  }
}

const opens = (answer: OpenAnswer): Partial<TerminalPort> => ({ open: async () => answer });

describe('teamrig open in an outside terminal host', () => {
  it('opens the pane there with the command a tab would run, records it and starts nothing here', async () => {
    const team = new HostedTeam();
    const result = await team.open();
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.match(result.stdout[0] ?? '', /^OPENED app-alpha \(session alpha\) in pane pane-1 of the terminal host term in .*, on the default model and effort$/);
    const [pane] = (await team.world.panes());
    assert.deepEqual([pane?.title, pane?.folder, pane?.argv.slice(2, 6)], ['[app] alpha', APP, ['launch', 'alpha', '--team', 'app']]);
    assert.deepEqual([isRecord(team.held()?.['pane']), team.tokens(), team.processes.started], [true, ['pane-1'], []]);
    assert.deepEqual(await team.holds(), ['id-1.json'], 'its room is held while it loads');
  });

  it('opens and records the pane, but keeps no wake token in a kit home that is not known to be private, and says so', async () => {
    const open = new HostedTeam();
    open.privacy.verdicts.set(KIT, { kind: 'open', path: KIT, who: ['BUILTIN\\Users'], fix: ['fix-step-1', 'fix-step-2'] });
    const unknown = new HostedTeam();
    unknown.privacy.verdicts.set(KIT, { kind: 'unknown', path: KIT, why: 'its access list did not read' });
    for (const [team, why] of [
      [open, `${KIT} can be read by more than your account (BUILTIN\\Users); to make it private: fix-step-1 && fix-step-2`],
      [unknown, `teamrig could not tell who can read ${KIT}: its access list did not read`],
    ] as const) {
      const result = await team.open();
      assert.equal(result.code, EXIT.ok);
      const line = result.stdout[0] ?? '';
      assert.ok(line.startsWith('OPENED ') && line.endsWith(`; its wake token was not kept: ${why}`), line);
      assert.deepEqual([isRecord(team.held()?.['pane']), team.kit.files.get(join(KIT, HOST_TOKENS))], [true, undefined]);
    }
  });

  it('logs a closed session as reopened, as any other terminal does', async () => {
    const team = new HostedTeam();
    const log = new SessionLog(team.kit.files, join(TEAM_HOME, 'state', 'session-log.jsonl'));
    await log.append({ kind: 'close', session: 'alpha', by: TEAM_HEAD, at: '2030-01-08T09:00:00.000Z', hostSession: 'c0', idleMinutes: 5, freedMb: 1, folder: APP });
    await team.open('--fresh');
    assert.deepEqual((await log.read()).records.map(({ kind }) => kind), ['close', 'reopen']);
  });

  it('gives the command to run when the host opened nothing, frees the room and lets the next open go ahead', async () => {
    const team = new HostedTeam(HOSTED, opens({ kind: 'failed', why: 'no display' }));
    const result = await team.open();
    assert.equal(result.code, EXIT.printed);
    assert.match(result.stdout.join('\n'), /^MANUAL no terminal opened \(the terminal host term: no display\); open a new terminal and run this in PowerShell:\n.*launch/);
    assert.deepEqual([team.held(), await team.holds()], [undefined, []]);
    team.hosts.terminal = referenceTerminal().port;
    assert.equal((await team.open()).code, EXIT.ok);
  });

  it('shows no command after no answer, keeps the room held, and refuses every open until the wait is over', async () => {
    const team = new HostedTeam(HOSTED, opens({ kind: 'unanswered', why: 'it was stopped' }));
    const result = await team.open();
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout.length, 1);
    assert.match(result.stdout[0] ?? '', /^UNANSWERED app-alpha \(session alpha\): the terminal host term .*\(it was stopped\), so its pane may be open there: look in term first; if it is not there, open it again after /);
    assert.doesNotMatch(result.stdout[0] ?? '', /launch/);
    assert.deepEqual(await team.holds(), ['id-1.json']);
    team.hosts.terminal = referenceTerminal().port;
    for (const extra of [[], HERE]) {
      const again = await team.open(...extra);
      assert.equal(again.code, EXIT.refused);
      assert.match(again.stdout[0] ?? '', /^REFUSED app-alpha \(session alpha\) was not opened: an open of it in the terminal host term has run since .* with no answer yet; it can be opened again after /);
    }
    team.kit.clock.advance(HOST_OPEN_WAIT_MS);
    const later = await team.open();
    assert.match(later.stdout[0] ?? '', /^OPENED .*; an open of it in the terminal host term at .* got no answer, so a pane of it may still stand there$/);
    assert.deepEqual(team.processes.started, []);
  });

  it('frees the room when the open throws', async () => {
    const team = new HostedTeam(HOSTED, { open: () => Promise.reject(new Error('no such program')) });
    assert.notEqual((await team.open()).code, EXIT.ok);
    assert.deepEqual(await team.holds(), []);
  });

  it('opens nowhere while the record does not read', async () => {
    const team = new HostedTeam();
    await team.kit.files.write(RECORD, 'half a rec');
    for (const extra of [[], HERE]) {
      const result = await team.open(...extra);
      assert.equal(result.code, EXIT.refused);
      assert.match(result.stdout[0] ?? '', /^REFUSED app-alpha \(session alpha\) was not opened: .* is not a record of host panes teamrig can read/);
    }
    assert.deepEqual([(await team.world.panes()), team.processes.started], [[], []]);
  });

  it('opens in a terminal here once the pane in the host has ended, and then closes that pane and drops its token', async () => {
    const team = new HostedTeam();
    await team.open();
    assert.equal((await team.open(...HERE)).code, EXIT.refused, 'its pane may still be starting');
    team.kit.clock.advance(HOST_OPEN_WAIT_MS);
    const result = await team.open(...HERE);
    assert.match(result.stdout[0] ?? '', /^OPENED app-alpha \(session alpha\) in a new Windows Terminal tab in /);
    assert.deepEqual([team.processes.started.length, (await team.world.panes()), team.held(), team.tokens()], [1, [], undefined, []]);
  });

  it('leaves the pane on record when no terminal here opened', async () => {
    const team = new HostedTeam();
    await team.open();
    team.kit.clock.advance(HOST_OPEN_WAIT_MS);
    assert.equal((await team.open('--terminal', 'print')).code, EXIT.printed);
    assert.deepEqual([(await team.world.panes()).length, isRecord(team.held()?.['pane'])], [1, true]);
  });

  it('opens no second pane while the launcher runs, though the session wrote no record yet', async () => {
    const team = new HostedTeam();
    team.running.add({ pid: 77, parentPid: 1, name: 'node', commandLine: 'node /opt/teamrig/dist/cli/main.js launch alpha --team app' });
    const result = await team.open();
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual((await team.world.panes()), []);
  });
});

describe('a meeting with a session whose host gave no answer', () => {
  it('shows no command to run, and leaves the meeting as an urgent line', async () => {
    const team = new HostedTeam(HOSTED, opens({ kind: 'unanswered', why: 'it was stopped' }));
    const booked = await team.run('meeting', 'schedule', '--meets', 'alpha', '--at', '2030-01-08 14:00', '--about', 'the release plan', '--session', TEAM_HEAD);
    assert.equal(booked.code, EXIT.ok, booked.stdout.join('\n'));
    const started = await team.run('meeting', 'start', 'M1', '--session', TEAM_HEAD);
    const line = started.stdout.find((each) => each.startsWith('UNANSWERED'));
    assert.match(line ?? started.stdout.join('\n'), /; the meeting waits as an urgent line too$/);
    assert.equal(started.stdout.some((each) => each.startsWith('MANUAL')), false);
  });
});
