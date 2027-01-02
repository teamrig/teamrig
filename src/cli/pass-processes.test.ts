import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness } from '../testing/cli-harness.ts';
import { BUSY_HOLDERS, FakeHostMemory } from '../testing/fake-host-memory.ts';
import { onePassRuntime } from './pass-processes.ts';

const ROWS = [{ pid: 8300, parent: 1, bytes: 1 }];
const TAB = { pid: 8300, parentPid: 1, name: 'node', commandLine: 'node work.mjs' };

describe('onePassRuntime (T8042)', () => {
  it('lists the processes by memory once, for readers at the same time and later ones', async () => {
    const memory = new FakeHostMemory().lists(ROWS);
    const pass = onePassRuntime(new CliHarness().runtime({ memory }));
    assert.deepEqual(await Promise.all([pass.memory.processes(), pass.memory.processes()]), [ROWS, ROWS]);
    assert.deepEqual(await pass.memory.processes(), ROWS);
    assert.equal(memory.processLists, 1);
  });

  it('asks again after a list the host refused, and keeps the first it gives', async () => {
    const memory = new FakeHostMemory().lists(undefined);
    const pass = onePassRuntime(new CliHarness().runtime({ memory }));
    assert.equal(await pass.memory.processes(), undefined);
    memory.lists(ROWS);
    assert.deepEqual(await pass.memory.processes(), ROWS);
    assert.deepEqual(await pass.memory.processes(), ROWS);
    assert.equal(memory.processLists, 2);
  });

  it('lists the session processes once, while a look at one process, its children and the commit charge stay fresh', async () => {
    const kit = new CliHarness();
    kit.sessionProcesses.add(TAB);
    const memory = new FakeHostMemory();
    const pass = onePassRuntime(kit.runtime({ memory }));
    assert.deepEqual(await pass.sessionProcesses.list(), [{ info: TAB }]);
    kit.sessionProcesses.exit(TAB.pid);
    memory.lists([], { usedMb: 10, limitMb: 100 });
    assert.deepEqual(await pass.sessionProcesses.list(), [{ info: TAB }], "the pass's own list");
    assert.equal(await pass.sessionProcesses.describe(TAB.pid), undefined);
    assert.equal(pass.sessionProcesses.alive(TAB.pid), false);
    assert.deepEqual(await pass.sessionProcesses.children(1), []);
    assert.deepEqual(await pass.memory.commit(), { usedMb: 10, limitMb: 100 });
  });

  it('hands every other look and act on to the host, each time it is asked', async () => {
    const kit = new CliHarness();
    kit.sessionProcesses.add(TAB);
    const memory = new FakeHostMemory().readsFree(500, 400).holds(BUSY_HOLDERS).measures({ peakTreeMb: 7 });
    const pass = onePassRuntime(kit.runtime({ memory }));
    assert.deepEqual([pass.memory.freeMb(), pass.memory.freeMb()], [500, 400]);
    assert.equal(pass.memory.totalMb(), memory.total);
    assert.deepEqual([await pass.memory.holders(), await pass.memory.holders()], [BUSY_HOLDERS, BUSY_HOLDERS]);
    assert.equal(memory.holderLooks, 2);
    memory.lists(ROWS);
    const both = { rows: ROWS, holders: BUSY_HOLDERS };
    assert.deepEqual([await pass.memory.processesWithHolders(), await pass.memory.processesWithHolders()], [both, both]);
    assert.equal(memory.processLists, 2);
    assert.deepEqual(await pass.memory.watch(() => TAB.pid, 250).stop(), { peakTreeMb: 7 });
    assert.deepEqual(memory.watches, [{ root: TAB.pid, intervalMs: 250, stopped: true }]);

    const request = { command: 'node', args: ['hook.mjs'], cwd: 'C:/app', env: {}, input: '{}' };
    assert.equal(pass.sessionProcesses.parentPid, kit.sessionProcesses.parentPid);
    assert.deepEqual(await pass.sessionProcesses.lineage(TAB.pid), [TAB]);
    assert.deepEqual(await pass.sessionProcesses.lineageLookup(TAB.pid), { kind: 'listed', lineage: [TAB] });
    assert.deepEqual(await pass.sessionProcesses.feed(request), { kind: 'done' });
    assert.deepEqual(kit.sessionProcesses.fed, [request]);
    assert.deepEqual(await pass.sessionProcesses.end(TAB.pid, 'ask'), { kind: 'ended' });
    assert.deepEqual(kit.sessionProcesses.ends, [{ pid: TAB.pid, how: 'ask' }]);
  });
});
