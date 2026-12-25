import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BurstLog } from '../budget/burst-log.ts';
import type { Burst } from '../budget/burst-record.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { burstRushOf } from './line-rush.ts';

const NOW = Date.parse('2030-01-08T10:00:00Z');
const MINUTE = 60_000;
const BURSTS = '/kit/teams/app/state/usage/bursts.jsonl';

function burst(kind: Burst['kind'], at = NOW - MINUTE): Burst {
  return { kind, sessions: ['alpha'], helpers: 2, hires: 0, dailyPct: 5, stopPct: 99, endsAt: at + 60 * MINUTE, tasks: [], ...(kind === 'rush' ? { goal: 'PROD' } : {}), reason: 'ship PROD', by: 'lead', at };
}

describe('burstRushOf (T2839)', () => {
  it('reads no rush from an empty log, nor from a burst that is not a rush', async () => {
    const files = new MemoryFiles();
    const source = burstRushOf(files, BURSTS, new FakeClock(NOW));
    assert.equal(await source.current(), undefined);
    await new BurstLog(files, BURSTS).append(burst('surplus'));
    assert.equal(await source.current(), undefined);
  });

  it("reads the rush in force with its goal and end, serving only a task tagged with the rush's goal", async () => {
    const files = new MemoryFiles();
    await new BurstLog(files, BURSTS).append(burst('rush'));
    const rush = await burstRushOf(files, BURSTS, new FakeClock(NOW)).current();
    assert.deepEqual(rush?.mark, { goal: 'PROD', endsAt: NOW + 59 * MINUTE });
    assert.deepEqual(
      [rush?.serves({ priority: 1, workClass: null, goals: ['PROD'] }), rush?.serves({ priority: 1, workClass: null, goals: ['GH'] }), rush?.serves({ priority: 1, workClass: null })],
      [true, false, false],
    );
  });

  it('reads the log again at each call, so a rush started while a step waits counts, and one past its end lapses', async () => {
    const files = new MemoryFiles();
    const clock = new FakeClock(NOW);
    const source = burstRushOf(files, BURSTS, clock);
    assert.equal(await source.current(), undefined);
    await new BurstLog(files, BURSTS).append(burst('rush'));
    assert.equal((await source.current())?.mark.goal, 'PROD');
    clock.advance(60 * MINUTE);
    assert.equal(await source.current(), undefined);
  });
});
