import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TimeZone } from '../core/zone.ts';
import type { Task } from '../register/fold.ts';
import { TaskTree } from '../register/tree.ts';
import { testTask } from '../testing/task.ts';
import { taskViewSections } from './task-view.ts';

const NOW = new Date('2030-01-08T10:00:00.000Z');

/** alpha's view over `tasks`, judged at NOW against those same tasks. */
function viewOf(tasks: readonly Task[]): ReturnType<typeof taskViewSections> {
  const tree = new TaskTree(new Map(tasks.map((task) => [task.id, task])), NOW, TimeZone.UTC);
  return taskViewSections({ tasks, owner: 'alpha', tree });
}

describe('taskViewSections', () => {
  it("shows the owner's work in hand, its waits and what is next, each in plan order", () => {
    const sections = viewOf([
      testTask({ id: 'T1', title: 'Later', status: 'open', after: ['T2'] }),
      testTask({ id: 'T2', title: 'Sooner', status: 'open' }),
      testTask({ id: 'T3', title: 'Building', status: 'in-progress', priority: 1 }),
      testTask({ id: 'T4', title: 'Proving', status: 'verifying' }),
      testTask({ id: 'T5', title: 'Blocked', status: 'waiting', waits: [{ kind: 'decision', who: 'owner' }] }),
    ]);
    assert.deepEqual(sections, [
      { heading: 'Working on', rows: ['T3 p1 Building', 'T4 p2 Proving'] },
      { heading: 'Waiting', rows: ['T5 p2 Blocked (waiting: decision owner)'] },
      { heading: 'Up next', rows: ['T2 p2 Sooner', 'T1 p2 Later'] },
    ]);
  });

  it("leaves out other sessions' tasks and finished ones, and keeps every section when empty", () => {
    const sections = viewOf([
      testTask({ id: 'T1', owner: 'bravo', title: 'Theirs' }),
      testTask({ id: 'T2', title: 'Shipped', status: 'done' }),
      testTask({ id: 'T3', title: 'Gone', status: 'dropped' }),
    ]);
    assert.deepEqual(sections, [
      { heading: 'Working on', rows: [] },
      { heading: 'Waiting', rows: [] },
      { heading: 'Up next', rows: [] },
    ]);
  });

  it('shows a waiting task with no reasons by its title alone', () => {
    const [, waiting] = viewOf([testTask({ id: 'T1', title: 'Held', status: 'waiting', note: 'an old note' })]);
    assert.deepEqual(waiting, { heading: 'Waiting', rows: ['T1 p2 Held'] });
  });
});
