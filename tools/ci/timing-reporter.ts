import type { TestEvent } from 'node:test/reporters';
import { finishedOf, type Finished } from './slowest-reporter.ts';

/**
 * A node:test reporter that collects finished top-level suites and tests and writes them as JSON once the run ends,
 * so the sharded coverage gate can print one combined slowest-files and slowest-tests report across all batches.
 */
export default async function* timingReporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string, void> {
  const finished: Finished[] = [];
  for await (const event of source) {
    const entry = finishedOf(event);
    if (entry !== undefined) finished.push(entry);
  }
  yield JSON.stringify(finished);
}
