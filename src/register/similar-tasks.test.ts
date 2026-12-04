import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { similarTasks } from './similar-tasks.ts';

const THRESHOLD = 0.35;

const REGISTER = [
  testTask({ id: 'T1', title: 'Pane crashes when the register file is empty', description: 'Opening the pane with an empty events.jsonl throws in fold.' }),
  testTask({ id: 'T2', title: 'Add dark mode to the status line', description: 'The status line should follow the terminal theme.' }),
  testTask({ id: 'T3', title: 'Inbox add refuses multi-line text', description: 'teamrig inbox add cuts the text at the first newline on Windows.' }),
  testTask({ id: 'T4', title: 'Budget week reset day is wrong', description: 'The week resets on Wednesday, the status shows Thursday.' }),
];

describe('similarTasks (T4601)', () => {
  it('names an active task with nearly the same title and body, by its id', () => {
    const found = similarTasks({ id: '', title: 'Pane crash on an empty register file', description: 'The pane throws in fold when events.jsonl is empty.' }, REGISTER, THRESHOLD);
    assert.deepEqual(
      found.map((match) => match.ref),
      ['T1'],
    );
    assert.equal(found[0]?.title, 'Pane crashes when the register file is empty');
    assert.ok((found[0]?.score ?? 0) >= THRESHOLD);
  });

  it('names nothing for unrelated work', () => {
    assert.deepEqual(similarTasks({ id: '', title: 'Translate the guide to French', description: 'Users in France asked for it.' }, REGISTER, THRESHOLD), []);
  });

  it('leaves done and dropped tasks out: only open work can be duplicated', () => {
    const closed = REGISTER.map((task) => (task.id === 'T1' ? { ...task, status: 'done' as const } : task.id === 'T3' ? { ...task, status: 'dropped' as const } : task));
    assert.deepEqual(similarTasks({ id: '', title: 'Pane crashes when the register file is empty' }, closed, THRESHOLD), []);
    assert.deepEqual(similarTasks({ id: '', title: 'Inbox add refuses multi-line text' }, closed, THRESHOLD), []);
  });

  it('counts every active status: waiting, verifying and in-progress work too', () => {
    for (const status of ['in-progress', 'waiting', 'verifying'] as const) {
      const register = REGISTER.map((task) => (task.id === 'T1' ? { ...task, status } : task));
      assert.deepEqual(
        similarTasks({ id: '', title: 'Pane crashes when the register file is empty' }, register, THRESHOLD).map((match) => match.ref),
        ['T1'],
        status,
      );
    }
  });

  it('leaves the new task itself out once it is written', () => {
    const written = [...REGISTER, testTask({ id: 'T5', title: 'Dark mode for the status line', description: 'Follow the terminal theme in the status line.' })];
    const found = similarTasks({ id: 'T5', title: 'Dark mode for the status line', description: 'Follow the terminal theme in the status line.' }, written, THRESHOLD);
    assert.deepEqual(
      found.map((match) => match.ref),
      ['T2'],
    );
  });

  it('keeps at most three, best first', () => {
    const many = [1, 2, 3, 4, 5].map((n) => testTask({ id: `T${n}`, title: `Pane crashes when the register file is empty ${n}` }));
    const found = similarTasks({ id: '', title: 'Pane crashes when the register file is empty' }, many, THRESHOLD);
    assert.equal(found.length, 3);
    assert.ok(found.every((match, index) => index === 0 || (found[index - 1]?.score ?? 0) >= match.score));
  });

  it('reads a task with no description by its title alone', () => {
    const titled = [testTask({ id: 'T9', title: 'Pane crashes when the register file is empty' })];
    assert.deepEqual(
      similarTasks({ id: '', title: 'Pane crashes when the register file is empty' }, titled, THRESHOLD).map((match) => match.ref),
      ['T9'],
    );
  });
});
