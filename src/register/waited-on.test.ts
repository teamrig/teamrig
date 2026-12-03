import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import { NO_TASKS_ELSEWHERE } from './tree.ts';
import { waitedOnByOthers } from './waited-on.ts';

function tasksOf(...tasks: readonly Task[]): ReadonlyMap<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]));
}

// beta waits on alpha's T1, nobody on T2.
const RECHECK = testTask({ id: 'T1', status: 'waiting', waits: [{ kind: 'time', at: '2030-01-08 09:00' }] });
const LONE = testTask({ id: 'T2', status: 'waiting', waits: [{ kind: 'time', at: '2030-01-08 09:00' }] });
const WAITER = testTask({ id: 'T3', owner: 'beta', status: 'waiting', waits: [{ kind: 'task', id: 'T1' }] });

describe('waitedOnByOthers', () => {
  it("names a task another session's active task waits on, not one its own owner waits on or a finished task did", () => {
    const own = testTask({ id: 'T4', status: 'waiting', waits: [{ kind: 'task', id: 'T2' }] });
    const finished = testTask({ id: 'T5', owner: 'beta', status: 'done', waits: [{ kind: 'task', id: 'T2' }] });
    assert.deepEqual([...waitedOnByOthers(tasksOf(RECHECK, LONE, WAITER, own, finished), NO_TASKS_ELSEWHERE)], ['T1']);
  });

  it('reads a waiter another register of the team tree holds', () => {
    const elsewhere = new Map([['T9', { team: 'child', task: testTask({ id: 'T9', owner: 'gamma', status: 'waiting', waits: [{ kind: 'task', id: 'T2' }] }) }]]);
    assert.deepEqual([...waitedOnByOthers(tasksOf(LONE), elsewhere)], ['T2']);
  });
});
