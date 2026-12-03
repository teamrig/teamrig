import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bareHost } from '../testing/bare-host.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { hostHooking, hostRunning } from '../testing/host.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import type { SessionRun } from '../open/session-processes.ts';
import { hookParentSession, hookSession, hostSessionAbove, hostSessionRunOf, type SessionProcessRuntime } from './session-process.ts';

describe('hookSession', () => {
  /** A hook (this run) started by the shell 11 under Codex, process 10. */
  function hookOf(hookParent: 'session' | 'shell' | undefined): { runtime: SessionProcessRuntime; processes: FakeSessionProcesses } {
    const processes = new FakeSessionProcesses(11).add({ pid: 10, parentPid: 1, name: 'codex', commandLine: 'codex' }).add({ pid: 11, parentPid: 10, name: 'cmd.exe', commandLine: 'cmd /C hook' });
    return { runtime: { host: hostHooking(hookParent, 'codex'), shippedHosts: {}, env: {}, platform: 'win32', sessionProcesses: processes }, processes };
  }

  it("takes the hook's parent, listing no process, where the host starts its hooks from its session", async () => {
    const { runtime, processes } = hookOf('session');
    assert.deepEqual([hookParentSession(runtime), await hookSession(runtime)], [11, 11]);
    assert.deepEqual(processes.lineages, []);
  });

  it('finds the host program above the shell the host ran the hook in, never the shell, which ends with the hook (T6195)', async () => {
    for (const hookParent of ['shell', undefined] as const) {
      const { runtime } = hookOf(hookParent);
      assert.deepEqual([hookParentSession(runtime), await hookSession(runtime)], [undefined, 10], String(hookParent));
    }
  });
});

const SHIPPED = 41;
const OTHER = 42;
const EDITOR = 43;
const GONE = 44;

function processes(): FakeSessionProcesses {
  return new FakeSessionProcesses()
    .add({ pid: SHIPPED, parentPid: 1, name: 'claude.exe', commandLine: '' })
    .add({ pid: OTHER, parentPid: 1, name: 'agent-desk', commandLine: 'agent-desk --resume' })
    .add({ pid: EDITOR, parentPid: 1, name: 'notepad.exe', commandLine: '' });
}

function runtimeOf(pick: Pick<SessionProcessRuntime, 'host' | 'shippedHosts'>): SessionProcessRuntime {
  return { ...pick, env: {}, platform: 'linux', sessionProcesses: processes() };
}

async function running(runtime: SessionProcessRuntime): Promise<SessionRun[]> {
  return Promise.all([SHIPPED, OTHER, EDITOR, GONE, undefined].map((pid) => hostSessionRunOf(runtime, pid)));
}

describe('hostSessionAbove', () => {
  /** A hook (this run) started by the shell 11 under the program `name` as process 10. */
  function under(name: string, pick: Pick<SessionProcessRuntime, 'host' | 'shippedHosts'>): SessionProcessRuntime {
    const sessionProcesses = new FakeSessionProcesses(11).add({ pid: 10, parentPid: 1, name, commandLine: name }).add({ pid: 11, parentPid: 10, name: 'bash', commandLine: 'bash -c hook' });
    return { ...pick, env: {}, platform: 'linux', sessionProcesses };
  }

  it("finds the shipped host's session this run was started under, past the shell between, whatever host the run works in", async () => {
    const { host, shippedHosts } = quietWorld();
    assert.equal(await hostSessionAbove(under('claude', { host, shippedHosts })), 10);
    assert.equal(await hostSessionAbove(under('claude', { host: hostRunning('agent-desk'), shippedHosts })), 10);
  });

  it("finds the running host's session by the program that host names, which no other host takes for one", async () => {
    const { host, shippedHosts } = quietWorld();
    assert.equal(await hostSessionAbove(under('agent-desk', { host: hostRunning('agent-desk'), shippedHosts })), 10);
    assert.equal(await hostSessionAbove(under('agent-desk', { host, shippedHosts })), undefined);
  });
});

describe('hostSessionRunOf', () => {
  it("tells a pid running a shipped host's session from another program's, a gone one and none", async () => {
    const { host, shippedHosts } = quietWorld();
    assert.deepEqual(await running(runtimeOf({ host, shippedHosts })), ['session', 'other', 'other', 'other', 'other']);
  });

  it('counts the program of the host the run works in beside the shipped ones', async () => {
    const { shippedHosts } = quietWorld();
    assert.deepEqual(await running(runtimeOf({ host: hostRunning('agent-desk'), shippedHosts })), ['session', 'session', 'other', 'other', 'other']);
  });

  it('counts a shipped host\'s session on a host that tells nothing of its own, and none where no host tells of any', async () => {
    const { shippedHosts } = quietWorld();
    const bare = (): ReturnType<typeof bareHost> => bareHost();
    assert.deepEqual(await running(runtimeOf({ host: bare, shippedHosts })), ['session', 'other', 'other', 'other', 'other']);
    assert.deepEqual(await running(runtimeOf({ host: bare, shippedHosts: {} })), ['other', 'other', 'other', 'other', 'other']);
  });
});
