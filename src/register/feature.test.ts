import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TimeZone } from '../core/zone.ts';
import { testConfig } from '../testing/config.ts';
import { testRanking } from '../testing/ranking.ts';
import { testTask } from '../testing/task.ts';
import { checkTasks } from './check.ts';
import { groupUnderFeatures, type FeatureRow } from './feature.ts';
import type { Task } from './fold.ts';
import { NO_TASKS_ELSEWHERE } from './tree.ts';

const NOW = new Date('2030-01-10T12:00:00.000Z');
const FRESH = '2030-01-10T09:00:00.000Z';
const OLD = '2030-01-01T00:00:00.000Z';
const CONFIG = testConfig().register;
const seen = { ownerSeenAt: FRESH, updatedAt: FRESH };

function flagsOf(tasks: readonly Task[], ranking = testRanking({})): string[] {
  return checkTasks(tasks, NOW, TimeZone.UTC, null, CONFIG, NO_TASKS_ELSEWHERE, ranking).map((flag) => `${flag.kind} ${flag.task.id}: ${flag.detail}`);
}

describe('check on a feature (T5201)', () => {
  const part = (id: string, overrides: Partial<Task> = {}) => testTask({ id, ...seen, ...overrides });
  const feature = (overrides: Partial<Task> = {}) => testTask({ id: 'T9', level: 'feature', after: ['T1', 'T2'], ...seen, ...overrides });

  it('flags FEATURE-READY once every part is done or dropped, and not before', () => {
    const finished = [part('T1', { status: 'done' }), part('T2', { status: 'dropped' })];
    assert.deepEqual(flagsOf([...finished, feature()]), ['FEATURE-READY T9: every part (T1, T2) is finished: close it']);
    assert.deepEqual(flagsOf([part('T1', { status: 'done' }), part('T2'), feature()]), [], 'one part still open');
    assert.deepEqual(flagsOf([feature({ after: [] })]), [], 'a feature with no part has nothing finished');
    assert.deepEqual(flagsOf([...finished, feature({ status: 'done' })]), [], 'a closed feature');
    assert.deepEqual(flagsOf([...finished, feature({ level: null })]), [], 'a plain task planned after them is no feature');
  });

  it('raises no URGENT for an open p0 feature free to start', () => {
    assert.deepEqual(flagsOf([feature({ priority: 0, after: [] })]), []);
    assert.match(flagsOf([feature({ priority: 0, after: [], level: null })])[0] ?? '', /^URGENT T9/);
  });

  it('raises no STALE for a feature in progress past the window', () => {
    assert.deepEqual(flagsOf([feature({ status: 'in-progress', statusAt: OLD, after: [] })]), []);
    assert.match(flagsOf([feature({ status: 'in-progress', statusAt: OLD, after: [], level: null })])[0] ?? '', /^STALE T9/);
  });

  it('raises no PRIORITY-SKIP for work in progress below an open feature, nor on a feature in progress', () => {
    const since = { assignedAt: '2030-01-08T09:00:00.000Z', statusAt: '2030-01-08T09:00:00.000Z', priorityAt: '2030-01-08T09:00:00.000Z' };
    const working = part('T2', { status: 'in-progress', ...since });
    const open = feature({ ...since, after: [] });
    assert.deepEqual(flagsOf([open, working], testRanking({ classes: { T9: 'Roadmap' } })), []);
    assert.match(flagsOf([{ ...open, level: null }, working], testRanking({ classes: { T9: 'Roadmap' } }))[0] ?? '', /^PRIORITY-SKIP T2/);
    const ahead = part('T1', since);
    assert.deepEqual(flagsOf([ahead, feature({ status: 'in-progress', ...since, after: [] })], testRanking({ classes: { T1: 'Roadmap' } })), []);
  });

  it('neither holds nor counts a feature in its owner\'s p1 pace', () => {
    const p1 = (id: string, overrides: Partial<Task> = {}) => testTask({ id, priority: 1, assignedAt: OLD, statusAt: OLD, priorityAt: OLD, ...seen, ...overrides });
    const paces = (tasks: readonly Task[]) => flagsOf(tasks).filter((line) => line.startsWith('OVER-PACE'));
    assert.deepEqual(paces([p1('T1'), p1('T9', { level: 'feature' })]), [], 'a held feature is no second held task');
    const closed = p1('T8', { level: 'feature', status: 'done', statusAt: '2030-01-08T09:00:00.000Z' });
    assert.equal(paces([p1('T1'), p1('T2'), closed]).length, 1, 'a closed feature is no finished pace');
  });
});

describe('groupUnderFeatures (T5201)', () => {
  const at = (id: string, overrides: Partial<Task> = {}, team?: string): FeatureRow => ({ task: testTask({ id, ...overrides }), team });
  const shape = (rows: readonly FeatureRow[]) =>
    groupUnderFeatures(rows).map(({ row, depth }) => `${'  '.repeat(depth)}${row.team === undefined ? '' : `${row.team}/`}${row.task.id}`);

  it('moves a listed feature\'s listed parts under it, in the given order, leaving other rows in place', () => {
    const rows = [at('T3'), at('T1'), at('T9', { level: 'feature', after: ['T1', 'T4', 'T3'] }), at('T5')];
    assert.deepEqual(shape(rows), ['T9', '  T3', '  T1', 'T5'], 'T4 is not listed, so it is not shown');
  });

  it('nests a feature that is a part with its own parts, and puts a part of two features under the first', () => {
    const rows = [at('T8', { level: 'feature', after: ['T9', 'T2'] }), at('T9', { level: 'feature', after: ['T1', 'T2'] }), at('T1'), at('T2')];
    assert.deepEqual(shape(rows), ['T8', '  T9', '    T1', '  T2']);
  });

  it('never takes a row of another team as a part, nor a plain task\'s after as parts', () => {
    const rows = [at('T9', { level: 'feature', after: ['T1'] }), at('T1', {}, 'web'), at('T7', { after: ['T2'] }), at('T2')];
    assert.deepEqual(shape(rows), ['T9', 'web/T1', 'T7', 'T2']);
  });

  it('keeps every row of a loop of features, after the rest', () => {
    const rows = [at('T1', { level: 'feature', after: ['T2'] }), at('T3'), at('T2', { level: 'feature', after: ['T1'] })];
    assert.deepEqual(shape(rows), ['T3', 'T1', '  T2']);
  });
});
