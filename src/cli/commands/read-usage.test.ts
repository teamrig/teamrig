import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatRollup, ROLLUP_IN_STATE, rollupFileName, type TaskRow, type UseClass, type UseRow } from '../../budget/rollup-file.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { INTERFACE_VERSION } from '../../interface/index.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { rowsOf, served } from '../../testing/read-answers.ts';
import { EXIT } from '../runtime.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const READ_USAGE = ['read', 'usage', '--json'] as const;

function useRow(session: string, useClass: UseClass, w: number, seconds: number): UseRow {
  return { session, useClass, reason: 'work', model: 'opus', effort: 'high', w, input: w, cacheWrite: 0, cacheRead: 0, output: 0, turns: 1, calls: 1, seconds };
}

function task(session: string, id: string | null, w: number): TaskRow {
  return { session, task: id, w, seconds: 60 };
}

async function rollupDay(kit: CliHarness, day: string, rows: readonly UseRow[], tasks: readonly TaskRow[]): Promise<void> {
  await kit.files.write(join(TEAM_HOME, 'state', ...ROLLUP_IN_STATE, rollupFileName(day)), formatRollup({ day, team: 'app', rows, tasks }));
}

/** alpha's 600 W on T1 and bravo's 400 W on T1 and T2, on a closed day of the range. */
async function holdDay(kit: CliHarness): Promise<void> {
  await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 600, 60), useRow('bravo', 'work', 400, 60)], [task('alpha', 'T1', 600), task('bravo', 'T1', 300), task('bravo', 'T2', 100)]);
  kit.clock.advance(DAY_MS);
}

function names(rows: readonly JsonRecord[], key: string): unknown[] {
  return rows.map((row) => [row[key], row['w']]);
}

describe('teamrig read usage', () => {
  it('serves the three cuts at once with the span, unpriced while no rate is known, valid until the UTC day ends', async () => {
    const kit = new CliHarness({ ...TEAM, team: { id: 'app', project: '/srv/app' } });
    await holdDay(kit);
    const answer = served(await kit.run(READ_USAGE));
    assert.deepEqual([answer['interface'], answer['document'], answer['problems'], answer['cuts']], [INTERFACE_VERSION, 'usage', [], []]);
    assert.deepEqual([answer['first'], answer['last'], answer['days'], answer['rolledUp'], answer['wPerPct'], answer['w'], answer['previousW']], ['2030-01-02', '2030-01-08', 7, 1, null, 1000, null]);
    assert.deepEqual(names(rowsOf(answer, 'sessions'), 'session'), [['alpha', 600], ['bravo', 400]]);
    assert.deepEqual(names(rowsOf(answer, 'projects'), 'project'), [['/srv/app', 1000]]);
    assert.deepEqual(names(rowsOf(answer, 'tasks'), 'task'), [['T1', 900], ['T2', 100]]);
    assert.equal(answer['validUntil'], '2030-01-10T00:00:00.000Z');
  });

  it("serves each cut's rows with the documented fields only", async () => {
    const kit = new CliHarness({ ...TEAM, team: { id: 'app', project: '/srv/app' } });
    await holdDay(kit);
    const answer = served(await kit.run(READ_USAGE));
    const keys = (cut: string): string[][] => rowsOf(answer, cut).map((row) => Object.keys(row).sort());
    const session = ['noTaskW', 'previousW', 'seconds', 'session', 'taskW', 'tasks', 'team', 'turns', 'w'];
    assert.deepEqual(keys('sessions'), [session, session]);
    assert.deepEqual(keys('projects'), [['previousW', 'project', 'seconds', 'sessions', 'top', 'turns', 'w']]);
    const taskKeys = ['previousW', 'seconds', 'task', 'team', 'top', 'w'];
    assert.deepEqual(keys('tasks'), [taskKeys, taskKeys]);
  });

  it("keeps one session's rows with --owner, and counts a --range past a week unpriced", async () => {
    const kit = new CliHarness({ ...TEAM, budget: { weeklyLimitW: 1_000_000 } });
    await holdDay(kit);
    const week = served(await kit.run([...READ_USAGE, '--owner', 'bravo']));
    assert.deepEqual([week['w'], week['wPerPct']], [400, 10_000]);
    assert.deepEqual(names(rowsOf(week, 'tasks'), 'task'), [['T1', 300], ['T2', 100]]);
    const month = served(await kit.run([...READ_USAGE, '--range', '30d']));
    assert.deepEqual([month['days'], month['wPerPct']], [30, null]);
  });

  it('serves at most 20 rows a cut with the rest folded into its other, and W weighted as budget counts it', async () => {
    const kit = new CliHarness({ ...TEAM, budget: { subagentWeight: 2 } });
    const tasks = Array.from({ length: 23 }, (_, at) => task('alpha', `T${at + 1}`, 100 - at));
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'helper', 2231, 0)], tasks);
    kit.clock.advance(DAY_MS);
    const answer = served(await kit.run(READ_USAGE));
    assert.equal(answer['w'], 4462);
    assert.equal(rowsOf(answer, 'tasks').length, 20);
    assert.deepEqual(names(rowsOf(answer, 'tasks'), 'task')[0], ['T1', 200]);
    assert.deepEqual(answer['other'], { sessions: null, projects: null, tasks: { rows: 3, w: 2 * (80 + 79 + 78), seconds: 180 } });
  });

  it('moves its revision when a rollup of the range is written, and only then', async () => {
    const kit = new CliHarness();
    await holdDay(kit);
    const first = served(await kit.run(READ_USAGE));
    assert.equal(served(await kit.run(READ_USAGE))['revision'], first['revision']);
    await rollupDay(kit, '2030-01-09', [useRow('alpha', 'work', 50, 60)], []);
    assert.notEqual(served(await kit.run(READ_USAGE))['revision'], first['revision']);
  });

  it('still calls the sessions with no folder "no project", as the document did before the CLI said folder', async () => {
    const kit = new CliHarness();
    await holdDay(kit);
    assert.deepEqual(names(rowsOf(served(await kit.run(READ_USAGE)), 'projects'), 'project'), [['no project', 1000]]);
  });

  it('cuts a project folder shaped like a secret', async () => {
    const kit = new CliHarness({ ...TEAM, team: { id: 'app', project: `/srv/ghp_${'a'.repeat(36)}` } });
    await holdDay(kit);
    const answer = served(await kit.run(READ_USAGE));
    const cuts = answer['cuts'];
    assert.ok(Array.isArray(cuts));
    assert.equal(cuts.length, 1);
    assert.doesNotMatch(JSON.stringify(answer), /ghp_a{36}/);
  });

  it('refuses --range on a run that asks for neither stats nor usage', async () => {
    const kit = new CliHarness();
    assert.notEqual((await kit.run(['read', 'tasks', '--json', '--range', '30d'])).code, EXIT.ok);
  });
});
