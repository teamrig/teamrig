import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

export interface GrowthOptions {
  /** The small input's first scale, passed to `make`; it is doubled until reading it takes `SMALL_READ_MS`. */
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
 * The small read takes at least this long before it is compared. A read of well under a millisecond is mostly fixed
 * cost, and its input fits in the processor's cache while the one `factor` times larger does not, so a linear read
 * then looks three times slower per byte at the large size than at the small one (T7195: a 32 KiB read under 0.5 ms
 * against 12.7 ms at 256 KiB failed a coverage run).
 */
const SMALL_READ_MS = 3;

/** The most times the small input is doubled, so a slow host never builds an input past `base * 64 * factor`. */
const MOST_DOUBLINGS = 6;

/**
 * A spec's `timeout` cannot stop synchronous code (a backtracking regex holds the thread until it ends, and the spec
 * then passes), so a spec that holds a parser to linear time on outside text measures the reads itself.
 *
 * Fails when `read` grows faster than linearly with its input: it makes an input at `base`, doubling it until one
 * read takes a few milliseconds, and one `factor` times larger, times `read` on each in turns and compares the two;
 * making the inputs is not timed. A wall-clock bound fails on a loaded host (a full check runs every spec file at once)
 * while the code stays linear; a ratio does not, since load slows both reads alike. With the default factor of 8,
 * quadratic work takes about 64 times as long. Linear work takes about 8 times as long, and up to about 26 times when
 * a read too quick to reach `SMALL_READ_MS` within `MOST_DOUBLINGS` keeps its small input in the processor's cache
 * (T7195: a 2 MiB sqlite read of 0.7 ms against 17.1 ms at 16 MiB failed macOS CI at a bound of 24). The bound of 40
 * sits between the two, near their geometric mean, so neither a cache crossing nor quadratic work lands near it.
 * Each side keeps its fastest time, and the check passes as soon as the two are within the bound, so a pause in one
 * pair only costs another pair. Each input is read once untimed first, so no timed read carries a compile.
 */
export function assertGrowsLinearly<T>(
  label: string,
  make: (scale: number) => T,
  read: (input: T) => void,
  options: GrowthOptions,
): void {
  const { base, factor = 8, bound = 40, tries = 5, now = () => performance.now() } = options;
  let scale = base;
  let smallInput = make(scale);
  read(smallInput);
  for (let doublings = 0; doublings < MOST_DOUBLINGS; doublings += 1) {
    if (timed(now, () => read(smallInput)) >= SMALL_READ_MS) break;
    scale *= 2;
    smallInput = make(scale);
  }
  const largeInput = make(scale * factor);
  read(largeInput);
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
