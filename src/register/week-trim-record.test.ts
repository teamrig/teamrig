import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TimeZone } from '../core/zone.ts';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import { NO_TASKS_ELSEWHERE, TaskTree } from './tree.ts';
import { keptAt, type TrimKept } from './week-trim.ts';
import {
  markUndone,
  newestRecordDay,
  parseTrimRecord,
  partsToApply,
  planPartApply,
  planTrimUndo,
  recordDaysOf,
  recordFileOf,
  trimRecordText,
  withRun,
  type PartPlan,
  type TrimMode,
  type TrimPart,
  type TrimPartMove,
  type TrimRecord,
  type TrimRun,
} from './week-trim-record.ts';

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

/** A move of an open p2 task from this week to the next, as the root picked it. */
const PART_MOVE: TrimPartMove = { id: 'T1', weekBefore: '2030-01-07', weekAfter: '2030-01-14', status: 'open', priority: 2 };

/** web's part: T1 open p2 and T2 open p3, each from this week to the next. */
function webPart(): TrimPart {
  return { team: 'web', quotaPct: 20, moves: [PART_MOVE, { ...PART_MOVE, id: 'T2', priority: 3 }] };
}

function tasksOf(...tasks: readonly Partial<Task>[]): Map<string, Task> {
  return new Map(tasks.map((fields) => testTask(fields)).map((task) => [task.id, task]));
}

/** What the keep rules keep of the week 2030-01-07 in `tasks`, read as a sub-team's day start reads it. */
function keptIn(tasks: ReadonlyMap<string, Task>): ReadonlyMap<string, TrimKept> {
  const week = '2030-01-07';
  const tree = new TaskTree(tasks, new Date('2030-01-08T10:00:00.000Z'), TimeZone.UTC, week);
  return keptAt({ tasks, tree, elsewhere: NO_TASKS_ELSEWHERE, week });
}

/** What web's day start does with `part` of a root run of `mode`, in a register whose owner source is `owner`. */
function planned(part: TrimPart, tasks: ReadonlyMap<string, Task>, mode: TrimMode = 'apply'): PartPlan {
  return planPartApply(part, { tasks, kept: keptIn(tasks), mode, ownerSource: 'owner' });
}

describe('week trim record', () => {
  it('reads back what it writes, an undone run included', () => {
    const record: TrimRecord = { day: DAY, runs: [runOf({ undone: '2030-01-08T03:00:00.000Z' }), runOf({ mode: 'auto' })] };
    assert.deepEqual(parseTrimRecord(trimRecordText(record)), record);
  });

  it("reads back a root run's parts and a sub-team run's source", () => {
    const record: TrimRecord = {
      day: DAY,
      runs: [runOf({ parts: [webPart()] }), runOf({ mode: 'part', from: { team: 'app', day: DAY, stamp: '2030-01-08T02:00:00.000Z' } })],
    };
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
      { ...good, runs: [{ ...good.runs[0], parts: [{ ...webPart(), quotaPct: 'all' }] }] },
      { ...good, runs: [{ ...good.runs[0], parts: [{ ...webPart(), moves: [{ ...PART_MOVE, status: 'paused' }] }] }] },
      { ...good, runs: [{ ...good.runs[0], from: { team: 'app', day: 'today', stamp: 'x' } }] },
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

  it('lists every day with a record, newest first', () => {
    assert.deepEqual(recordDaysOf([recordFileOf('2030-01-07'), 'notes.txt', recordFileOf(DAY), recordFileOf('2030-01-06')]), [DAY, '2030-01-07', '2030-01-06']);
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

describe('partsToApply', () => {
  const STAMP = '2030-01-08T02:00:00.000Z';

  it("gives each standing run's part for the team, never an undone run's, nor another team's", () => {
    const other: TrimPart = { ...webPart(), team: 'ops' };
    const root: TrimRecord = {
      day: DAY,
      runs: [runOf({ parts: [webPart()], undone: '2030-01-08T03:00:00.000Z' }), runOf({ stamp: STAMP, parts: [other, webPart()] }), runOf({ stamp: 'no parts' })],
    };
    assert.deepEqual(
      partsToApply(root, 'web', undefined).map((each) => [each.run.stamp, each.part.team]),
      [[STAMP, 'web']],
    );
    assert.deepEqual(partsToApply(root, 'ui', undefined), []);
  });

  it("leaves out a part the team's own record already applied, so it is applied once", () => {
    const root: TrimRecord = { day: DAY, runs: [runOf({ stamp: STAMP, parts: [webPart()] })] };
    const own: TrimRecord = { day: DAY, runs: [runOf({ mode: 'part', moves: [], from: { team: 'app', day: DAY, stamp: STAMP } })] };
    assert.deepEqual(partsToApply(root, 'web', own), []);
  });
});

describe('planPartApply', () => {
  it('moves each task as the root picked it', () => {
    const tasks = tasksOf({ id: 'T1', week: '2030-01-07', priority: 2 }, { id: 'T2', week: '2030-01-07', priority: 3 });
    const plan = planned(webPart(), tasks);
    assert.deepEqual(plan, {
      apply: [
        { id: 'T1', weekBefore: '2030-01-07', weekAfter: '2030-01-14' },
        { id: 'T2', weekBefore: '2030-01-07', weekAfter: '2030-01-14' },
      ],
      skipped: [],
    });
  });

  it("skips a task its team's lead changed since the card: started, re-prioritised, replanned, waited on, gone", () => {
    const part: TrimPart = { ...webPart(), moves: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((id) => ({ ...PART_MOVE, id })) };
    const tasks = tasksOf(
      { id: 'T1', week: '2030-01-07', priority: 2, status: 'in-progress' },
      { id: 'T2', week: '2030-01-07', priority: 1 },
      { id: 'T3', week: '2030-01-21', priority: 2 },
      { id: 'T4', week: '2030-01-07', priority: 2 },
      { id: 'T6', week: '2030-01-07', priority: 2, status: 'verifying' },
      { id: 'T7', week: '2030-01-07', priority: 2, owner: 'beta', status: 'waiting', waits: [{ kind: 'task', id: 'T4' }] },
    );
    assert.deepEqual(planned(part, tasks), {
      apply: [],
      skipped: [
        { id: 'T1', why: 'kept: in-progress' },
        { id: 'T2', why: 're-prioritised since: p1, not p2' },
        { id: 'T3', why: 'replanned since: week 2030-01-21, not 2030-01-07' },
        { id: 'T4', why: 'kept: waited-on' },
        { id: 'T5', why: 'no such task any more' },
        { id: 'T6', why: 'changed since: verifying, not open' },
      ],
    });
  });

  it("re-runs the keep rules in its own register: exempted, due, a blocker or needed since the root's run all stay", () => {
    const part: TrimPart = { ...webPart(), moves: ['T1', 'T2', 'T3', 'T4'].map((id) => ({ ...PART_MOVE, id })) };
    const tasks = tasksOf(
      { id: 'T1', week: '2030-01-07', priority: 2, exempt: 'lead' },
      { id: 'T2', week: '2030-01-07', priority: 2, due: '2030-01-10' },
      { id: 'T3', week: '2030-01-07', priority: 2 },
      { id: 'T4', week: '2030-01-07', priority: 2 },
      { id: 'T5', week: '2030-01-07', priority: 0, after: ['T4'] },
    );
    // T3 became a blocker since: the record's p2 no longer matches, yet the keep rule names it first.
    const blocker = new Map(tasks).set('T3', testTask({ id: 'T3', week: '2030-01-07', priority: -1 }));
    assert.deepEqual(planned(part, blocker).skipped, [
      { id: 'T1', why: 'kept: exempted' },
      { id: 'T2', why: 'kept: due' },
      { id: 'T3', why: 'kept: blocker' },
      { id: 'T4', why: 'kept: needed, needed by T5' },
    ]);
  });

  it('never moves a p0 or an in-progress task a record names, even with its status and priority matching', () => {
    const part: TrimPart = {
      ...webPart(),
      moves: [
        { ...PART_MOVE, id: 'T1', priority: 0 },
        { ...PART_MOVE, id: 'T2', status: 'in-progress' },
      ],
    };
    const tasks = tasksOf({ id: 'T1', week: '2030-01-07', priority: 0 }, { id: 'T2', week: '2030-01-07', priority: 2, status: 'in-progress' });
    assert.deepEqual(planned(part, tasks), {
      apply: [],
      skipped: [
        { id: 'T1', why: 'kept: p0' },
        { id: 'T2', why: 'kept: in-progress' },
      ],
    });
  });

  it('skips a move to any week but the one after its own, and one from a week that is no day', () => {
    const part: TrimPart = {
      ...webPart(),
      moves: [
        { ...PART_MOVE, id: 'T1', weekAfter: '2031-01-06' },
        { ...PART_MOVE, id: 'T2', weekAfter: '2030-01-07' },
        { ...PART_MOVE, id: 'T3', weekBefore: 'soon' },
      ],
    };
    const tasks = tasksOf({ id: 'T1', week: '2030-01-07', priority: 2 }, { id: 'T2', week: '2030-01-07', priority: 2 }, { id: 'T3', week: '2030-01-07', priority: 2 });
    assert.deepEqual(planned(part, tasks), {
      apply: [],
      skipped: [
        { id: 'T1', why: 'wrong target: week 2031-01-06 is not the one after 2030-01-07' },
        { id: 'T2', why: 'wrong target: week 2030-01-07 is not the one after 2030-01-07' },
        { id: 'T3', why: 'wrong target: week 2030-01-14 is not the one after soon' },
      ],
    });
  });

  it("keeps an owner-ordered task out of an auto run's part, and moves it in a run the owner was asked about", () => {
    const part: TrimPart = { ...webPart(), moves: [PART_MOVE] };
    const tasks = tasksOf({ id: 'T1', week: '2030-01-07', priority: 2, source: 'owner' });
    assert.deepEqual(planned(part, tasks, 'auto'), {
      apply: [],
      skipped: [{ id: 'T1', why: "owner-ordered: an auto run never moves it without the owner's answer" }],
    });
    for (const mode of ['apply', 'default'] as const) {
      assert.deepEqual(planned(part, tasks, mode).apply, [{ id: 'T1', weekBefore: '2030-01-07', weekAfter: '2030-01-14' }], mode);
    }
  });
});
