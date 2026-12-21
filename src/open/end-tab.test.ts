import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { END_WAIT_MS, endAndWait, SHELL_RECHECK_MS, tabProcessOf, workCutOffBy, type TabEnder } from './end-tab.ts';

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
