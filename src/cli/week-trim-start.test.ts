import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { teamPaths } from '../core/home.ts';
import { MS_PER_HOUR } from '../core/time.ts';
import { TimeZone } from '../core/zone.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { startWeekTrim, trimDayOf, trimDeadlineOf, trimRunLogOf } from './week-trim-start.ts';

const KIT = { paths: teamPaths('/kit', 'app', '/claude') };
const TEN_UTC = Date.parse('2030-01-08T10:00:00.000Z');
const SIX_UTC = Date.parse('2030-01-08T06:00:00.000Z');
const TOKYO = TimeZone.of('Asia/Tokyo');

function worldOf(): { readonly files: MemoryFiles; readonly processes: FakeProcesses; readonly runtime: Parameters<typeof startWeekTrim>[0] } {
  const files = new MemoryFiles();
  const processes = new FakeProcesses();
  return { files, processes, runtime: { files, processes, self: { node: 'node', script: 'main.js', execArgv: [] }, cwd: '/work', env: {} } };
}

function teamOf(mode: 'off' | 'ask' | 'auto', dayStartUtc = '06:00'): Parameters<typeof startWeekTrim>[2] {
  return { session: 'alpha', mode, zone: TimeZone.UTC, dayStartUtc };
}

describe('trimDayOf', () => {
  it('starts the team day at wake.dayStartUtc and names it on the team\'s clock', () => {
    assert.ok(TOKYO !== undefined);
    const today = trimDayOf(TOKYO, '22:00', TEN_UTC);
    assert.deepEqual(today, { start: Date.parse('2030-01-07T22:00:00.000Z'), day: '2030-01-08' });
  });

  it('is the calendar day on the team\'s clock with no day start', () => {
    assert.deepEqual(trimDayOf(TimeZone.UTC, undefined, TEN_UTC), { start: TEN_UTC, day: '2030-01-08' });
  });

  it('defaults eight hours after the day start', () => {
    assert.equal(trimDeadlineOf({ start: SIX_UTC, day: '2030-01-08' }), SIX_UTC + 8 * MS_PER_HOUR);
  });
});

describe('startWeekTrim', () => {
  it('starts one trim day run when many tabs check at once, as a restore does', async () => {
    const { processes, runtime } = worldOf();
    await Promise.all(['alpha', 'bravo', 'charlie'].map((session) => startWeekTrim(runtime, KIT, { ...teamOf('ask'), session }, TEN_UTC)));
    assert.deepEqual(processes.hidden.map((request) => request.args), [['main.js', 'trim', 'day', '--session', 'alpha']]);
  });

  it('starts the deadline stage once more after the deadline the same day', async () => {
    const { files, processes, runtime } = worldOf();
    await startWeekTrim(runtime, KIT, teamOf('auto'), TEN_UTC);
    await startWeekTrim(runtime, KIT, teamOf('auto'), SIX_UTC + 8 * MS_PER_HOUR);
    await startWeekTrim(runtime, KIT, teamOf('auto'), SIX_UTC + 9 * MS_PER_HOUR);
    assert.equal(processes.hidden.length, 2);
    assert.deepEqual(await files.list(KIT.paths.weekTrims), ['2030-01-08.day.started', '2030-01-08.deadline.started']);
  });

  it('starts none when budget.weekTrim is off', async () => {
    const { files, processes, runtime } = worldOf();
    await startWeekTrim(runtime, KIT, teamOf('off'), TEN_UTC);
    assert.deepEqual([processes.hidden, await files.list(KIT.paths.weekTrims)], [[], []]);
  });

  it('starts none for a malformed day start', async () => {
    const { processes, runtime } = worldOf();
    await startWeekTrim(runtime, KIT, teamOf('ask', 'dawn'), TEN_UTC);
    assert.deepEqual(processes.hidden, []);
  });

  it('logs a start that failed, since a hidden run has no one to tell', async () => {
    const { files, processes, runtime } = worldOf();
    processes.onStart('node', { kind: 'missing' });
    await startWeekTrim(runtime, KIT, teamOf('ask'), TEN_UTC);
    assert.equal(await files.read(trimRunLogOf(KIT)), '2030-01-08T10:00:00.000Z 2030-01-08 day: FAILED to start: node was not found\n');
  });
});
