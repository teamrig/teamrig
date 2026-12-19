import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

export interface GrowthOptions {
  /** The small input's scale, passed to `make`: pick it so reading that input takes a few milliseconds. */
  readonly base: number;
  /** How many times larger the large input is. */
  readonly factor?: number;
  /** The most the large run may take, as a multiple of the small run's time. */
  readonly bound?: number;
  /** Timed pairs before the check fails. */
  readonly tries?: number;
  /** The clock, in milliseconds; a spec of this helper passes a fake one. */
  readonly now?: () => number;
}

/** A small run's time is read as at least this, so a run under the clock's grain does not divide by zero. */
const SHORTEST_MS = 0.5;

/**
 * A spec's `timeout` cannot stop synchronous code (a backtracking regex holds the thread until it ends, and the spec
 * then passes), so a spec that holds a parser to linear time on outside text measures the reads itself.
 *
 * Fails when `read` grows faster than linearly with its input: it makes an input at `base` and one at `base * factor`,
 * times `read` on each in turns and compares the two; making the inputs is not timed. A wall-clock bound fails on a
 * loaded host (a full check runs every spec file at once) while the code stays linear; a ratio does not, since load
 * slows both reads alike. With the default factor of 8, linear work takes about 8 times as long and quadratic work
 * about 64 times, so the bound of 24 sits between them. Each side keeps its fastest time, and the check passes as
 * soon as the two are within the bound, so a pause in one pair only costs another pair. A warm-up read comes first,
 * so the first timed read does not carry the compile.
 */
export function assertGrowsLinearly<T>(
  label: string,
  make: (scale: number) => T,
  read: (input: T) => void,
  options: GrowthOptions,
): void {
  const { base, factor = 8, bound = 24, tries = 5, now = () => performance.now() } = options;
  const smallInput = make(base);
  const largeInput = make(base * factor);
  read(smallInput);
  let small = Number.POSITIVE_INFINITY;
  let large = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    small = Math.min(small, timed(now, () => read(smallInput)));
    large = Math.min(large, timed(now, () => read(largeInput)));
    if (large <= bound * Math.max(small, SHORTEST_MS)) return;
  }
  assert.fail(
    `${label}: ${factor}x the input took ${(large / Math.max(small, SHORTEST_MS)).toFixed(1)}x the time ` +
      `(${small.toFixed(1)} ms, then ${large.toFixed(1)} ms; the bound is ${bound}x) in each of ${tries} tries`,
  );
}

function timed(now: () => number, work: () => void): number {
  const start = now();
  work();
  return now() - start;
}
