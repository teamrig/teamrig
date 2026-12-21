import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { END_WAIT_MS, endAndWait, endTab, keepShellOf, SHELL_RECHECK_MS, tabProcessOf, workCutOffBy, type TabEnder } from './end-tab.ts';
import { keepShellArgv } from './tab-shell.ts';

const CLAUDE = { pid: 8100, parentPid: 8000, name: 'claude.exe', commandLine: 'claude --resume 1' };
const TAB = { pid: 8000, parentPid: 7900, name: 'powershell.exe', commandLine: 'powershell -NoExit -Command claude --resume 1' };

function enderOf(processes: FakeSessionProcesses, platform: NodeJS.Platform = 'win32', hostPrograms: readonly string[] = ['claude']): TabEnder & { readonly clock: FakeClock } {
  const clock = new FakeClock('2030-01-08T10:00:00.000Z');
  return { processes, clock, sleep: clock.sleep, platform, hostPrograms };
}

describe('ending a tab', () => {
  it('ends the tab shell on Windows and Claude Code itself elsewhere', async () => {
    const processes = new FakeSessionProcesses().add(TAB).add(CLAUDE);
    assert.equal(await tabProcessOf(enderOf(processes), CLAUDE), TAB.pid);
    assert.equal(await tabProcessOf(enderOf(processes, 'linux'), CLAUDE), CLAUDE.pid);
    const plainParent = new FakeSessionProcesses().add({ ...TAB, commandLine: 'powershell' }).add(CLAUDE);
    assert.equal(await tabProcessOf(enderOf(plainParent), CLAUDE), CLAUDE.pid, 'a shell that did not start Claude Code is not its tab');
  });

  it("tells the tab shell by any program the hosts start a session with, and by no host's program it was not told", async () => {
    const DESK = { ...CLAUDE, name: 'agent-desk.exe', commandLine: 'agent-desk --resume 1' };
    const processes = new FakeSessionProcesses().add({ ...TAB, commandLine: 'pwsh -NoExit -Command Agent-Desk --resume 1' }).add(DESK);
    assert.equal(await tabProcessOf(enderOf(processes, 'win32', ['claude', 'agent-desk']), DESK), TAB.pid);
    assert.equal(await tabProcessOf(enderOf(processes), DESK), DESK.pid, 'a shell running a program no host names is not its tab');
    assert.equal(await tabProcessOf(enderOf(new FakeSessionProcesses().add(TAB).add(CLAUDE), 'win32', []), CLAUDE), CLAUDE.pid, 'no host told, no tab shell');
  });

  it("tells the tab shell only by a host's program named as a whole word", async () => {
    const agy = ['agy'];
    const strategy = new FakeSessionProcesses().add({ ...TAB, commandLine: 'pwsh -NoExit -Command strategy --resume 1' }).add(CLAUDE);
    assert.equal(await tabProcessOf(enderOf(strategy, 'win32', agy), CLAUDE), CLAUDE.pid, 'agy inside strategy is not agy');
    const byPath = new FakeSessionProcesses().add({ ...TAB, commandLine: 'pwsh -NoExit -Command "C:\\Tools\\Claude.exe" --resume 1' }).add(CLAUDE);
    assert.equal(await tabProcessOf(enderOf(byPath), CLAUDE), TAB.pid, 'a quoted path ending in the program names it');
    assert.equal(await tabProcessOf(enderOf(new FakeSessionProcesses().add(TAB).add(CLAUDE)), CLAUDE), TAB.pid, 'the bare name after -Command names it');
    const longer = new FakeSessionProcesses().add({ ...TAB, commandLine: 'pwsh -NoExit -Command claude-helper.exe' }).add(CLAUDE);
    assert.equal(await tabProcessOf(enderOf(longer), CLAUDE), CLAUDE.pid, 'a longer name starting with the program is another program');
    assert.equal(await tabProcessOf(enderOf(new FakeSessionProcesses().add(TAB).add(CLAUDE), 'win32', ['']), CLAUDE), CLAUDE.pid, 'an empty program names nothing');
  });

  it('asks first, forces a process that outlives the wait, and says when even that fails', async () => {
    const processes = new FakeSessionProcesses().add(CLAUDE).linger(CLAUDE.pid);
    const ender = enderOf(processes);
    assert.equal(await endAndWait(ender, CLAUDE.pid, CLAUDE.pid), undefined);
    assert.deepEqual(processes.ends, [
      { pid: CLAUDE.pid, how: 'ask' },
      { pid: CLAUDE.pid, how: 'force' },
    ]);
    assert.ok(ender.clock.now() - Date.parse('2030-01-08T10:00:00.000Z') >= END_WAIT_MS, 'it waited before forcing');
    const failing = new FakeSessionProcesses().add(CLAUDE).failEnd(CLAUDE.pid, 'access denied');
    assert.equal(await endAndWait(enderOf(failing), CLAUDE.pid, CLAUDE.pid), `could not end process ${CLAUDE.pid}: access denied`);
  });

  it('counts a command shell still there on a second look as work an end would cut off', async () => {
    const shell = { pid: 8200, parentPid: CLAUDE.pid, name: 'bash.exe', commandLine: 'bash -c npm test' };
    const busy = enderOf(new FakeSessionProcesses().add(CLAUDE).add(shell));
    assert.equal(await workCutOffBy(busy, CLAUDE), `ending its AI CLI would also end the background shells it runs (pid ${shell.pid})`);
    assert.deepEqual(busy.clock.sleeps, [SHELL_RECHECK_MS]);
    const mcp = { pid: 8300, parentPid: CLAUDE.pid, name: 'cmd.exe', commandLine: 'cmd /c npx server' };
    assert.equal(await workCutOffBy(enderOf(new FakeSessionProcesses().add(CLAUDE).add(mcp)), CLAUDE), undefined, 'an MCP server under cmd ends with the session anyway');
    const hidden = enderOf(new FakeSessionProcesses().add(CLAUDE).hideChildren());
    assert.equal(await workCutOffBy(hidden, CLAUDE), `teamrig could not list what its AI CLI (${CLAUDE.pid}) runs`);
  });

  it('takes no second look that would end past its look deadline, and counts the shells seen once as lasting (#2901)', async () => {
    const shell = { pid: 8200, parentPid: CLAUDE.pid, name: 'bash.exe', commandLine: 'bash -c npm test' };
    const late = enderOf(new FakeSessionProcesses().add(CLAUDE).add(shell));
    const near = { ...late, lookDeadline: late.clock.now() + SHELL_RECHECK_MS - 1 };
    assert.equal(await workCutOffBy(near, CLAUDE), `ending its AI CLI may also end the background shells it runs (pid ${shell.pid}), and no time was left for a second look`);
    assert.deepEqual(late.clock.sleeps, [], 'no wait for a look it will not take');
    const inTime = enderOf(new FakeSessionProcesses().add(CLAUDE).add(shell));
    const room = { ...inTime, lookDeadline: inTime.clock.now() + SHELL_RECHECK_MS };
    assert.equal(await workCutOffBy(room, CLAUDE), `ending its AI CLI would also end the background shells it runs (pid ${shell.pid})`);
    assert.deepEqual(inTime.clock.sleeps, [SHELL_RECHECK_MS], 'a look that ends by the deadline is taken');
    const quiet = enderOf(new FakeSessionProcesses().add(CLAUDE));
    assert.equal(await workCutOffBy({ ...quiet, lookDeadline: quiet.clock.now() - 1 }, CLAUDE), undefined, 'no shell needs no second look, deadline or not');
  });
});

describe('ending a tab open.tabShell keeps open (T7481)', () => {
  const LAUNCH = ['node', '/kit/bin/session-launch.mjs', 'launch', 'alpha', '--team', 'app'];
  const WIN_KEEP = { pid: 7900, parentPid: 7800, name: 'powershell.exe', commandLine: keepShellArgv('powershell', LAUNCH).join(' ') };
  const POSIX_KEEP = { pid: 7900, parentPid: 7800, name: 'bash', commandLine: keepShellArgv('bash', LAUNCH).join(' ') };
  const LAUNCHER = { pid: 8000, parentPid: 7900, name: 'node.exe', commandLine: LAUNCH.join(' ') };
  const UNDER_LAUNCHER = { ...CLAUDE, parentPid: LAUNCHER.pid };

  it('finds the keep-shell above the launcher, and none for a tab without one or a lineage the system would not give', async () => {
    assert.equal(await keepShellOf(enderOf(new FakeSessionProcesses().add(WIN_KEEP).add(LAUNCHER).add(UNDER_LAUNCHER)), CLAUDE.pid), WIN_KEEP.pid);
    assert.equal(await keepShellOf(enderOf(new FakeSessionProcesses().add(LAUNCHER).add(UNDER_LAUNCHER)), CLAUDE.pid), undefined);
    assert.equal(await keepShellOf(enderOf(new FakeSessionProcesses().add(TAB).add(CLAUDE)), CLAUDE.pid), undefined, 'a hand-reopened tab shell runs no launch');
    const blind = new FakeSessionProcesses().add(WIN_KEEP).add(LAUNCHER).add(UNDER_LAUNCHER).hideLineage();
    assert.equal(await keepShellOf(enderOf(blind), CLAUDE.pid), undefined);
  });

  for (const [platform, keep] of [['win32', WIN_KEEP], ['linux', POSIX_KEEP]] as const) {
    it(`on ${platform} ends the keep-shell first, so the tab closes with its AI CLI`, async () => {
      const processes = new FakeSessionProcesses().add(keep).add(LAUNCHER).add(UNDER_LAUNCHER);
      const ender = enderOf(processes, platform);
      assert.equal(await endTab(ender, await tabProcessOf(ender, UNDER_LAUNCHER), CLAUDE.pid), undefined);
      assert.deepEqual(processes.ends, [{ pid: keep.pid, how: 'ask' }]);
      assert.deepEqual([keep.pid, LAUNCHER.pid, CLAUDE.pid].map((pid) => processes.alive(pid)), [false, false, false]);
    });
  }

  it('still ends the AI CLI when the keep-shell end leaves it running, as an end that reaches one process alone does', async () => {
    const processes = new FakeSessionProcesses().add(POSIX_KEEP).add(UNDER_LAUNCHER).add(LAUNCHER);
    // An end that reaches the shell alone (POSIX signals one process): the AI CLI outlives it once.
    let outlived = false;
    processes.whenEnded((pid) => {
      if (pid === CLAUDE.pid && !outlived) {
        outlived = true;
        processes.add(UNDER_LAUNCHER);
      }
    });
    const ender = enderOf(processes, 'linux');
    assert.equal(await endTab(ender, CLAUDE.pid, CLAUDE.pid), undefined);
    assert.deepEqual(processes.ends, [{ pid: POSIX_KEEP.pid, how: 'ask' }, { pid: CLAUDE.pid, how: 'ask' }]);
  });

  it('says why when the keep-shell will not end, and leaves the AI CLI running', async () => {
    const processes = new FakeSessionProcesses().add(WIN_KEEP).add(LAUNCHER).add(UNDER_LAUNCHER).failEnd(WIN_KEEP.pid, 'Access is denied');
    assert.equal(await endTab(enderOf(processes), CLAUDE.pid, CLAUDE.pid), `could not end process ${WIN_KEEP.pid}: Access is denied`);
    assert.ok(processes.alive(CLAUDE.pid));
  });

  it('ends as before a tab with no keep-shell', async () => {
    const processes = new FakeSessionProcesses().add(TAB).add(CLAUDE);
    const ender = enderOf(processes);
    assert.equal(await endTab(ender, await tabProcessOf(ender, CLAUDE), CLAUDE.pid), undefined);
    assert.deepEqual(processes.ends, [{ pid: TAB.pid, how: 'ask' }]);
  });
});
