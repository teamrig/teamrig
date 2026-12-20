import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import { markUndone, newestRecordDay, parseTrimRecord, planTrimUndo, recordFileOf, trimRecordText, withRun, type TrimRecord, type TrimRun } from './week-trim-record.ts';

const DAY = '2030-01-08';

function runOf(fields: Partial<TrimRun> = {}): TrimRun {
  return {
    stamp: '2030-01-08T02:00:00.000Z',
    by: 'lead',
    mode: 'apply',
    forecastPct: 115,
    afterPct: 95,
    moves: [
      { id: 'T1', weekBefore: '2030-01-07', weekAfter: '2030-01-14' },
      { id: 'T2', weekBefore: '2030-01-07', weekAfter: '2030-01-14' },
    ],
    ...fields,
  };
}

function tasksOf(...tasks: readonly Partial<Task>[]): Map<string, Task> {
  return new Map(tasks.map((fields) => testTask(fields)).map((task) => [task.id, task]));
}

describe('week trim record', () => {
  it('reads back what it writes, an undone run included', () => {
    const record: TrimRecord = { day: DAY, runs: [runOf({ undone: '2030-01-08T03:00:00.000Z' }), runOf({ mode: 'auto' })] };
    assert.deepEqual(parseTrimRecord(trimRecordText(record)), record);
  });

  it('is no record when any field is missing or of the wrong kind', () => {
    const good = JSON.parse(trimRecordText({ day: DAY, runs: [runOf()] }));
    const broken = [
      { ...good, day: 'today' },
      { ...good, runs: 'none' },
      { ...good, runs: [{ ...good.runs[0], mode: 'sometimes' }] },
      { ...good, runs: [{ ...good.runs[0], forecastPct: '115' }] },
      { ...good, runs: [{ ...good.runs[0], moves: [{ id: 'T1', weekBefore: '2030-01-07' }] }] },
    ];
    for (const value of broken) {
      assert.equal(parseTrimRecord(JSON.stringify(value)), undefined, JSON.stringify(value));
    }
    assert.equal(parseTrimRecord('not json'), undefined);
  });

  it('adds a run to the day, starting the day with none', () => {
    const first = withRun(undefined, DAY, runOf());
    assert.equal(first.runs.length, 1);
    assert.equal(withRun(first, DAY, runOf({ mode: 'auto' })).runs.length, 2);
  });

  it("names the newest day from the folder's entries, leaving out other files", () => {
    assert.equal(newestRecordDay([recordFileOf('2030-01-07'), recordFileOf(DAY), 'notes.txt', '2030-01-09.tmp']), DAY);
    assert.equal(newestRecordDay([]), undefined);
  });
});

describe('planTrimUndo', () => {
  it('puts each moved task back to its tag before', () => {
    const plan = planTrimUndo({ day: DAY, runs: [runOf()] }, tasksOf({ id: 'T1', week: '2030-01-14' }, { id: 'T2', week: '2030-01-14' }));
    assert.deepEqual(plan, { kind: 'plan', run: 0, restore: [{ id: 'T1', week: '2030-01-07' }, { id: 'T2', week: '2030-01-07' }], skipped: [] });
  });

  it('skips and names a task replanned by hand since, and one that is gone', () => {
    const plan = planTrimUndo({ day: DAY, runs: [runOf()] }, tasksOf({ id: 'T1', week: '2030-01-21' }));
    assert.deepEqual(plan, {
      kind: 'plan',
      run: 0,
      restore: [],
      skipped: [
        { id: 'T1', why: 'replanned since: week 2030-01-21, not 2030-01-14' },
        { id: 'T2', why: 'no such task any more' },
      ],
    });
  });

  it('undoes the newest run still standing, and refuses once every run is undone', () => {
    const record: TrimRecord = { day: DAY, runs: [runOf(), runOf({ moves: [{ id: 'T3', weekBefore: '2030-01-07', weekAfter: '2030-01-14' }] })] };
    const tasks = tasksOf({ id: 'T1', week: '2030-01-14' }, { id: 'T2', week: '2030-01-14' }, { id: 'T3', week: '2030-01-14' });
    const newest = planTrimUndo(record, tasks);
    assert.equal(newest.kind === 'plan' ? newest.run : undefined, 1);
    const once = markUndone(record, 1, '2030-01-08T04:00:00.000Z');
    assert.equal(once.runs[1]?.undone, '2030-01-08T04:00:00.000Z');
    const older = planTrimUndo(once, tasks);
    assert.equal(older.kind === 'plan' ? older.run : undefined, 0);
    assert.deepEqual(planTrimUndo(markUndone(once, 0, '2030-01-08T05:00:00.000Z'), tasks), {
      kind: 'refused',
      reason: `every week trim of ${DAY} is undone already`,
    });
  });
});
