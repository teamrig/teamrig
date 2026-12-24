import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuWorkersOf } from './cpu-workers.ts';

describe('cpuWorkersOf (T7734)', () => {
  it('reads the worker count a fitted step hands the processes it starts', () => {
    assert.deepEqual(['1', '4', '12'].map((count) => cpuWorkersOf({ TEAMRIG_CPU_WORKERS: count })), [1, 4, 12]);
  });

  it('reads none when unset, or set to what is no count', () => {
    assert.equal(cpuWorkersOf({}), undefined);
    assert.deepEqual(['', '0', '-2', '1.5', 'four', ' 3'].map((count) => cpuWorkersOf({ TEAMRIG_CPU_WORKERS: count })), Array.from({ length: 6 }, () => undefined));
  });
});
