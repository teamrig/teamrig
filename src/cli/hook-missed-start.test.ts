import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isRecord, stringField } from '../core/guards.ts';
import { SessionLog } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { RefreshStore } from '../refresh/store.ts';
import type { Files } from '../core/files.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { SESSION_START_LIMIT_MS } from './hook-timeouts.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { APP, CLAUDE_SESSION, CliHarness, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';

const LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');
const SESSIONS = join(TEAM_HOME, 'state', 'sessions');
const HINTS = join(TEAM_HOME, 'state', 'bind-hints.jsonl');
const AS_ALPHA = { TEAMRIG_SESSION: 'alpha' };
const MISSED = "this tab's start hook did not run";

/** The prompt hook, started by Claude Code (6900) itself. */
function prompt(kit: CliHarness, text: string): Promise<CliResult> {
  return kit.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, prompt: text }), sessionProcesses: new FakeSessionProcesses(6900) });
}

/** The prompt hook's context, or '' when its reply holds none (no reply, or only a tab title). */
function promptContext(result: CliResult): string {
  const parsed: unknown = result.stdout.length === 0 ? undefined : JSON.parse(result.stdout.join('\n'));
  const output = isRecord(parsed) ? parsed['hookSpecificOutput'] : undefined;
  return isRecord(output) ? (stringField(output, 'additionalContext') ?? '') : '';
}

/** A harness whose session alpha the idle pass closed at 09:00 and reopened at 09:59, resuming this tab's host session. */
async function reopened(): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  const log = new SessionLog(kit.files, LOG);
  await log.append({ kind: 'close', session: 'alpha', by: 'idle-pass', at: '2030-01-08T09:00:00.000Z', hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300 });
  await log.append({ kind: 'reopen', session: 'alpha', at: '2030-01-08T09:59:00.000Z', resumed: CLAUDE_SESSION });
  return kit;
}

describe('a prompt in a reopened tab whose start hook did not run (T7644)', () => {
  it('gives the start once, first, and records the session on the tab that runs it', async () => {
    const kit = await reopened();
    const first = await prompt(kit, 'carry on');
    assert.equal(first.code, 0, first.stderr.join('\n'));
    const context = promptContext(first);
    assert.ok(context.startsWith(`teamrig: ${MISSED}`), context);
    assert.ok(context.includes('You are the `alpha` session'), context);
    const record = await new SessionRecordStore(kit.files, { sessions: SESSIONS }).read('alpha');
    assert.equal(record?.claudePid, 6900);
    assert.equal(record?.hostSession, CLAUDE_SESSION);
    kit.clock.advance(60_000);
    assert.ok(!promptContext(await prompt(kit, 'and again')).includes(MISSED), 'the second prompt gives no start');
  });

  it('records the session on its tab though an earlier prompt, cut at its timeout, began the start (T7807)', async () => {
    const kit = await reopened();
    // The first prompt's hook marked the start begun, then was cut before it wrote a record.
    await kit.files.write(HINTS, `${JSON.stringify({ v: 1, claudeSession: CLAUDE_SESSION, reason: 'start-begun resumed', at: '2030-01-08T09:59:40.000Z' })}\n`);
    const result = await prompt(kit, 'carry on');
    assert.equal(result.code, 0, result.stderr.join('\n'));
    const record = await new SessionRecordStore(kit.files, { sessions: SESSIONS }).read('alpha');
    assert.equal(record?.claudePid, 6900);
    assert.equal(record?.hostSession, CLAUDE_SESSION);
    assert.ok(promptContext(result).includes(MISSED), 'the start the cut prompt never gave comes now');
  });

  it('gives none when the tab recorded a start after the close', async () => {
    const kit = await reopened();
    await new SessionRecordStore(kit.files, { sessions: SESSIONS }).write('alpha', { claudePid: 6900, hostSession: CLAUDE_SESSION, at: '2030-01-08T09:59:30.000Z', modes: {} });
    assert.ok(!promptContext(await prompt(kit, 'carry on')).includes(MISSED));
  });

  it('gives none to a session never closed', async () => {
    const kit = new CliHarness(TEAM);
    assert.ok(!promptContext(await prompt(kit, 'carry on')).includes(MISSED));
  });
});

/** The Claude Code session a /clear starts. */
const CLEARED = '0123abcd-0000-4000-8000-00000000000b';
/** Read late in a start, after the refresh is taken and the session recorded. */
const RULES = join(TEAM_HOME, 'rules.md');
const HANDOVER = join(TEAM_HOME, 'handover', 'alpha', 'alpha.md');
const POINTER = `You were refreshed after T3; read your handover first: ${HANDOVER}.`;

function transcriptOf(session: string): string {
  return join('/', 'claude', 'projects', 'app', `${session}.jsonl`);
}

/** Runs the start hook of `session`, or with no `source` its prompt hook, under Claude Code 6900. */
function hook(kit: CliHarness, session: string, source?: string, files: Files = kit.files): Promise<CliResult> {
  const payload = { session_id: session, cwd: APP, transcript_path: transcriptOf(session), ...(source === undefined ? { prompt: 'carry on' } : { source }) };
  return kit.run(['hook', source === undefined ? 'inbox-reminder' : 'session-start'], { env: AS_ALPHA, stdin: JSON.stringify(payload), sessionProcesses: new FakeSessionProcesses(6900), files });
}

/** The same hook cut by its host while it reads `path`: it never goes on from there. */
async function cut(kit: CliHarness, session: string, source?: string, path: string = RULES): Promise<void> {
  const files = new FaultyFiles(kit.files);
  const reached = files.stall('read', path);
  const ended = hook(kit, session, source, files).then(() => assert.fail(`the hook ended without reading ${path}`));
  await Promise.race([reached, ended]);
  kit.clock.advance(60_000);
}

/** Files whose read of one path takes `ms` on the harness's clock. */
class SlowRead extends FaultyFiles {
  private readonly slow: () => void;
  private readonly path: string;

  constructor(kit: CliHarness, path: string, ms: number) {
    super(kit.files);
    this.path = path;
    this.slow = () => kit.clock.advance(ms);
  }

  override async read(path: string): Promise<string | undefined> {
    if (path === this.path) {
      this.slow();
    }
    return super.read(path);
  }
}

/** A harness whose session alpha got its start in Claude Code 6900, then ran for a minute. */
async function started(): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  assert.equal((await hook(kit, CLAUDE_SESSION, 'startup')).code, 0);
  kit.clock.advance(60_000);
  return kit;
}

async function givesStart(kit: CliHarness, session: string): Promise<boolean> {
  const result = await hook(kit, session);
  assert.equal(result.code, 0, result.stderr.join('\n'));
  return promptContext(result).includes(MISSED);
}

describe('a prompt after a start hook its host cut (T8093)', () => {
  it('gives the start once, whatever started it', async () => {
    for (const [source, session] of [['clear', CLEARED], ['compact', CLAUDE_SESSION], ['resume', CLAUDE_SESSION]] as const) {
      const kit = await started();
      await cut(kit, session, source);
      const context = promptContext(await hook(kit, session));
      assert.ok(context.startsWith(`teamrig: ${MISSED}`), `${source}: ${context}`);
      assert.ok(context.includes('You are the `alpha` session'), `${source}: ${context}`);
      assert.equal(await givesStart(kit, session), false, `${source}: the second prompt gives none`);
    }
  });

  it('gives it when the hook of a /clear was cut before it marked anything', async () => {
    const kit = await started();
    assert.equal(await givesStart(kit, CLEARED), true);
    assert.equal(await givesStart(kit, CLEARED), false);
  });

  it('gives it at the next prompt when the prompt that was giving it is cut too', async () => {
    const kit = await started();
    await cut(kit, CLEARED);
    assert.equal(await givesStart(kit, CLEARED), true);
  });

  it('gives it after a hook that outlived its time limit, whose output reached no one', async () => {
    const kit = await started();
    await hook(kit, CLEARED, 'clear', new SlowRead(kit, RULES, SESSION_START_LIMIT_MS));
    assert.equal(await givesStart(kit, CLEARED), true);
  });

  it('gives none to a tab whose start hook ran to its end', async () => {
    const kit = await started();
    assert.equal(await givesStart(kit, CLAUDE_SESSION), false);
    await hook(kit, CLEARED, 'clear');
    assert.equal(await givesStart(kit, CLEARED), false);
  });

  it('starts and prompts all the same while the marks cannot be written or read', async () => {
    const unwritable = (kit: CliHarness): Files => new FaultyFiles(kit.files).fail('append', HINTS, systemError('EACCES'));
    const unreadable = (kit: CliHarness): Files => new FaultyFiles(kit.files).fail('read', HINTS, systemError('EBUSY'));
    const fresh = new CliHarness(TEAM);
    const start = await hook(fresh, CLAUDE_SESSION, 'startup', unwritable(fresh));
    assert.equal(start.code, 0, start.stderr.join('\n'));
    assert.ok(start.stdout.join('\n').includes('You are the `alpha` session'), 'the start prints without its marks');
    for (const faulty of [unwritable, unreadable]) {
      const kit = await started();
      const result = await hook(kit, CLEARED, undefined, faulty(kit));
      assert.equal(result.code, 0, result.stderr.join('\n'));
      assert.ok(promptContext(result).includes(MISSED), 'the record that moved tells the missed start alone');
    }
  });

  it('gives none to a headless run of the session, nor while the record cannot be read', async () => {
    const live = new CliHarness(TEAM);
    await new SessionRecordStore(live.files, { sessions: SESSIONS }).write('alpha', { claudePid: 6800, hostSession: 'c0', at: '2030-01-08T09:00:00.000Z' });
    const sessionProcesses = new FakeSessionProcesses(6900)
      .add({ pid: 6900, parentPid: 6800, name: 'claude.exe', commandLine: 'claude -p' })
      .add({ pid: 6800, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });
    const memory = new FakeHostMemory().lists([
      { pid: 6800, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T08:59:00Z') },
      { pid: 6900, parent: 6800, bytes: 1, startedMs: Date.parse('2030-01-08T09:59:00Z') },
    ]);
    const stdin = JSON.stringify({ session_id: CLEARED, cwd: APP, prompt: 'carry on' });
    assert.ok(!promptContext(await live.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin, sessionProcesses, memory })).includes(MISSED));

    const kit = await started();
    const files = new FaultyFiles(kit.files).fail('read', join(SESSIONS, 'alpha.json'), systemError('EACCES'));
    assert.ok(!promptContext(await hook(kit, CLEARED, undefined, files)).includes(MISSED));
  });
});

describe('the handover of a refresh whose start hook was cut (T8093)', () => {
  const storeOf = (kit: CliHarness): RefreshStore => new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });

  /** As `started`, with alpha's handover written and ready for a /clear. */
  async function ready(): Promise<{ kit: CliHarness; store: RefreshStore }> {
    const kit = await started();
    const store = storeOf(kit);
    await store.setState('alpha', { phase: 'ready', task: 'T3', at: new Date(kit.clock.now()).toISOString(), tokens: null, noticed: true, transcript: transcriptOf(CLAUDE_SESSION), claudePid: null });
    return { kit, store };
  }

  it('is pointed at by the next prompt when the hook was cut after it took the refresh', async () => {
    const { kit, store } = await ready();
    await cut(kit, CLEARED, 'clear');
    const taken = await store.state('alpha');
    assert.equal(taken?.phase, 'refreshed');
    const context = promptContext(await hook(kit, CLEARED));
    assert.ok(context.includes(POINTER), context);
    assert.equal((await store.state('alpha'))?.at, taken.at, 'the refresh stays taken when it was');
  });

  it('stays ready when the hook was cut in its slow reads, and the next prompt takes it', async () => {
    const { kit, store } = await ready();
    await cut(kit, CLEARED, 'clear', HANDOVER);
    assert.equal((await store.state('alpha'))?.phase, 'ready');
    const context = promptContext(await hook(kit, CLEARED));
    assert.ok(context.includes(POINTER), context);
    assert.equal((await store.state('alpha'))?.phase, 'refreshed');
  });

  it('is taken at the time its slow reads ended, so the wake beside the hook still answers to it', async () => {
    const { kit, store } = await ready();
    await hook(kit, CLEARED, 'clear', new SlowRead(kit, HANDOVER, 40_000));
    assert.equal((await store.state('alpha'))?.at, new Date(kit.clock.now()).toISOString());
  });

  it('keeps the scheduled jobs a cut hook had already moved to the fresh transcript', async () => {
    const { kit, store } = await ready();
    const moved = { transcript: transcriptOf(CLEARED), crons: [{ id: 'c1', cron: '3 13 * * *', prompt: 'budget check', recurring: true, createdAt: Date.parse('2030-01-08T09:00:00.000Z') }] };
    await store.setCarried('alpha', moved);
    await hook(kit, CLEARED, 'clear');
    assert.deepEqual(await store.carried('alpha'), moved);
  });
});
