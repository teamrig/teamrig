import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runawayCensus, type RunawayCensusInput } from './runaway-census.ts';
import type { ListedProcess } from './session-processes.ts';

const HOUR = 3_600_000;
const NOW = 100 * HOUR;
const LIMIT = 1_800_000;

/** A process started `ageH` hours ago that has used `cpuH` hours of CPU. */
function entry(pid: number, parentPid: number, name: string, ageH: number, cpuH = 0, commandLine = name): ListedProcess {
  return { info: { pid, parentPid, name, commandLine }, startedMs: NOW - ageH * HOUR, cpuMs: cpuH * HOUR };
}

function census(listed: readonly ListedProcess[], more: Partial<RunawayCensusInput> = {}) {
  return runawayCensus({ listed, nowMs: NOW, cpuLimitMs: LIMIT, isSessionProcess: ({ name }) => name === 'claude.exe', steps: [], ...more });
}

function summary(listed: readonly ListedProcess[], more: Partial<RunawayCensusInput> = {}) {
  return census(listed, more).map(({ root, hot, reach, aiCliPid, endable }) => ({ root: root.info.pid, hot: hot.map(({ info }) => info.pid), reach, aiCliPid, endable }));
}

const TAB = [entry(10, 1, 'WindowsTerminal.exe', 50), entry(11, 10, 'node.exe', 49, 0, 'node C:\\kit\\main.js launch alpha --team app'), entry(12, 11, 'claude.exe', 48)];

describe('runawayCensus', () => {
  it("roots a hot process at the topmost shell under its AI CLI, and names that AI CLI's process", () => {
    const listed = [...TAB, entry(20, 12, 'bash.exe', 15), entry(21, 20, 'bash.exe', 15), entry(22, 21, 'sed.exe', 15, 14)];
    assert.deepEqual(summary(listed), [{ root: 20, hot: [22], reach: 'ai-cli', aiCliPid: 12, endable: true }]);
  });

  it('names the session of the nearest launcher above the AI CLI, and offers to end nothing under an AI CLI no launcher runs', () => {
    const loop = [entry(20, 12, 'bash.exe', 15), entry(21, 20, 'sed.exe', 15, 14)];
    const nested = [entry(13, 12, 'node.exe', 47, 0, 'node C:\\kit\\main.js launch bravo --team web'), entry(14, 13, 'claude.exe', 46), entry(23, 14, 'bash.exe', 15, 14)];
    const byHand = [entry(11, 1, 'pwsh.exe', 49), entry(12, 11, 'claude.exe', 48), ...loop];
    const read = (listed: readonly ListedProcess[]) => census(listed).map(({ launch, endable }) => [launch, endable]);
    assert.deepEqual(read([...TAB, ...loop]), [[{ session: 'alpha', team: 'app' }, true]]);
    assert.deepEqual(read([...TAB, ...nested]), [[{ session: 'bravo', team: 'web' }, true]]);
    assert.deepEqual(read(byHand), [[undefined, false]]);
  });

  it('gathers the hot processes of one root', () => {
    const listed = [...TAB, entry(20, 12, 'bash.exe', 15), entry(21, 20, 'sed.exe', 15, 14), entry(22, 20, 'node.exe', 15, 13)];
    assert.deepEqual(summary(listed), [{ root: 20, hot: [21, 22], reach: 'ai-cli', aiCliPid: 12, endable: true }]);
  });

  it('roots a hot process whose fork stub is gone at the loop shell it still hangs under', () => {
    const listed = [entry(30, 999, 'bash.exe', 15), entry(31, 30, 'sed.exe', 15, 14)];
    assert.deepEqual(summary(listed), [{ root: 30, hot: [31], reach: 'orphaned-shell', aiCliPid: undefined, endable: true }]);
  });

  it('tells one whose own starter is gone, or whose starter id a later process holds, and never offers to end it', () => {
    const alone = { hot: [31], root: 31, reach: 'starter-gone', aiCliPid: undefined, endable: false };
    assert.deepEqual(summary([entry(31, 999, 'sed.exe', 15, 14)]), [alone]);
    assert.deepEqual(summary([entry(999, 1, 'svchost.exe', 2), entry(31, 999, 'sed.exe', 15, 14)]), [alone]);
  });

  it('takes a process pid 1 adopted as one whose starter is gone', () => {
    const listed = [entry(1, 0, 'systemd', 90), entry(31, 1, 'sed', 15, 14), entry(40, 1, 'bash', 15), entry(41, 40, 'awk', 15, 14)];
    assert.deepEqual(summary(listed).map(({ root, reach }) => [root, reach]), [[31, 'starter-gone'], [40, 'orphaned-shell']]);
  });

  it('counts a shell loop that a full host gives under half a core, and leaves out the queue dispatcher at its usual share', () => {
    const starved = [...TAB, entry(20, 12, 'bash.exe', 10, 3)];
    assert.deepEqual(summary(starved), [{ root: 20, hot: [20], reach: 'ai-cli', aiCliPid: 12, endable: true }]);
    assert.deepEqual(summary([entry(80, 999, 'node.exe', 23.4, 5.13, 'node main.js queue --dispatch')]), []);
  });

  it('leaves out a process under the limit, one busy only at times, and one whose CPU time or start is unknown', () => {
    const { info } = entry(34, 999, 'sed.exe', 1);
    const listed = [entry(31, 999, 'sed.exe', 0.4, 0.4), entry(32, 999, 'msedge.exe', 48, 2), { info, startedMs: NOW - HOUR }, { info: { ...info, pid: 35 }, cpuMs: HOUR }];
    assert.deepEqual(summary(listed), []);
  });

  it('reads the age of a `ps` listing, which gives no start, for the share and for the steps running now', () => {
    const aged = (pid: number, parentPid: number, name: string, ageH: number, cpuH: number): ListedProcess => ({ info: { pid, parentPid, name, commandLine: name }, ageMs: ageH * HOUR, cpuMs: cpuH * HOUR });
    const listed = [aged(1, 0, 'systemd', 90, 0), aged(30, 1, 'bash', 15, 0), aged(31, 30, 'sed', 15, 14), aged(32, 1, 'postgres', 48, 2)];
    const endable = (sinceH: number) => summary(listed, { steps: [{ pid: 70, sinceMs: NOW - sinceH * HOUR }] });
    const orphan = { root: 30, hot: [31], reach: 'orphaned-shell', aiCliPid: undefined };
    assert.deepEqual([endable(5), endable(20)], [[{ ...orphan, endable: true }], [{ ...orphan, endable: false }]]);
  });

  it("leaves out a live program's own child: a service or a desktop program", () => {
    const listed = [entry(50, 999, 'wininit.exe', 90), entry(51, 50, 'services.exe', 90), entry(52, 51, 'MsMpEng.exe', 90, 60)];
    assert.deepEqual(summary(listed), []);
  });

  it("leaves out Windows' idle process, whose CPU time is the time no program ran", () => {
    assert.deepEqual(summary([entry(0, 0, 'System Idle Process', 90, 700)]), []);
  });

  it('leaves out an AI CLI, a launcher, and the terminal and shell an AI CLI runs under', () => {
    const launcher = entry(60, 999, 'node.exe', 48, 47, 'node C:\\kit\\main.js launch alpha --team app');
    const listed = [entry(10, 999, 'WindowsTerminal.exe', 50, 49), entry(11, 10, 'pwsh.exe', 49, 48), entry(12, 11, 'claude.exe', 48, 47), launcher];
    assert.deepEqual(summary(listed), []);
  });

  it("leaves out a running queued step's tree, and does not offer to end an unlinked shell that started while one runs", () => {
    const steps = [{ pid: 70, sinceMs: NOW - 5 * HOUR }];
    const inStep = [...TAB, entry(70, 12, 'node.exe', 90), entry(71, 70, 'bash.exe', 4), entry(72, 71, 'node.exe', 4, 4)];
    assert.deepEqual(summary(inStep, { steps }), []);
    const during = [entry(30, 999, 'bash.exe', 4), entry(31, 30, 'sed.exe', 4, 4)];
    const before = [entry(30, 999, 'bash.exe', 15), entry(31, 30, 'sed.exe', 15, 14)];
    assert.deepEqual([summary(during, { steps })[0]?.endable, summary(before, { steps })[0]?.endable], [false, true]);
  });
});
