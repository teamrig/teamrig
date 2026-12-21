import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { launchedRunsOf } from './launched-runs.ts';
import type { ListedProcess, ProcessInfo } from './session-processes.ts';

function entry(pid: number, parentPid: number, name: string, commandLine: string, startedMs?: number): ListedProcess {
  const info = { pid, parentPid, name, commandLine };
  return startedMs === undefined ? { info } : { info, startedMs };
}

const isHost = (process: ProcessInfo): boolean => /^claude(\.exe)?$/i.test(process.name);
const launch = (session: string, team?: string): string => `node C:\\kit\\bin\\session-launch.mjs launch ${session}${team === undefined ? '' : ` --team ${team}`} --host claude-code`;
const WHO = { session: 'cloud', team: 'app' };
const terminal = entry(10, 1, 'WindowsTerminal.exe', 'wt', 100);

describe('launchedRunsOf', () => {
  it('finds both tabs of a session that runs twice, earliest first, whatever its record says (T7569)', () => {
    const listed = [
      terminal,
      entry(40, 10, 'node.exe', launch('cloud', 'app'), 400),
      entry(41, 40, 'claude.exe', 'claude --name app-cloud', 410),
      entry(20, 10, 'node.exe', launch('cloud', 'app'), 200),
      entry(21, 20, 'claude.exe', 'claude --name app-cloud', 210),
    ];
    assert.deepEqual(
      launchedRunsOf(listed, WHO, isHost).map((run) => [run.launcher.pid, run.host.pid]),
      [
        [20, 21],
        [40, 41],
      ],
    );
  });

  it("takes the tab's own AI CLI, not a claude -p it ran, nor a short-lived step that is no host", () => {
    const listed = [terminal, entry(20, 10, 'node.exe', launch('cloud', 'app'), 200), entry(21, 20, 'claude.exe', 'claude', 210), entry(22, 21, 'claude.exe', 'claude -p hi', 220)];
    assert.deepEqual(
      launchedRunsOf(listed, WHO, isHost).map((run) => run.host.pid),
      [21],
    );
    const between = [terminal, entry(20, 10, 'node.exe', launch('cloud', 'app'), 200), entry(23, 20, 'node.exe', `${launch('cloud', 'app')} --step`, 230)];
    assert.deepEqual(launchedRunsOf(between, WHO, isHost), [], 'a launcher between two starts runs no tab');
  });

  it("leaves out another session's, another team's, and counts a launcher that names no team", () => {
    const listed = [
      terminal,
      entry(20, 10, 'node.exe', launch('other', 'app'), 200),
      entry(21, 20, 'claude.exe', 'claude', 210),
      entry(30, 10, 'node.exe', launch('cloud', 'shop'), 300),
      entry(31, 30, 'claude.exe', 'claude', 310),
      entry(40, 10, 'node.exe', launch('cloud'), 400),
      entry(41, 40, 'claude.exe', 'claude', 410),
    ];
    assert.deepEqual(
      launchedRunsOf(listed, WHO, isHost).map((run) => run.launcher.pid),
      [40],
    );
  });

  it('sorts a launcher of unknown start after the known ones, then by pid', () => {
    const listed = [
      entry(60, 1, 'node', launch('cloud', 'app')),
      entry(61, 60, 'claude', 'claude'),
      entry(50, 1, 'node', launch('cloud', 'app')),
      entry(51, 50, 'claude', 'claude'),
      entry(70, 1, 'node', launch('cloud', 'app'), 700),
      entry(71, 70, 'claude', 'claude', 710),
    ];
    assert.deepEqual(
      launchedRunsOf(listed, WHO, isHost).map((run) => run.launcher.pid),
      [70, 50, 60],
    );
  });
});
