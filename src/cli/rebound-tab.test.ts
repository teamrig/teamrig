import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { SessionLog, type CloseRecord } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { APP, CLAUDE_SESSION, CliHarness, TEAM, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakePathProbe, FakeProcesses } from '../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { EXIT } from './runtime.ts';

// #3846: after a resume or a restart in a new process, `sessions`, `open` and a wake read the same live tab.

const SESSIONS = join(TEAM_HOME, 'state', 'sessions');
const LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');
/** Alpha's process before, ended since, and the one its tab runs in now. */
const ENDED = 6800;
const LIVE = 6900;
const CLOSED: CloseRecord = { kind: 'close', session: 'alpha', by: 'idle-pass', at: '2030-01-08T09:30:00.000Z', hostSession: CLAUDE_SESSION, idleMinutes: 63, freedMb: 1600, folder: APP };

/** A host that runs only alpha's new process, its start hook's parent. */
function liveHost(processes: FakeProcesses): RunOptions {
  return {
    processes,
    platform: 'win32',
    probe: new FakePathProbe({ folders: [APP] }),
    sessionProcesses: new FakeSessionProcesses(LIVE).add({ pid: LIVE, parentPid: 1, name: 'claude.exe', commandLine: 'claude' }),
    memory: new FakeHostMemory().lists([{ pid: LIVE, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T09:59:00.000Z') }]),
  };
}

describe('a session started again in a new process (T7746)', () => {
  for (const source of ['resume', 'startup']) {
    for (const closed of [false, true]) {
      it(`records the live process on a ${source} after ${closed ? 'a close by the idle pass' : 'its process ended by itself'}, and every reader names it`, async () => {
        const kit = new CliHarness(TEAM);
        const store = new SessionRecordStore(kit.files, { sessions: SESSIONS });
        await store.write('alpha', { claudePid: ENDED, hostSession: CLAUDE_SESSION, at: '2030-01-08T08:00:00.000Z' });
        if (closed) {
          await new SessionLog(kit.files, LOG).append(CLOSED);
        }
        const processes = new FakeProcesses();
        const stdin = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, source });
        const started = await kit.run(['hook', 'session-start'], { ...liveHost(processes), env: { TEAMRIG_SESSION: 'alpha' }, stdin });
        assert.equal(started.code, EXIT.ok, started.stderr.join('\n'));
        assert.equal((await store.read('alpha'))?.claudePid, LIVE);

        const sessions = await kit.run(['sessions'], liveHost(processes));
        assert.match(sessions.stdout.join('\n'), new RegExp(`^alpha app-alpha: running in AI CLI process ${LIVE}, `, 'm'));

        const open = await kit.run(['open', 'alpha'], liveHost(processes));
        assert.equal(open.code, EXIT.refused);
        assert.match(open.stdout.join('\n'), new RegExp(`already runs in Claude Code process ${LIVE},`));

        const wake = await kit.run(['inbox', 'add', '--session', 'lead', '--to', 'alpha', '--text', 'Re-confirm #169 now.', '--wake', 'now'], liveHost(processes));
        assert.match(wake.stdout.join('\n'), /^WAKES alpha if its tab is idle/m);
        assert.doesNotMatch(wake.stdout.join('\n'), /AWAY|CLOSED|REOPENS/);
        assert.deepEqual(processes.hidden.filter(({ args }) => args[1] === 'idle-open'), [], 'no second tab is started');
      });
    }
  }
});
