import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import { BLOCKER_PRIORITY_ID } from './model.ts';
import { waitedRaises } from './waited-raise.ts';

const MERGE = testTask({ id: 'T1', owner: 'dev', priority: 2, status: 'in-progress' });

function tasksOf(...tasks: Task[]): ReadonlyMap<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]));
}

describe('waitedRaises', () => {
  it('raises a p2 review another session owns to p1 when a merge waits on it', () => {
    const review = testTask({ id: 'T2', owner: 'security', priority: 2 });
    assert.deepEqual(waitedRaises(MERGE, [{ kind: 'task', id: 'T2' }], tasksOf(MERGE, review)), [
      { id: 'T2', priority: 1, note: 'Raised to p1: T1 (dev, p2) waits on it.' },
    ]);
  });

  it("raises it to the waiter's priority when that is more urgent, never past p0", () => {
    const review = testTask({ id: 'T2', owner: 'security', priority: 3 });
    assert.equal(waitedRaises({ ...MERGE, priority: 0 }, [{ kind: 'task', id: 'T2' }], tasksOf(review))[0]?.priority, 0);
    assert.equal(waitedRaises({ ...MERGE, priority: BLOCKER_PRIORITY_ID }, [{ kind: 'task', id: 'T2' }], tasksOf(review))[0]?.priority, 0);
  });

  it('keeps a task as urgent as the floor, a blocker, a finished task, its own and one of another register', () => {
    const tasks = tasksOf(
      testTask({ id: 'T2', owner: 'security', priority: 1 }),
      testTask({ id: 'T3', owner: 'security', priority: 0 }),
      testTask({ id: 'T4', owner: 'security', priority: BLOCKER_PRIORITY_ID }),
      testTask({ id: 'T5', owner: 'security', priority: 3, status: 'done' }),
      testTask({ id: 'T6', owner: 'dev', priority: 3 }),
    );
    const waits = ['T2', 'T3', 'T4', 'T5', 'T6', 'T9'].map((id) => ({ kind: 'task' as const, id }));
    assert.deepEqual(waitedRaises(MERGE, waits, tasks), []);
  });

  it('raises a task named twice once, and reads only task waits', () => {
    const review = testTask({ id: 'T2', owner: 'security', priority: 3 });
    const waits = [{ kind: 'task' as const, id: 'T2' }, { kind: 'approval' as const, who: 'lead' }, { kind: 'task' as const, id: 'T2' }];
    assert.equal(waitedRaises(MERGE, waits, tasksOf(review)).length, 1);
  });
});
