/** One of `count` parts a CI job is split into, each on its own runner: `index` counts from 1. */
export interface Shard {
  readonly index: number;
  readonly count: number;
}

const SHARD = /^([1-9]\d*)\/([1-9]\d*)$/;

/** Reads a `--shard` value, `<i>/<n>` with 1 <= i <= n, or says why it is none. */
export function parseShard(value: string): Shard | string {
  const parts = SHARD.exec(value);
  const index = Number(parts?.[1]);
  const count = Number(parts?.[2]);
  return parts !== null && index <= count ? { index, count } : `--shard needs <i>/<n> with 1 <= i <= n, not "${value}"`;
}
