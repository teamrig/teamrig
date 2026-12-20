import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TimeZone } from '../core/zone.ts';
import { TEST_OWNER_SOURCE } from '../testing/ranking.ts';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import { NO_TASKS_ELSEWHERE, TaskTree } from './tree.ts';
import { trimLines, weekTrim, type TrimInput, type WeekTrim } from './week-trim.ts';

const week = '2030-01-07';
const NOW = new Date('2030-01-08T10:00:00.000Z');

function inputOf(tasks: readonly Partial<Task>[], fields: Partial<Omit<TrimInput, 'tasks' | 'tree'>> = {}): TrimInput {
  const all = new Map(tasks.map((overrides) => testTask({ week, ...overrides })).map((task) => [task.id, task]));
  return {
    tasks: all,
    tree: new TaskTree(all, NOW, TimeZone.UTC, week),
    elsewhere: NO_TASKS_ELSEWHERE,
    week,
    usedPct: 60,
    targetPct: 90,
    ownerSource: TEST_OWNER_SOURCE,
    ...fields,
  };
}

function trimOf(tasks: readonly Partial<Task>[], fields: Partial<Omit<TrimInput, 'tasks' | 'tree'>> = {}): WeekTrim {
  return weekTrim(inputOf(tasks, fields));
}

function movedIds(trim: WeekTrim): string[] {
  return trim.moves.map(({ task }) => task.id);
}

function keptReasons(trim: WeekTrim): Record<string, string> {
  return Object.fromEntries(trim.kept.map(({ task, reason }) => [task.id, reason]));
}

describe('weekTrim forecast', () => {
  it('is the use plus the sized to-do tasks of the week, leaving out verifying, finished and other weeks', () => {
    const trim = trimOf([
      { id: 'T1', size: 10 },
      { id: 'T2', size: 5, status: 'waiting' },
      { id: 'T3', size: 50, status: 'verifying' },
      { id: 'T4', size: 50, status: 'done' },
      { id: 'T5', size: 50, week: '2030-01-14' },
    ]);
    assert.equal(trim.forecast.kind, 'read');
    assert.equal(trim.forecast.kind === 'read' ? trim.forecast.forecastPct : undefined, 75);
    assert.equal(trim.nextWeek, '2030-01-14');
  });

  it("counts an unsized task at the median of the week's sized ones once there are 3", () => {
    const trim = trimOf([{ id: 'T1', size: 2 }, { id: 'T2', size: 4 }, { id: 'T3', size: 9 }, { id: 'T4' }]);
    assert.deepEqual(trim.forecast, { kind: 'read', usedPct: 60, plannedPct: 19, forecastPct: 79, typicalPct: 4, typicalFrom: 'week', sized: 3, estimated: 1 });
  });

  it('falls back to the done sized tasks of the last 4 week tags under 3 sized ones', () => {
    const trim = trimOf([
      { id: 'T1', size: 2 },
      { id: 'T2' },
      { id: 'T3', size: 6, status: 'done', week: '2029-12-17' },
      { id: 'T4', size: 8, status: 'done', week: '2029-12-31' },
      { id: 'T5', size: 99, status: 'done', week: '2029-12-10' },
      { id: 'T6', size: 99, status: 'dropped', week: '2029-12-31' },
    ]);
    assert.equal(trim.forecast.kind === 'read' ? trim.forecast.typicalPct : undefined, 7);
    assert.equal(trim.forecast.kind === 'read' ? trim.forecast.typicalFrom : undefined, 'history');
  });

  it('has no forecast for unsized work with no size to estimate it by, and moves nothing', () => {
    const trim = trimOf([{ id: 'T1', size: 2 }, { id: 'T2' }], { usedPct: 99 });
    assert.deepEqual(trim.forecast, { kind: 'none', why: 'no-sizes', unsized: 1 });
    assert.deepEqual(trim.moves, []);
    assert.match(trimLines(trim)[0] ?? '', /1 to do without a size/);
  });

  it('has no forecast with no reading of the week', () => {
    const trim = trimOf([{ id: 'T1', size: 50 }], { usedPct: undefined });
    assert.deepEqual(trim.forecast, { kind: 'none', why: 'no-reading', unsized: 0 });
    assert.deepEqual(trimLines(trim), ['forecast: unknown (no status-line reading of the week yet)']);
  });
});

describe('weekTrim pick', () => {
  it('moves nothing within the target', () => {
    const trim = trimOf([{ id: 'T1', size: 30, priority: 3 }]);
    assert.deepEqual(trim.moves, []);
    assert.equal(trim.afterPct, 90);
    assert.match(trimLines(trim).join('\n'), /within the week's target \(90%\): nothing to move/);
  });

  it('moves the lowest priority first and stops at the first move that brings it within the target', () => {
    const trim = trimOf([
      { id: 'T1', size: 10, priority: 1 },
      { id: 'T2', size: 10, priority: 3 },
      { id: 'T3', size: 10, priority: 2 },
      { id: 'T4', size: 5, priority: 2 },
    ]);
    // 60 + 35 = 95 over 90: the p3 alone brings it to 85.
    assert.deepEqual(movedIds(trim), ['T2']);
    assert.equal(trim.afterPct, 85);
    assert.equal(trim.gapPct, 0);
  });

  it('keeps a task the caller named, and moves the next one in its place', () => {
    const trim = trimOf(
      [
        { id: 'T1', size: 10, priority: 1 },
        { id: 'T2', size: 10, priority: 3 },
        { id: 'T3', size: 10, priority: 2 },
      ],
      { usedPct: 65, keep: new Set(['T2']) },
    );
    assert.deepEqual(movedIds(trim), ['T3']);
    assert.equal(keptReasons(trim)['T2'], 'named');
    assert.match(trimLines(trim).at(-1) ?? '', /^kept 1: named 1$/);
  });

  it('moves the task plan order reaches last first among the same priority', () => {
    const input = inputOf([
      { id: 'T1', size: 10 },
      { id: 'T2', size: 10 },
    ]);
    const [first, last] = [...input.tasks.values()].sort((a, b) => input.tree.byPlanOrder(a, b));
    assert.notEqual(first, undefined);
    assert.deepEqual(movedIds(weekTrim({ ...input, usedPct: 75 })), [last?.id]);
  });

  it("moves an owner-sourced task after the others of its priority, and before a higher priority's", () => {
    const trim = trimOf(
      [
        { id: 'T1', size: 10, priority: 3, source: TEST_OWNER_SOURCE },
        { id: 'T2', size: 10, priority: 3 },
        { id: 'T3', size: 10, priority: 2 },
      ],
      { usedPct: 75 },
    );
    assert.deepEqual(movedIds(trim), ['T2', 'T1']);
  });

  it('keeps every task the owner said never moves, each with its reason', () => {
    const trim = trimOf(
      [
        { id: 'T1', size: 5, priority: -1 },
        { id: 'T2', size: 5, priority: 0 },
        { id: 'T3', size: 5, status: 'in-progress' },
        { id: 'T4', size: 5 },
        { id: 'T5', size: 5, owner: 'beta', status: 'waiting', waits: [{ kind: 'task', id: 'T4' }] },
        { id: 'T6', size: 5, exempt: 'lead' },
        { id: 'T7', size: 5, due: '2030-01-10' },
        { id: 'T8', size: 5 },
        { id: 'T9', size: 5, priority: 0, after: ['T8'] },
        { id: 'T10', size: 5, due: '2030-02-01' },
      ],
      { usedPct: 90 },
    );
    assert.deepEqual(keptReasons(trim), {
      T1: 'blocker',
      T2: 'p0',
      T3: 'in-progress',
      T4: 'waited-on',
      T6: 'exempted',
      T7: 'due',
      T9: 'p0',
      T8: 'needed',
    });
    assert.equal(trim.kept.find(({ task }) => task.id === 'T8')?.by, 'T9');
    // A due past next week's start may move; T5 waits on its own peer's task but nothing waits on it.
    assert.deepEqual(movedIds(trim).sort(), ['T10', 'T5']);
  });

  it('moves a task with the tasks that need it, counting them in the saving', () => {
    const input = inputOf(
      [
        { id: 'T1', size: 4, priority: 3 },
        { id: 'T2', size: 3, priority: 1, after: ['T1'] },
        { id: 'T3', size: 2, priority: 1, after: ['T2'] },
        { id: 'T4', size: 30, priority: 1 },
      ],
      { usedPct: 58 },
    );
    const trim = weekTrim(input);
    assert.deepEqual(trim.moves, [
      { task: input.tasks.get('T1'), pct: 4, estimated: false },
      { task: input.tasks.get('T2'), pct: 3, estimated: false, with: 'T1' },
      { task: input.tasks.get('T3'), pct: 2, estimated: false, with: 'T2' },
    ]);
    // 58 + 39 = 97: the p3 and the two that need it bring it to 88.
    assert.equal(trim.afterPct, 88);
  });

  it('counts an unsized move at the typical size and marks it estimated', () => {
    const trim = trimOf([{ id: 'T1', size: 10 }, { id: 'T2', size: 10 }, { id: 'T3', size: 10 }, { id: 'T4', priority: 3 }], { usedPct: 55 });
    assert.deepEqual(movedIds(trim), ['T4']);
    assert.equal(trim.moves[0]?.estimated, true);
    assert.match(trimLines(trim).join('\n'), /T4 p3 alpha 10% \(estimated\)/);
  });

  it('names the gap when every task that may move is not enough', () => {
    const trim = trimOf(
      [
        { id: 'T1', size: 20, priority: 0 },
        { id: 'T2', size: 5, priority: 3 },
      ],
      { usedPct: 80 },
    );
    assert.deepEqual(movedIds(trim), ['T2']);
    assert.equal(trim.afterPct, 100);
    assert.equal(trim.gapPct, 10);
    assert.deepEqual(trimLines(trim), [
      'forecast: 105% of the weekly limit (used 80% + planned 25%)',
      'move 1 task(s) (5%) to next week (2030-01-14): forecast 100%',
      '  T2 p3 alpha 5% | Add a health check',
      "not enough: 10% over the week's target (90%) after every task that may move",
      'kept 1: p0 1',
    ]);
  });

  it('says so when it is over and no task may move', () => {
    const trim = trimOf([{ id: 'T1', size: 50, priority: 0 }]);
    assert.deepEqual(trim.moves, []);
    assert.match(trimLines(trim).join('\n'), /over the week's target \(90%\), and no planned task may move/);
  });

  it('refuses a week tag that is no day', () => {
    assert.throws(() => trimOf([], { week: 'soon' }), RangeError);
  });
});
