import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { tombstoneOf } from './tombstones.ts';

describe('tombstoneOf', () => {
  it('keeps how a finished task ended and its week', () => {
    assert.deepEqual(tombstoneOf(testTask({ id: 'T1', status: 'done', week: '2030-01-07' })), { id: 'T1', status: 'done', week: '2030-01-07' });
    assert.deepEqual(tombstoneOf(testTask({ id: 'T2', status: 'dropped', week: null })), { id: 'T2', status: 'dropped', week: null });
  });

  it('refuses a task that is not finished', () => {
    assert.throws(() => tombstoneOf(testTask({ id: 'T3', status: 'waiting' })), /T3 is waiting: only a finished task leaves a tombstone/);
  });
});
