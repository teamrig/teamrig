import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { issueTasksByRepo } from './tasks-by-repo.ts';

describe('issueTasksByRepo (T4584)', () => {
  it('counts the active tasks of each repository without case, the busiest first and a tie by name', () => {
    const tasks = ['gh:acme/web#1', 'gh:Acme/API#2', 'gh:acme/api#3', 'gh:acme/docs#4', 'gh:acme/web', 'local: no issue'].map((ref, index) => testTask({ id: `T${index + 1}`, ref }));
    const done = testTask({ id: 'T9', ref: 'gh:acme/docs#9', status: 'done' });
    assert.deepEqual(issueTasksByRepo([...tasks, done]), [['acme/api', 2], ['acme/docs', 1], ['acme/web', 1]]);
  });
});
