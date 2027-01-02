import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nestedRunMinutes, runLimitOf } from './cpu-fit.ts';

const NOW = Date.parse('2030-01-08T10:00:00.000Z');

/** A lock with `minutes` left at NOW. */
function lockFor(minutes: number): { readonly expiresAt: string } {
  return { expiresAt: new Date(NOW + minutes * 60_000).toISOString() };
}

describe('runLimitOf (T7734)', () => {
  it('keeps the usual limit, and marks nothing, for a step run as usual', () => {
    assert.deepEqual(runLimitOf(45, { lock: lockFor(150) }, NOW), { minutes: 45, mark: {} });
    assert.deepEqual(runLimitOf(45, { lock: lockFor(150), fit: undefined }, NOW), { minutes: 45, mark: {} });
  });

  it("keeps the usual limit, and marks nothing, for a step under the CPU ceiling's cap alone (T8427)", () => {
    assert.deepEqual(runLimitOf(45, { lock: lockFor(150), fit: { workers: 7, stretch: 1 } }, NOW), { minutes: 45, mark: {} });
  });

  it('stretches the limit of a fitted step, in whole minutes', () => {
    assert.deepEqual(runLimitOf(45, { lock: lockFor(150), fit: { workers: 4, stretch: 2 } }, NOW), { minutes: 90, mark: { fitted: { cpuWorkers: 4, maxRunMinutes: 90 } } });
    assert.equal(runLimitOf(10, { lock: lockFor(150), fit: { workers: 3, stretch: 8 / 3 } }, NOW).minutes, 26);
  });

  it("ends a stretched step before its lock's time runs out, by the margin", () => {
    assert.equal(runLimitOf(45, { lock: lockFor(100), fit: { workers: 1, stretch: 3 } }, NOW).minutes, 90);
  });

  it('never gives a fitted step less than its usual limit, even late in its lock', () => {
    assert.equal(runLimitOf(45, { lock: lockFor(30), fit: { workers: 1, stretch: 3 } }, NOW).minutes, 45);
  });
});

describe('nestedRunMinutes (T7734)', () => {
  it("stretches a nested step's limit by its fitted parent's worker count, 3 times at most", () => {
    assert.equal(nestedRunMinutes(45, { TEAMRIG_CPU_WORKERS: '4' }, 8), 90);
    assert.equal(nestedRunMinutes(45, { TEAMRIG_CPU_WORKERS: '1' }, 8), 135);
  });

  it('keeps the usual limit with no count, one that is none, or one no lower than the cores', () => {
    assert.deepEqual([{}, { TEAMRIG_CPU_WORKERS: 'x' }, { TEAMRIG_CPU_WORKERS: '8' }, { TEAMRIG_CPU_WORKERS: '16' }].map((env) => nestedRunMinutes(45, env, 8)), [45, 45, 45, 45]);
  });
});
