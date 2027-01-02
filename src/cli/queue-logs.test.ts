import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parkedDirOf, parkedPathOf } from '../delivery/parked.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';

const DETACHED = join(TEAM_HOME, 'state', 'deploys', 'detached');
const OLD = join(DETACHED, '20291201-100000-7.log');
const PARKED = join(DETACHED, '20291202-100000-8.log');
const DAY_MS = 24 * 60 * 60 * 1_000;

describe('teamrig queue logs (T8087)', () => {
  it('shows what the next trim would remove and keep, and changes no file', async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(OLD, 'x'.repeat(1024 * 1024));
    await kit.files.write(PARKED, 'output\n');
    await kit.files.write(parkedPathOf(parkedDirOf(DETACHED), '20291202-100000-8'), 'step');
    kit.clock.advance(20 * DAY_MS);
    const result = await kit.run(['queue', 'logs']);
    assert.deepEqual([result.code, result.stderr], [0, []]);
    assert.equal(result.stdout[0], `LOGS ${DETACHED}`);
    assert.match(result.stdout[1] ?? '', /^WOULD REMOVE 1 log, 1\.0 MiB, the oldest last written 2030-01-08 /);
    assert.match(result.stdout[2] ?? '', /^WOULD KEEP 1 log, 0\.0 MiB, the oldest last written 2030-01-08 /);
    assert.match(result.stdout[3] ?? '', /^nothing was removed: .* over 14 days ago, .* past 192 MiB in all, .* last 24 hours /);
    assert.equal(kit.files.get(OLD)?.length, 1024 * 1024);
    assert.equal(kit.files.get(PARKED), 'output\n');
  });

  it('shows an empty folder as nothing to remove or keep', async () => {
    const result = await new CliHarness(TEAM).run(['queue', 'logs']);
    assert.deepEqual([result.code, result.stdout.slice(1, 3)], [0, ['WOULD REMOVE 0 logs, 0.0 MiB', 'WOULD KEEP 0 logs, 0.0 MiB']]);
  });
});
