/**
 * `work` over every item with at most `width` of them under way at once, its results in the items' order. The first
 * failure rejects, and no further item is started after it.
 */
export async function mapBounded<T, R>(items: readonly T[], width: number, work: (item: T) => Promise<R>): Promise<R[]> {
  if (!Number.isInteger(width) || width < 1) throw new RangeError(`the width must be a whole number of at least 1, not ${width}`);
  const results = new Map<number, R>();
  const waiting = items.entries();
  let failed = false;
  // Every worker draws from the one iterator, so each item is taken once.
  const worker = async (): Promise<void> => {
    for (const [index, item] of waiting) {
      try {
        results.set(index, await work(item));
      } catch (error) {
        failed = true;
        throw error;
      }
      if (failed) return;
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return [...results].sort(([a], [b]) => a - b).map(([, result]) => result);
}
