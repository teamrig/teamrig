import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { FIVE_HOUR_SUMMARY_FILE, parseFiveHourSummary } from './five-hour-summary.ts';
import { storeSnapshot } from './snapshot-save.ts';
import { parseSnapshot, type RateLimits, type StatusSnapshot } from './snapshot.ts';
import { summaryFileOf, usagePoolOf } from './usage-pool.ts';
import { parseWeekSummary, WEEK_SUMMARY_FILE } from './week-summary.ts';

const SESSION = '0000000a-0000-4000-8000-000000000001';
const DIR = '/live';
const SNAPSHOT = `${DIR}/${SESSION}.json`;
const NOW = Date.parse('2030-01-08T10:00:00.000Z');
const LIMITS: RateLimits = {
  fiveHour: { usedPct: 6, resetsAt: Date.parse('2030-01-08T13:00:00.000Z') },
  sevenDay: { usedPct: 30, resetsAt: Date.parse('2030-01-14T01:00:00.000Z') },
};
const POOL = usagePoolOf('host-a', '/u/.login');

/** A snapshot as the host's reading makes it, before it is saved: it names no pool yet. */
function snapshotOf(rateLimits: RateLimits | null): StatusSnapshot {
  return {
    ts: new Date(NOW).toISOString(),
    sessionId: SESSION,
    cwd: '/work/app',
    agentName: null,
    model: 'Opus 5.5',
    effort: null,
    hostVersion: null,
    pool: null,
    rateLimits,
    rateLimitsSince: null,
    rateLimitsAfter: null,
    costUsd: null,
    contextUsedPct: null,
    contextInputTokens: null,
  };
}

/** The folder after `storeSnapshot` saved `rateLimits` read on {@link POOL}, with what it returned and told. */
async function stored(rateLimits: RateLimits | null): Promise<{ readonly files: MemoryFiles; readonly saved: StatusSnapshot; readonly told: readonly string[] }> {
  // The save sweeps the folder by each file's age, so the files must be written at the save's own time.
  const files = new MemoryFiles({}, new FakeClock(NOW));
  const told: string[] = [];
  const saved = await storeSnapshot({ files, now: () => NOW, warn: (line) => told.push(line) }, DIR, snapshotOf(rateLimits), POOL, 'teamrig statusline');
  return { files, saved, told };
}

describe('storeSnapshot (T7791)', () => {
  it("names the login's pool in the snapshot and folds its windows into that pool's summaries alone", async () => {
    const { files, saved, told } = await stored(LIMITS);
    assert.deepEqual(told, []);
    assert.deepEqual(saved.pool, POOL);
    assert.deepEqual(parseSnapshot(files.get(SNAPSHOT) ?? '')?.pool, POOL);
    assert.equal(parseWeekSummary(files.get(`${DIR}/${summaryFileOf(WEEK_SUMMARY_FILE, POOL)}`) ?? '')?.best?.usedPct, 30);
    assert.equal(parseFiveHourSummary(files.get(`${DIR}/${summaryFileOf(FIVE_HOUR_SUMMARY_FILE, POOL)}`) ?? '')?.usedPct, 6);
    assert.deepEqual([files.get(`${DIR}/${WEEK_SUMMARY_FILE}`), files.get(`${DIR}/${FIVE_HOUR_SUMMARY_FILE}`)], [undefined, undefined]);
  });

  it('names no pool in a snapshot with no reading of the windows, and gives the pool no summary', async () => {
    const { files, saved, told } = await stored(null);
    assert.deepEqual(told, []);
    assert.equal(saved.pool, null);
    assert.equal(parseSnapshot(files.get(SNAPSHOT) ?? '')?.pool, null);
    assert.deepEqual([files.get(`${DIR}/${summaryFileOf(WEEK_SUMMARY_FILE, POOL)}`), files.get(`${DIR}/${summaryFileOf(FIVE_HOUR_SUMMARY_FILE, POOL)}`)], [undefined, undefined]);
  });
});
