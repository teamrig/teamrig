import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { HostSource } from '../composition/host-ports.ts';
import { DEFAULT_PRIORITIES } from '../config/defaults.ts';
import { TimeZone } from '../core/zone.ts';
import type { SessionRecord } from '../sessions/record.ts';
import { RefreshStore } from '../refresh/store.ts';
import { HOOKLESS_MS } from '../restore/hookless.ts';
import type { SessionTranscripts, TranscriptFiles } from '../ports/host/index.ts';
import { NO_TASKS_ELSEWHERE } from '../register/tree.ts';
import { CliHarness, APP, AUTO_RESTART_TEAM, CLAUDE_SESSION, KIT, TEAM_HOME, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { SHIPPED_HOST } from '../testing/host.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { replyLine, transcript } from '../testing/transcript-lines.ts';
import { hostPaths } from '../adapters/hosts/claude-code/paths.ts';
import type { RestoreEntry } from '../restore/entry.ts';
import { RestoreRegistry, restoreSessionsDir } from '../restore/registry.ts';
import { FakeShutdownLog, quietRestore } from '../testing/fake-restore.ts';
import { MemoryPathProbe } from '../testing/memory-files.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { dueFactsAt } from './commands/hook-refresh-mod.ts';
import { lastSessionOf } from './commands/rehire.ts';
import { idleVerdictOf, tabActivityNow, type IdleFacts } from './idle-check.ts';
import { isHandedOffJob } from './live-run.ts';
import { readTranscriptTail, sessionTranscriptsOf, transcriptSourceOf, transcriptTailsOf, transcriptsIfKept } from './host.ts';
import { openKit, requireConfig, rosterOf } from './kit.ts';
import { restartStalledWarnings } from './restart-stalled-check.ts';

const HANDLE = 'host-content-session';
const AT = Date.parse('2030-01-08T09:30:00.000Z');
const TEXT = transcript([
  JSON.stringify({ type: 'custom-title', customTitle: 'alpha', sessionId: 'x' }),
  replyLine({ id: 'r1', requestId: 'q1', at: '2030-01-08T09:00:00.000Z', usage: { input: 1_000_000 } }),
  replyLine({ id: 'r2', requestId: 'q2', at: '2030-01-08T09:10:00.000Z', usage: { input: 500_000 } }),
]);

/** A host whose transcript handle is read through `transcriptFiles.content`, never as a path. */
function contentHost(
  initial = TEXT,
  changedAt = AT,
  options: { gone?: boolean } = {},
): { host: HostSource; reads: () => number; fileOfCalls: () => number; contentCalls: () => number } {
  let text = initial;
  let reads = 0;
  let fileOfCalls = 0;
  let contentCalls = 0;
  const gone = options.gone === true;
  const sessions: SessionTranscripts = {
    sessionsSince: async () => [{ hostSession: 'opencode-session', main: [HANDLE], subagents: [] }],
    fileOf: async () => {
      fileOfCalls += 1;
      return gone ? undefined : HANDLE;
    },
    resumeFileOf: async () => HANDLE,
    newestIn: async () => HANDLE,
    lastWriteOf: async () => AT,
    resumeFolderOf: (_transcript, _tail, project) => project,
  };
  const transcriptFiles: TranscriptFiles = {
    of: () => sessions,
    content: () => {
      contentCalls += 1;
      return {
        size: async (handle) => (handle === HANDLE && !gone ? Buffer.byteLength(text, 'utf8') : undefined),
        changedAt: async (handle) => (handle === HANDLE && !gone ? changedAt : undefined),
        read: async (handle, offset, length) => {
          reads += 1;
          if (handle !== HANDLE || gone) {
            throw new Error(`read of unknown handle ${handle}`);
          }
          return new Uint8Array(Buffer.from(text, 'utf8').subarray(offset, offset + length));
        },
      };
    },
  };
  return {
    reads: () => reads,
    fileOfCalls: () => fileOfCalls,
    contentCalls: () => contentCalls,
    host: (given) => ({ ...SHIPPED_HOST(given), transcriptFiles }),
  };
}

function recordedEntry(transcriptPath: string): RestoreEntry {
  return {
    hostSession: '10000000-2222-4333-8444-555555555555',
    projectDir: APP,
    transcriptPath,
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: undefined,
    team: undefined,
    session: undefined,
    state: 'ready',
    createdAt: 1,
    updatedAt: Date.parse('2030-01-08T09:50:00Z'),
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
  };
}

function ok(result: CliResult): readonly string[] {
  assert.equal(result.code, 0, [...result.stdout, ...result.stderr].join('\n'));
  return result.stdout;
}

describe('a host whose transcript handles are not files', () => {
  it('reads and tails the handles its transcriptFiles names through its content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    const runtime = kit.runtime({ host, transcripts: new MemoryTranscripts(), platform: 'linux' });
    const source = transcriptSourceOf(runtime);
    assert.equal(await source.size(HANDLE), Buffer.byteLength(TEXT, 'utf8'));
    assert.equal((await source.read(HANDLE, 0, 11)).toString('utf8'), TEXT.slice(0, 11));
    const tail = await transcriptTailsOf(runtime).readTail(HANDLE, 2000);
    assert.ok(tail?.includes('custom-title'), tail);
    assert.equal(await readTranscriptTail(runtime, HANDLE, 2000), tail);
    assert.equal(await sessionTranscriptsOf(runtime).fileOf('opencode-session', APP), HANDLE);
    assert.ok(reads() > 0);
  });

  it('meters the handle in teamrig budget instead of opening its name as a path', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    const lines = ok(await kit.run(['budget'], { host, transcripts: new MemoryTranscripts(), platform: 'linux' }));
    assert.ok(lines.some((line) => line.includes('app-alpha') && line.includes('1.50M')), lines.join('\n'));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('rolls the handle up through the content reader', async () => {
    const text = transcript([
      JSON.stringify({ type: 'custom-title', customTitle: 'alpha', sessionId: 'x' }),
      replyLine({ id: 'r1', requestId: 'q1', at: '2030-01-07T09:00:00.000Z', usage: { input: 1_000_000 } }),
    ]);
    const { host, reads } = contentHost(text);
    const kit = new CliHarness();
    const lines = ok(await kit.run(['budget', 'rollup', '--from', '2030-01-07', '--to', '2030-01-07'], { host, transcripts: new MemoryTranscripts(), platform: 'linux' }));
    assert.ok(lines.some((line) => line.includes('rows')), lines.join('\n'));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('scans the handle for the skills scorecard through the content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    ok(await kit.run(['skills', 'scorecard'], { host, transcripts: new MemoryTranscripts(), platform: 'linux' }));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('audits memory reads in the handle through the content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    const folder = hostPaths({}, 'linux').memoryFolder?.(USER_HOME, APP);
    assert.ok(folder !== undefined);
    await kit.files.write(join(folder, 'MEMORY.md'), 'the memory\n');
    ok(await kit.run(['memory', 'audit'], { host, transcripts: new MemoryTranscripts(), platform: 'linux' }));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('scans the handle for setup through the content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    ok(await kit.run(['setup', 'scan', '--project', APP], { host, transcripts: new MemoryTranscripts(), platform: 'linux' }));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('reads the handle for doctor context through the content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    ok(await kit.run(['doctor'], { host, transcripts: new MemoryTranscripts(), platform: 'linux' }));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('reads the handle for due refresh facts through the content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    const runtime = kit.runtime({ host, transcripts: new MemoryTranscripts(), platform: 'linux' });
    const facts = await dueFactsAt(runtime, { handover: async () => undefined }, 'alpha', HANDLE);
    assert.equal(facts.handover, undefined);
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('measures a rehired session and an idle tab from the handle through the content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    const runtime = kit.runtime({ host, transcripts: new MemoryTranscripts(), platform: 'linux' });
    const last = await lastSessionOf(runtime, 'opencode-session', APP);
    assert.equal(last?.changedAt, AT);
    assert.equal(last?.tokens, 500_000);
    const before = reads();
    const activity = await tabActivityNow(runtime, { claudePid: 4242, hostSession: 'opencode-session', at: '2030-01-08T08:00:00.000Z' }, APP);
    assert.notEqual(activity, undefined);
    assert.ok(reads() > before, 'the content reader was never used');
  });

  it('reads the handle when restore checks a recorded session', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    const entry: RestoreEntry = {
      hostSession: '10000000-2222-4333-8444-555555555555',
      projectDir: APP,
      transcriptPath: HANDLE,
      entrypoint: 'cli',
      sessionKind: undefined,
      pid: undefined,
      team: undefined,
      session: undefined,
      state: 'ready',
      createdAt: 1,
      updatedAt: Date.parse('2030-01-08T09:50:00Z'),
      restoreAttempts: 0,
      restoredAt: undefined,
      endedAt: undefined,
      endReason: undefined,
    };
    await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write(entry);
    ok(
      await kit.run(['restore'], {
        host,
        transcripts: new MemoryTranscripts(),
        platform: 'linux',
        probe: new MemoryPathProbe(kit.files),
        restore: { ...quietRestore(), shutdowns: new FakeShutdownLog({ start: Date.parse('2030-01-08T09:55:00Z'), end: Date.parse('2030-01-08T10:00:00Z') }) },
      }),
    );
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('keeps a live OpenCode handle when restore checks a recorded session', async () => {
    const { host, reads, fileOfCalls } = contentHost();
    const kit = new CliHarness();
    await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write(recordedEntry(HANDLE));
    ok(
      await kit.run(['restore'], {
        host,
        transcripts: new MemoryTranscripts(),
        platform: 'linux',
        probe: new MemoryPathProbe(kit.files),
        restore: { ...quietRestore(), shutdowns: new FakeShutdownLog({ start: Date.parse('2030-01-08T09:55:00Z'), end: Date.parse('2030-01-08T10:00:00Z') }) },
      }),
    );
    assert.ok(reads() > 0, 'the content reader was never used');
    assert.equal(fileOfCalls(), 0, 'the stored live handle was kept rather than looked up again');
  });

  it('drops a gone OpenCode handle when restore checks a recorded session', async () => {
    const { host, reads, fileOfCalls } = contentHost(TEXT, AT, { gone: true });
    const kit = new CliHarness();
    await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write(recordedEntry(HANDLE));
    ok(
      await kit.run(['restore'], {
        host,
        transcripts: new MemoryTranscripts(),
        platform: 'linux',
        probe: new MemoryPathProbe(kit.files),
        restore: { ...quietRestore(), shutdowns: new FakeShutdownLog({ start: Date.parse('2030-01-08T09:55:00Z'), end: Date.parse('2030-01-08T10:00:00Z') }) },
      }),
    );
    assert.ok(fileOfCalls() > 0, 'a gone stored handle is dropped and the host lookup runs');
    assert.equal(reads(), 0, 'the gone handle was never read');
  });

  it('reads a hookless restore entry handle through the content reader', async () => {
    const kit = new CliHarness();
    const now = kit.clock.now();
    const hookAt = now - 2 * HOOKLESS_MS;
    const replyAt = new Date(now - 10 * 60_000).toISOString();
    const { host, reads, contentCalls } = contentHost(transcript([replyLine({ at: replyAt, usage: { input: 1_000 } })]), now);
    const entry: RestoreEntry = {
      hostSession: '10000000-2222-4333-8444-555555555555',
      projectDir: APP,
      transcriptPath: HANDLE,
      entrypoint: 'cli',
      sessionKind: undefined,
      pid: undefined,
      team: 'app',
      session: 'alpha',
      state: 'working',
      createdAt: hookAt,
      updatedAt: hookAt,
      restoreAttempts: 0,
      restoredAt: undefined,
      endedAt: undefined,
      endReason: undefined,
    };
    await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write(entry);
    const result = await kit.run(['hook', 'stop'], {
      host,
      transcripts: new MemoryTranscripts(),
      platform: 'linux',
      env: { TEAMRIG_SESSION: 'bravo' },
      stdin: JSON.stringify({ hook_event_name: 'Stop', session_id: CLAUDE_SESSION, cwd: APP, stop_hook_active: false }),
    });
    assert.equal(result.code, 0, [...result.stdout, ...result.stderr].join('\n'));
    assert.ok(reads() > 0, 'the content reader was never used');
    assert.equal(contentCalls(), 1, 'findHooklessTabs builds one source for the whole pass');
    assert.match(kit.files.get(join(TEAM_HOME, 'state', 'inbox', 'lead.md')) ?? '', /HOOKLESS alpha:/);
  });

  it('reads a saved session record handle for a handed-off job through the content reader', async () => {
    const { host, reads } = contentHost();
    const kit = new CliHarness();
    const runtime = kit.runtime({ host, transcripts: new MemoryTranscripts(), platform: 'linux' });
    const live = {
      pid: 4242,
      tree: new Set([4242]),
      record: { claudePid: 4242, hostSession: 'opencode-session', at: '2030-01-08T08:00:00.000Z', transcript: HANDLE },
    };
    assert.equal(await isHandedOffJob(runtime, live, 4242), false);
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('reads a refresh state handle for carried jobs at a fresh start through the content reader', async () => {
    const kit = new CliHarness();
    const now = kit.clock.now();
    const { host, reads } = contentHost(TEXT, now);
    const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'ready', task: null, at: new Date(now).toISOString(), tokens: null, noticed: true, transcript: HANDLE, claudePid: null });
    const result = await kit.run(['hook', 'session-start'], {
      host,
      transcripts: new MemoryTranscripts(),
      platform: 'linux',
      env: { TEAMRIG_SESSION: 'alpha' },
      stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, source: 'clear' }),
    });
    assert.equal(result.code, 0, [...result.stdout, ...result.stderr].join('\n'));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('reads a saved restart request handle through the content reader', async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const now = kit.clock.now();
    const turnEnd = JSON.stringify({ type: 'system', subtype: 'turn_duration' });
    const { host, reads } = contentHost(`${TEXT}${turnEnd}\n`, now);
    const store = new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    const at = new Date(now - 1_000).toISOString();
    await store.setState('alpha', { phase: 'ready', task: 'T3', at, tokens: null, noticed: true, transcript: null, claudePid: null });
    await store.setRestart('alpha', { phase: 'pending', at, pid: 4100, hostSession: CLAUDE_SESSION, transcript: HANDLE, cwd: APP, supervised: true, effort: null });
    const processes = new FakeSessionProcesses()
      .add({ pid: 4000, parentPid: 1, name: 'powershell.exe', commandLine: `powershell -NoExit -Command claude --resume ${CLAUDE_SESSION}` })
      .add({ pid: 4100, parentPid: 4000, name: 'claude.exe', commandLine: `claude --resume ${CLAUDE_SESSION}` });
    const result = await kit.run(['restart', 'alpha', '--team', 'app', '--at', at, '--project', APP], {
      host,
      transcripts: new MemoryTranscripts(),
      platform: 'win32',
      sessionProcesses: processes,
    });
    assert.equal(result.code, 0, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, ['RESTARTED app-alpha in the same tab']);
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('reads a ready state handle for the stalled-restart check through the content reader', async () => {
    const kit = new CliHarness(AUTO_RESTART_TEAM);
    const now = kit.clock.now();
    const { host, reads } = contentHost(TEXT, now);
    const runtime = kit.runtime({ host, transcripts: new MemoryTranscripts(), platform: 'linux' });
    const open = await openKit(runtime, 'app');
    const config = requireConfig(open, runtime, 'read');
    const store = new RefreshStore(kit.files, open.paths);
    await store.setState('bravo', { phase: 'ready', task: 'T4', at: '2030-01-08T09:30:00.000Z', tokens: 150_000, noticed: true, transcript: HANDLE, claudePid: null });
    const warnings = await restartStalledWarnings(
      transcriptsIfKept(runtime),
      kit.files,
      transcriptTailsOf(runtime),
      async () => false,
      open.paths,
      config,
      TimeZone.UTC,
      now,
    );
    assert.ok(warnings.some((warning) => warning.text.includes('RESTART-STALLED app/bravo')), warnings.map((warning) => warning.text).join('\n'));
    assert.ok(reads() > 0, 'the content reader was never used');
  });

  it('reads a running record handle for background work through the content reader', async () => {
    const kit = new CliHarness();
    const now = kit.clock.now();
    const at = (minutesAgo: number): string => new Date(now - minutesAgo * 60_000).toISOString();
    const background = `${JSON.stringify({
      type: 'assistant',
      isSidechain: false,
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: {} }] },
    })}\n${JSON.stringify({
      type: 'user',
      timestamp: at(80),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_agent', content: 'started' }] },
      toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' },
    })}\n${replyLine({ at: at(75), usage: { input: 2, cacheRead: 39_998, output: 50 } })}\n`;
    const { host, reads } = contentHost(background, now);
    const runtime = kit.runtime({ host, transcripts: new MemoryTranscripts(), platform: 'linux' });
    const open = await openKit(runtime, 'app');
    const config = requireConfig(open, runtime, 'read');
    const roster = await rosterOf(runtime, open, config);
    const record: SessionRecord = { claudePid: 4242, hostSession: 'opencode-session', at: at(80), transcript: HANDLE };
    const facts: IdleFacts = {
      records: new Map([['alpha', record]]),
      places: [{ id: 'alpha', state: 'running', claudePid: 4242, treeMb: 1, committedMb: undefined }],
      tasks: new Map(),
      elsewhere: NO_TASKS_ELSEWHERE,
      asks: new Map(),
      meetings: [],
      readyHandovers: new Set(),
      queued: new Map(),
      woken: {},
      reopens: new Map(),
      startGate: { focus: DEFAULT_PRIORITIES, ownerSource: 'owner', spentClasses: new Set(), goals: undefined },
      now,
      zone: TimeZone.UTC,
    };
    const verdict = await idleVerdictOf(runtime, config, roster, facts, 'alpha', { maxPriority: 0, project: APP });
    assert.equal(verdict.kind, 'keep');
    assert.match(verdict.kind === 'keep' ? verdict.why : '', /still runs background work its transcript shows/);
    assert.ok(reads() > 0, 'the content reader was never used');
  });
});
