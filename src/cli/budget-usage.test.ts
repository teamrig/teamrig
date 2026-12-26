import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatRollup, ROLLUP_IN_STATE, rollupFileName, type TaskRow, type UseClass, type UseRow } from '../budget/rollup-file.ts';
import { isRecord } from '../core/guards.ts';
import { CliHarness, TEAM, type CliResult } from '../testing/cli-harness.ts';
import { teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import { EXIT } from './runtime.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

function ok(result: CliResult): void {
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
}

function row(session: string, task: string | null, w: number, seconds: number): TaskRow {
  return { session, task, w, seconds };
}

function useRow(session: string, useClass: UseClass, w: number, turns: number, seconds: number): UseRow {
  return { session, useClass, reason: 'work', model: 'opus', effort: 'high', w, input: w, cacheWrite: 0, cacheRead: 0, output: 0, turns, calls: turns, seconds };
}

async function rollupDay(kit: CliHarness, day: string, rows: readonly UseRow[], tasks: readonly TaskRow[], team = 'app'): Promise<void> {
  await kit.files.write(join(teamHomeOf(team), 'state', ...ROLLUP_IN_STATE, rollupFileName(day)), formatRollup({ day, team, rows, tasks }));
}

function usageIn(result: CliResult): string[] {
  ok(result);
  return result.stdout.filter((line) => line.startsWith('USAGE '));
}

/** `budget --usage` a day after the harness's first day, so its rollups are of closed days. */
async function usageNextDay(kit: CliHarness, ...flags: readonly string[]): Promise<string[]> {
  kit.clock.advance(DAY_MS);
  return usageIn(await kit.run(['budget', '--usage', ...flags]));
}

/** A team whose week is 1M W, so 10k W is 1% of it. */
const PRICED = { ...TEAM, budget: { weeklyLimitW: 1_000_000 } };

describe('teamrig budget --usage --by session', () => {
  it('ranks the sessions by W, each with its time, turns, coordination and no-task shares, top tasks and trend', async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 1000, 2, 600), useRow('alpha', 'coordination-turn', 200, 1, 60), useRow('bravo', 'work', 300, 1, 120)], [row('alpha', 'T1', 600, 500), row('alpha', 'T2', 100, 40), row('alpha', null, 300, 60), row('bravo', 'T3', 300, 120)]);
    await rollupDay(kit, '2030-01-01', [useRow('alpha', 'work', 600, 2, 300)], [row('alpha', 'T1', 600, 300)]);
    assert.deepEqual(await usageNextDay(kit, '--by', 'session'), [
      'USAGE 2030-01-02..2030-01-08, 1 of 7 days rolled up: 2k W, 13 min, 4 turns; +150% on the 7 days before',
      'USAGE alpha: 1k W (80%), 11 min, 3 turns, 400 W a turn; coordination 17%, no task 30%; +100%; top T1 600 W, T2 100 W',
      'USAGE bravo: 300 W (20%), 2 min, 1 turn, 300 W a turn; coordination 0%, no task 0%; new; top T3 300 W',
    ]);
  });

  it('ends the range at the last closed day, so a steady use reads +0% with every day of both spans rolled up', async () => {
    const kit = new CliHarness();
    for (let day = 26; day <= 38; day += 1) {
      const name = new Date(Date.UTC(2029, 11, day)).toISOString().slice(0, 10);
      await rollupDay(kit, name, [useRow('alpha', 'work', 100, 1, 60)], []);
    }
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 100, 1, 60)], []);
    assert.equal((await usageNextDay(kit, '--by', 'session'))[0], 'USAGE 2030-01-02..2030-01-08, 7 of 7 days rolled up: 700 W, 7 min, 7 turns; +0% on the 7 days before');
  });

  it('gives no trend when no day of the span before is rolled up, and narrows to one session', async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 500, 1, 60), useRow('bravo', 'coordination-call', 100, 1, 60)], [row('alpha', null, 500, 60)]);
    assert.deepEqual(await usageNextDay(kit, '--by', 'session'), [
      'USAGE 2030-01-02..2030-01-08, 1 of 7 days rolled up: 600 W, 2 min, 2 turns; no day of the 7 before rolled up',
      'USAGE alpha: 500 W (83%), 1 min, 1 turn, 500 W a turn; coordination 0%, no task 100%; no task named',
      'USAGE bravo: 100 W (17%), 1 min, 1 turn, 100 W a turn; coordination 100%, no task 0%; no task named',
    ]);
    assert.deepEqual(usageIn(await kit.run(['budget', 'bravo', '--usage', '--by', 'session'])).slice(1), ['USAGE bravo: 100 W (100%), 1 min, 1 turn, 100 W a turn; coordination 100%, no task 0%; no task named']);
  });

  it("prices each row in percent of the account's week on a range of up to 7 days, and gives the range's share past that", async () => {
    const kit = new CliHarness(PRICED);
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 15_000, 1, 60), useRow('bravo', 'work', 5000, 1, 60)], []);
    assert.deepEqual(await usageNextDay(kit, '--by', 'session'), [
      'USAGE 2030-01-02..2030-01-08, 1 of 7 days rolled up: 20k W (2.0% of a week), 2 min, 2 turns; no day of the 7 before rolled up',
      'USAGE alpha: 15k W (1.5% of a week), 1 min, 1 turn, 15k W a turn; coordination 0%, no task 0%; no task named',
      'USAGE bravo: 5k W (0.5% of a week), 1 min, 1 turn, 5k W a turn; coordination 0%, no task 0%; no task named',
    ]);
    assert.deepEqual((await kit.run(['budget', '--usage', '--by', 'session', '--range', '30d'])).stdout.filter((line) => line.startsWith('USAGE alpha')), [
      'USAGE alpha: 15k W (75%), 1 min, 1 turn, 15k W a turn; coordination 0%, no task 0%; no task named',
    ]);
  });

  it('weighs W as budget counts it before pricing: a helper by budget.subagentWeight, a model by budget.modelWeights', async () => {
    const kit = new CliHarness({ ...TEAM, budget: { weeklyLimitW: 1_000_000, subagentWeight: 2, modelWeights: [{ model: 'opus', weight: 3 }] } });
    const sonnet = { ...useRow('bravo', 'work', 10_000, 1, 60), model: 'sonnet' };
    await rollupDay(kit, '2030-01-08', [{ ...useRow('alpha', 'helper', 10_000, 1, 0), model: 'sonnet' }, sonnet, useRow('lead', 'work', 10_000, 1, 60)], [row('alpha', 'T1', 10_000, 0)]);
    assert.deepEqual(await usageNextDay(kit, '--by', 'session'), [
      'USAGE 2030-01-02..2030-01-08, 1 of 7 days rolled up: 60k W (6.0% of a week), 2 min, 3 turns; no day of the 7 before rolled up',
      'USAGE lead: 30k W (3.0% of a week), 1 min, 1 turn, 30k W a turn; coordination 0%, no task 0%; no task named',
      'USAGE alpha: 20k W (2.0% of a week), 0 min, 1 turn, 20k W a turn; coordination 0%, no task 0%; top T1 20k W',
      'USAGE bravo: 10k W (1.0% of a week), 1 min, 1 turn, 10k W a turn; coordination 0%, no task 0%; no task named',
    ]);
    assert.deepEqual((await kit.run(['budget', '--usage', '--by', 'task'])).stdout.filter((line) => line.startsWith('USAGE T1')), ['USAGE T1: 20k W (2.0% of a week), 0 min; by alpha 20k W']);
  });

  it('prints the same table as one JSON object with --json', async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 500, 1, 60)], [row('alpha', 'T1', 500, 60)]);
    kit.clock.advance(DAY_MS);
    const result = await kit.run(['budget', '--usage', '--by', 'session', '--json']);
    ok(result);
    assert.deepEqual(JSON.parse(result.stdout.join('\n')), {
      by: 'session',
      first: '2030-01-02',
      last: '2030-01-08',
      days: 7,
      rolledUp: 1,
      previousRolledUp: 0,
      wPerPct: null,
      other: null,
      w: 500,
      seconds: 60,
      turns: 1,
      previousW: null,
      sessions: [{ team: 'app', session: 'alpha', w: 500, seconds: 60, turns: 1, taskW: 500, noTaskW: 0, previousW: null, tasks: [{ task: 'T1', w: 500, seconds: 60 }] }],
    });
  });

  it('counts --range all from the oldest rolled-up day', async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2029-12-20', [useRow('alpha', 'work', 300, 1, 60)], []);
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 700, 1, 60)], []);
    assert.equal((await usageNextDay(kit, '--by', 'session', '--range', 'all'))[0], 'USAGE 2029-12-20..2030-01-08, 2 of 20 days rolled up: 1k W, 2 min, 2 turns; no day of the 20 before rolled up');
  });
});

describe('teamrig budget --usage --by folder', () => {
  it("adds up the sessions of each project folder: a session's own launch project, else its team's", async () => {
    const kit = new CliHarness({ ...TEAM, team: { id: 'app', project: '/u/dev/app' }, launch: { bravo: { project: '/srv/web' } } });
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 600, 2, 300), useRow('lead', 'coordination-turn', 100, 1, 60), useRow('bravo', 'work', 300, 1, 120)], []);
    assert.deepEqual(await usageNextDay(kit, '--by', 'folder'), [
      'USAGE 2030-01-02..2030-01-08, 1 of 7 days rolled up: 1k W, 8 min, 4 turns; no day of the 7 before rolled up',
      'USAGE ~/dev/app: 700 W (70%), 6 min, 3 turns, 2 sessions; top alpha 600 W, lead 100 W',
      'USAGE /srv/web: 300 W (30%), 2 min, 1 turn, 1 session; top bravo 300 W',
    ]);
  });

  it('names no folder for a session whose team sets none', async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 500, 1, 60)], []);
    assert.deepEqual((await usageNextDay(kit, '--by', 'folder')).slice(1), ['USAGE no folder: 500 W (100%), 1 min, 1 turn, 1 session; top alpha 500 W']);
  });

  it('puts the rows under folders with --json, with no projects key beside it', async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 500, 1, 60)], []);
    kit.clock.advance(DAY_MS);
    const result = await kit.run(['budget', '--usage', '--by', 'folder', '--json']);
    ok(result);
    const usage: unknown = JSON.parse(result.stdout.join('\n'));
    assert.ok(isRecord(usage), 'a JSON object');
    assert.equal(usage['by'], 'folder');
    assert.equal('projects' in usage, false);
    assert.deepEqual(usage['folders'], [{ group: 'no folder', w: 500, seconds: 60, turns: 1, previousW: null, sessions: 1, top: [{ team: 'app', session: 'alpha', w: 500 }] }]);
  });

  it('folds the folders past 20 into one other row that counts folders', async () => {
    const ids = Array.from({ length: 22 }, (_, at) => `s${at + 1}`);
    const kit = new CliHarness({ ...TEAM, sessions: ['lead', ...ids], launch: Object.fromEntries(ids.map((id) => [id, { project: `/srv/${id}` }])) });
    await rollupDay(kit, '2030-01-08', ids.map((id) => useRow(id, 'work', 500, 1, 60)), []);
    assert.equal((await usageNextDay(kit, '--by', 'folder')).at(-1), 'USAGE other: 2 more folders, 1k W (9%), 2 min');
  });

  it('refuses the old word project with a line naming the new one', async () => {
    const result = await new CliHarness().run(['budget', '--usage', '--by', 'project']);
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--by project is now --by folder/);
  });
});

describe('teamrig budget --usage --by task', () => {
  it('ranks the tasks by W, each with the sessions that spent it and its trend, work naming no task left out', async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 700, 2, 600), useRow('bravo', 'work', 300, 1, 120)], [row('alpha', 'T1', 600, 300), row('alpha', null, 100, 300), row('bravo', 'T1', 200, 60), row('bravo', 'T2', 100, 60)]);
    await rollupDay(kit, '2030-01-01', [useRow('alpha', 'work', 500, 1, 60)], [row('alpha', 'T1', 400, 30), row('alpha', null, 100, 30)]);
    assert.deepEqual(await usageNextDay(kit, '--by', 'task'), [
      'USAGE 2030-01-02..2030-01-08, 1 of 7 days rolled up: 1k W, 12 min, 3 turns; +100% on the 7 days before',
      'USAGE T1: 800 W (80%), 6 min; +100%; by alpha 600 W, bravo 200 W',
      'USAGE T2: 100 W (10%), 1 min; new; by bravo 100 W',
    ]);
    assert.deepEqual(usageIn(await kit.run(['budget', 'bravo', '--usage', '--by', 'task'])).slice(1), ['USAGE T1: 200 W (67%), 1 min; new; by bravo 200 W', 'USAGE T2: 100 W (33%), 1 min; new; by bravo 100 W']);
  });

  it("names each task with its team with --tree, as two teams' T1 are two tasks", async () => {
    const kit = await treeHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 600, 1, 60)], [row('alpha', 'T1', 600, 60)]);
    await rollupDay(kit, '2030-01-08', [useRow('front', 'work', 400, 1, 60)], [row('front', 'T1', 400, 60)], 'web');
    assert.deepEqual((await usageNextDay(kit, '--by', 'task', '--tree', '--session', 'lead')).slice(1), ['USAGE app/T1: 600 W (60%), 1 min; by app/alpha 600 W', 'USAGE web/T1: 400 W (40%), 1 min; by web/front 400 W']);
  });

  it('lists at most 20 rows, folding the rest into one other row, in the lines and in --json', async () => {
    const kit = new CliHarness();
    const tasks = Array.from({ length: 23 }, (_, at) => row('alpha', `T${at + 1}`, 1000 - at * 10, 60));
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 30_000, 1, 1380)], tasks);
    const lines = await usageNextDay(kit, '--by', 'task');
    assert.equal(lines.length, 1 + 20 + 1);
    assert.equal(lines[20], 'USAGE T20: 810 W (3%), 1 min; by alpha 810 W');
    assert.equal(lines[21], 'USAGE other: 3 more tasks, 2k W (8%), 3 min');
    const result = await kit.run(['budget', '--usage', '--by', 'task', '--json']);
    ok(result);
    const usage: unknown = JSON.parse(result.stdout.join('\n'));
    assert.ok(isRecord(usage) && Array.isArray(usage['tasks']), 'a JSON object with a tasks list');
    assert.equal(usage['tasks'].length, 20);
    assert.deepEqual(usage['other'], { rows: 3, w: 2370, seconds: 180 });
  });

  it("puts the rows under the cut's own key with --json", async () => {
    const kit = new CliHarness();
    await rollupDay(kit, '2030-01-08', [useRow('alpha', 'work', 500, 1, 60)], [row('alpha', 'T1', 500, 60)]);
    kit.clock.advance(DAY_MS);
    const result = await kit.run(['budget', '--usage', '--by', 'task', '--json']);
    ok(result);
    const usage: unknown = JSON.parse(result.stdout.join('\n'));
    assert.ok(isRecord(usage), 'a JSON object');
    assert.equal(usage['sessions'], undefined);
    assert.deepEqual(usage['tasks'], [{ team: 'app', task: 'T1', w: 500, seconds: 60, previousW: null, top: [{ team: 'app', session: 'alpha', w: 500 }] }]);
  });
});

describe('teamrig budget --usage: what it refuses', () => {
  it('refuses a cut it does not know, --usage without --by, and the usage flags without --usage', async () => {
    const kit = new CliHarness();
    for (const args of [
      ['budget', '--usage', '--by', 'colour'],
      ['budget', '--usage'],
      ['budget', '--usage', '--by', 'task', '--burn'],
      ['budget', '--by', 'task'],
      ['budget', '--json'],
      ['budget', '--range', '30d'],
    ]) {
      assert.equal((await kit.run(args)).code, EXIT.usage, args.join(' '));
    }
  });
});
