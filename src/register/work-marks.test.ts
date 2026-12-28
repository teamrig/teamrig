import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_VERSION, type RegisterEvent, type TaskFields } from './events.ts';
import { workMarksOf } from './work-marks.ts';

const FIELDS: TaskFields = { title: 'Ship it', description: null, owner: 'alpha', source: 'lead', ref: null, priority: 2, due: null, goals: [], noGoal: false, week: null, after: [], size: null, type: null, critical: false, pin: null, exempt: null, workClass: null, prepares: null, level: null, designFile: null };

const NINE = '2030-01-08T09:00:00.000Z';
const TEN = '2030-01-08T10:00:00.000Z';
const ELEVEN = '2030-01-08T11:00:00.000Z';
const NOON = '2030-01-08T12:00:00.000Z';

function create(id: string, at: string, by: string, owner: string): RegisterEvent {
  return { v: EVENT_VERSION, type: 'create', id, at, by, task: { ...FIELDS, owner } };
}

function status(id: string, at: string, by: string): RegisterEvent {
  return { v: EVENT_VERSION, type: 'status', id, at, by, status: 'in-progress', note: 'n', evidence: null, skill: null };
}

function update(id: string, at: string, by: string, changes: Partial<TaskFields>): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id, at, by, changes, note: 'n' };
}

describe('workMarksOf', () => {
  it("marks the owner's own status changes and updates, and neither a create nor another's event", () => {
    const events = [create('T1', NINE, 'alpha', 'alpha'), status('T1', TEN, 'alpha'), update('T1', ELEVEN, 'lead', { priority: 1 }), update('T1', NOON, 'alpha', {})];
    assert.deepEqual(workMarksOf(events, 0, new Map()), [
      { session: 'alpha', task: 'T1', at: Date.parse(TEN) },
      { session: 'alpha', task: 'T1', at: Date.parse(NOON) },
    ]);
  });

  it('marks a hand-over for the owner who wrote it, and the new owner from then on', () => {
    const events = [create('T1', NINE, 'lead', 'alpha'), update('T1', TEN, 'alpha', { owner: 'bravo' }), status('T1', ELEVEN, 'alpha'), status('T1', NOON, 'bravo')];
    assert.deepEqual(workMarksOf(events, 0, new Map()), [
      { session: 'alpha', task: 'T1', at: Date.parse(TEN) },
      { session: 'bravo', task: 'T1', at: Date.parse(NOON) },
    ]);
  });

  it('knows the owner of a task created before the events from how it stood then', () => {
    assert.deepEqual(workMarksOf([status('T1', TEN, 'alpha')], 0, new Map([['T1', { owner: 'alpha' }]])), [{ session: 'alpha', task: 'T1', at: Date.parse(TEN) }]);
    assert.deepEqual(workMarksOf([status('T1', TEN, 'alpha')], 0, new Map()), []);
  });

  it('follows a hand-over before the start, and marks only from the start on, oldest first', () => {
    const events = [create('T1', NINE, 'lead', 'alpha'), update('T1', NINE, 'alpha', { owner: 'bravo' }), status('T1', NOON, 'bravo'), update('T1', TEN, 'bravo', {})];
    assert.deepEqual(workMarksOf(events, Date.parse(TEN), new Map()), [
      { session: 'bravo', task: 'T1', at: Date.parse(TEN) },
      { session: 'bravo', task: 'T1', at: Date.parse(NOON) },
    ]);
  });

  it('marks no move to another team and no import', () => {
    const moved: RegisterEvent = { v: EVENT_VERSION, type: 'moved', id: 'T1', at: TEN, by: 'alpha', to: 'web' };
    const imported: RegisterEvent = { v: EVENT_VERSION, type: 'imported', id: 'T1', at: ELEVEN, by: 'alpha', manifestSha256: 'a'.repeat(64) };
    assert.deepEqual(workMarksOf([create('T1', NINE, 'alpha', 'alpha'), moved, imported], 0, new Map()), []);
  });
});
