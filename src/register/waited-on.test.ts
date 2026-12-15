import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import { NO_TASKS_ELSEWHERE } from './tree.ts';
import { budgetExemptTasks, waitedOnByOthers } from './waited-on.ts';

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

describe('budgetExemptTasks (T7170)', () => {
  const PULL = 'gh:acme/web#42';
  // The import's task for an outside pull request, planned after its merge, which is planned after its review.
  const INTAKE = testTask({ id: 'T10', owner: 'github', ref: PULL, exempt: 'github', after: ['T11'] });
  const MERGE = testTask({ id: 'T11', owner: 'beta', after: ['T12'] });
  const REVIEW = testTask({ id: 'T12', owner: 'beta' });

  const sorted = (ids: ReadonlySet<string>): string[] => [...ids].sort();

  it('holds a waited-on task, an exempted one and everything an exempted one needs, followed down', () => {
    assert.deepEqual(sorted(budgetExemptTasks(tasksOf(RECHECK, LONE, WAITER, INTAKE, MERGE, REVIEW), NO_TASKS_ELSEWHERE)), ['T1', 'T10', 'T11', 'T12']);
  });

  it("holds another task carrying an exempted task's tracker ref, as a review of the same pull request does", () => {
    const sameRef = testTask({ id: 'T13', owner: 'gamma', ref: PULL });
    assert.deepEqual(sorted(budgetExemptTasks(tasksOf(LONE, INTAKE, sameRef), NO_TASKS_ELSEWHERE)), ['T10', 'T13']);
  });

  it("shares no plain ref: a leader's exemption of one child of T7 leaves its siblings held", () => {
    const exempted = testTask({ id: 'T14', ref: 'T7', exempt: 'lead' });
    const sibling = testTask({ id: 'T15', ref: 'T7' });
    assert.deepEqual(sorted(budgetExemptTasks(tasksOf(exempted, sibling), NO_TASKS_ELSEWHERE)), ['T14']);
  });

  it('holds nothing for a finished exempted task, and follows an exempted task another register holds', () => {
    const done = testTask({ id: 'T16', ref: PULL, exempt: 'github', status: 'done', after: ['T2'] });
    assert.deepEqual(sorted(budgetExemptTasks(tasksOf(LONE, done, testTask({ id: 'T17', ref: PULL })), NO_TASKS_ELSEWHERE)), []);
    const elsewhere = new Map([['T10', { team: 'child', task: INTAKE }]]);
    assert.deepEqual(sorted(budgetExemptTasks(tasksOf(MERGE, REVIEW, LONE), elsewhere)), ['T10', 'T11', 'T12']);
  });
});
