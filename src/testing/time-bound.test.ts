import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertGrowsLinearly } from './time-bound.ts';

/** A clock that only moves when a fake read, or a fake make, says how long it took. */
function fakeWork(cost: (scale: number, call: number) => number): {
  readonly make: (scale: number) => number;
  readonly read: (scale: number) => void;
  readonly now: () => number;
  readonly reads: number[];
  readonly spend: (ms: number) => void;
} {
  let clock = 0;
  const reads: number[] = [];
  return {
    make: (scale) => scale,
    read: (scale) => {
      clock += cost(scale, reads.length);
      reads.push(scale);
    },
    now: () => clock,
    reads,
    spend: (ms) => {
      clock += ms;
    },
  };
}

describe('assertGrowsLinearly', () => {
  it('passes linear work on the first pair, after one warm-up read', () => {
    const work = fakeWork((scale) => scale / 1000);
    assertGrowsLinearly('linear', work.make, work.read, { base: 4000, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 32000]);
  });

  it('fails quadratic work after every try, naming both times and the bound', () => {
    const work = fakeWork((scale) => (scale / 1000) ** 2);
    assert.throws(
      () => assertGrowsLinearly('quadratic', work.make, work.read, { base: 4000, tries: 3, now: work.now }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === 'quadratic: 8x the input took 64.0x the time (16.0 ms, then 1024.0 ms; the bound is 24x) in each of 3 tries',
    );
    assert.equal(work.reads.length, 7);
  });

  it('passes linear work whose first large read a pause slowed, on the next pair', () => {
    const work = fakeWork((scale, call) => (call === 2 ? 500 : scale / 1000));
    assertGrowsLinearly('paused', work.make, work.read, { base: 4000, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 32000, 4000, 32000]);
  });

  it('passes linear work under a slower machine as it would on a fast one', () => {
    const work = fakeWork((scale) => (scale / 1000) * 50);
    assertGrowsLinearly('loaded', work.make, work.read, { base: 4000, now: work.now });
    assert.equal(work.reads.length, 3);
  });

  it('times only the reads, never making the inputs', () => {
    const work = fakeWork((scale) => scale / 1000);
    const make = (scale: number): number => {
      work.spend(scale);
      return scale;
    };
    assertGrowsLinearly('made', make, work.read, { base: 4000, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 32000]);
  });

  it('reads a small read under the clock grain as half a millisecond, so it never divides by zero', () => {
    const quick = fakeWork((scale) => (scale === 1 ? 0 : 5));
    assertGrowsLinearly('quick', quick.make, quick.read, { base: 1, now: quick.now });
    const slow = fakeWork((scale) => (scale === 1 ? 0 : 50));
    assert.throws(
      () => assertGrowsLinearly('slow', slow.make, slow.read, { base: 1, tries: 1, now: slow.now }),
      /took 100\.0x the time/,
    );
  });

  it('passes a factor and a bound of its own', () => {
    const work = fakeWork((scale) => (scale / 1000) ** 2);
    assertGrowsLinearly('wide', work.make, work.read, { base: 4000, factor: 2, bound: 5, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 8000]);
  });
});
