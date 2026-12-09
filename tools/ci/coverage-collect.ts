import { readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { COVERAGE_FILE } from './child-coverage.ts';

/** Env variable naming the shared V8 coverage folder whose JSON files the collector merges through Node's coverage engine. */
export const COLLECT_FROM_ENV = 'TEAMRIG_COLLECT_COVERAGE_FROM';

/**
 * Moves every V8 coverage JSON file from `from` into `to` (both on the same run folder, so rename is O(1)), letting
 * Node's own `--experimental-test-coverage` perform exact V8 byte-offset merging across all shards.
 */
export function collectCoverageFiles(from: string | undefined, to: string | undefined): number {
  if (from === undefined || from === '' || to === undefined || to === '') {
    return 0;
  }
  let moved = 0;
  for (const name of readdirSync(from)) {
    if (COVERAGE_FILE.test(name)) {
      renameSync(join(from, name), join(to, name));
      moved += 1;
    }
  }
  return moved;
}

if (process.env[COLLECT_FROM_ENV] !== undefined) {
  collectCoverageFiles(process.env[COLLECT_FROM_ENV], process.env['NODE_V8_COVERAGE']);
}
