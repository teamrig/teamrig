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
  it('passes linear work on the first pair, after an untimed read of each input and one timed small read', () => {
    const work = fakeWork((scale) => scale / 1000);
    assertGrowsLinearly('linear', work.make, work.read, { base: 4000, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 32000, 4000, 32000]);
  });

  it('fails quadratic work after every try, naming both times and the bound', () => {
    const work = fakeWork((scale) => (scale / 1000) ** 2);
    assert.throws(
      () => assertGrowsLinearly('quadratic', work.make, work.read, { base: 4000, tries: 3, now: work.now }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === 'quadratic: 8x the input took 64.0x the time (16.0 ms, then 1024.0 ms; the bound is 40x) in each of 3 tries',
    );
    assert.equal(work.reads.length, 9);
  });

  it('passes linear work whose first timed large read a pause slowed, on the next pair', () => {
    const work = fakeWork((scale, call) => (call === 4 ? 500 : scale / 1000));
    assertGrowsLinearly('paused', work.make, work.read, { base: 4000, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 32000, 4000, 32000, 4000, 32000]);
  });

  it('reads the large input once untimed, so a slow first read of it is never timed (T7195)', () => {
    const work = fakeWork((scale, call) => (call === 2 ? 500 : scale / 1000));
    assertGrowsLinearly('cold', work.make, work.read, { base: 4000, tries: 1, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 32000, 4000, 32000]);
  });

  it('doubles a small input read in under 3 ms until it takes 3 ms, and makes the large one from that (T7195)', () => {
    const work = fakeWork((scale) => scale / 1000);
    assertGrowsLinearly('grown', work.make, work.read, { base: 500, now: work.now });
    assert.deepEqual(work.reads, [500, 500, 1000, 2000, 4000, 32000, 4000, 32000]);
  });

  it('fails a read that looks linear only while its input is small, once the small input is grown past it (T7195)', () => {
    // Under 2000 the read is all fixed cost, so 500 against 4000 looks linear; from 2000 on it is quadratic.
    const work = fakeWork((scale) => (scale < 2000 ? 1 : (scale / 1000) ** 2));
    assert.throws(
      () => assertGrowsLinearly('hidden', work.make, work.read, { base: 500, tries: 1, now: work.now }),
      /hidden: 8x the input took 64\.0x the time \(4\.0 ms, then 256\.0 ms/,
    );
  });

  it('passes linear work under a slower machine as it would on a fast one', () => {
    const work = fakeWork((scale) => (scale / 1000) * 50);
    assertGrowsLinearly('loaded', work.make, work.read, { base: 4000, now: work.now });
    assert.equal(work.reads.length, 5);
  });

  it('times only the reads, never making the inputs', () => {
    const work = fakeWork((scale) => scale / 1000);
    const make = (scale: number): number => {
      work.spend(scale);
      return scale;
    };
    assertGrowsLinearly('made', make, work.read, { base: 4000, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 32000, 4000, 32000]);
  });

  it('stops doubling after six times, reading a small read still under the clock grain as half a millisecond', () => {
    const quick = fakeWork((scale) => (scale <= 64 ? 0 : 5));
    assertGrowsLinearly('quick', quick.make, quick.read, { base: 1, now: quick.now });
    assert.deepEqual(quick.reads, [1, 1, 2, 4, 8, 16, 32, 512, 64, 512]);
    const slow = fakeWork((scale) => (scale <= 64 ? 0 : 50));
    assert.throws(
      () => assertGrowsLinearly('slow', slow.make, slow.read, { base: 1, tries: 1, now: slow.now }),
      /took 100\.0x the time/,
    );
  });

  it('passes a quick linear read whose large input leaves the cache, at 3.2 times the cost per byte (T7195)', () => {
    // The CI read: six doublings leave the small read under 3 ms and in the cache, and the large one costs 25.6x.
    const work = fakeWork((scale) => scale * 0.01 * (scale > 64 ? 3.2 : 1));
    assertGrowsLinearly('cache', work.make, work.read, { base: 1, tries: 1, now: work.now });
    assert.deepEqual(work.reads, [1, 1, 2, 4, 8, 16, 32, 512, 64, 512]);
  });

  it('passes a factor and a bound of its own', () => {
    const work = fakeWork((scale) => (scale / 1000) ** 2);
    assertGrowsLinearly('wide', work.make, work.read, { base: 4000, factor: 2, bound: 5, now: work.now });
    assert.deepEqual(work.reads, [4000, 4000, 8000, 4000, 8000]);
  });
});
