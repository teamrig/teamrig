import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import { BLOCKER_PRIORITY_ID } from './model.ts';
import { waitedRaises, type Waiter } from './waited-raise.ts';

/** Dev's p2 merge, which security and the lead review or approve. */
const MERGE: Waiter = { id: 'T1', owner: 'dev', priority: 2, reviewers: ['lead', 'security'] };

function tasksOf(...tasks: Task[]): ReadonlyMap<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]));
}

describe('waitedRaises', () => {
  it('raises a p2 review a reviewer owns to p1 when a merge waits on it', () => {
    const review = testTask({ id: 'T2', owner: 'security', priority: 2 });
    assert.deepEqual(waitedRaises(MERGE, [{ kind: 'task', id: 'T2' }], tasksOf(review)), [
      { id: 'T2', priority: 1, note: 'Raised to p1: T1 (dev, p2) waits on its review or approval.' },
    ]);
  });

  it("raises a peer's task only to the waiter's priority: a p3 waiting on a p3 raises nothing", () => {
    const peer = testTask({ id: 'T2', owner: 'web', priority: 3 });
    assert.deepEqual(waitedRaises(MERGE, [{ kind: 'task', id: 'T2' }], tasksOf(peer)), [
      { id: 'T2', priority: 2, note: 'Raised to p2: T1 (dev, p2) waits on it.' },
    ]);
    assert.deepEqual(waitedRaises({ ...MERGE, priority: 3 }, [{ kind: 'task', id: 'T2' }], tasksOf(peer)), []);
    assert.deepEqual(waitedRaises(MERGE, [{ kind: 'task', id: 'T2' }], tasksOf({ ...peer, priority: 2 })), []);
  });

  it("raises a review to the waiter's priority when that is more urgent, never past p0", () => {
    const review = testTask({ id: 'T2', owner: 'security', priority: 3 });
    assert.equal(waitedRaises({ ...MERGE, priority: 0 }, [{ kind: 'task', id: 'T2' }], tasksOf(review))[0]?.priority, 0);
    assert.equal(waitedRaises({ ...MERGE, priority: BLOCKER_PRIORITY_ID }, [{ kind: 'task', id: 'T2' }], tasksOf(review))[0]?.priority, 0);
  });

  it('keeps a task as urgent as its target, a blocker, a finished task, its own and one of another register', () => {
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
