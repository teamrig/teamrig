import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../core/guards.ts';
import type { Task } from '../register/fold.ts';
import { storeTaskSpend } from '../testing/budget-hold.ts';
import { CliHarness, TEAM } from '../testing/cli-harness.ts';
import { testTask } from '../testing/task.ts';
import type { StartGate } from '../wake/start-gate.ts';
import { openTeam } from './commands/register-team.ts';
import { readStartGate } from './start-gate.ts';

/** 1% of the week is 10M W, so Improvements' 15% is 150M W. */
const LIMITED: JsonRecord = { ...TEAM, budget: { weeklyLimitW: 1_000_000_000 } };
const IMPROVEMENT = testTask({ id: 'T2', workClass: 'Improvements' });

function tasksOf(...tasks: readonly Task[]): ReadonlyMap<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]));
}

/** The gate `readStartGate` reads in a team on `config`, Improvements past its share, over `tasks`. */
async function gateOf(config: JsonRecord, tasks: ReadonlyMap<string, Task>): Promise<StartGate> {
  const kit = new CliHarness(config);
  await storeTaskSpend(kit, 'alpha', 'T2', 150_000_000);
  const runtime = kit.runtime();
  const { paths, config: read } = await openTeam(runtime, 'read');
  return readStartGate(runtime, paths, read, tasks, kit.clock.now());
}

describe('readStartGate', () => {
  it('names the classes past their share, and reads no goal records while no task carries a prep marker', async () => {
    const gate = await gateOf(LIMITED, tasksOf(IMPROVEMENT));
    assert.deepEqual([...gate.spentClasses], ['Improvements']);
    assert.equal(gate.goals, undefined);
    assert.equal(gate.focus.startHold.mode, 'refuse');
  });

  it("reads the tree's goal records once a task carries a prep marker", async () => {
    const gate = await gateOf(LIMITED, tasksOf(IMPROVEMENT, testTask({ id: 'T3', prepares: { goal: 'G', slice: 1 } })));
    assert.ok(gate.goals instanceof Map);
  });

  it('reads neither the spend nor the goals while the WIP rule is off', async () => {
    const gate = await gateOf({ ...LIMITED, priorities: { startHold: { mode: 'off' } } }, tasksOf(IMPROVEMENT, testTask({ id: 'T3', prepares: { goal: 'G', slice: 1 } })));
    assert.deepEqual([...gate.spentClasses], []);
    assert.equal(gate.goals, undefined);
  });
});
