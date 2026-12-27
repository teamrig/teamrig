import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { callRows, notelessOwnerCalls, type CallRow, type CallsInput } from './calls.ts';
import { EVENT_VERSION, type RegisterEvent, type TaskFields, type UpdateEvent } from './events.ts';
import { foldEvents, type Task } from './fold.ts';
import type { TaskStatus } from './model.ts';
import type { WaitReason } from './waits.ts';

const FIELDS: TaskFields = { title: 'Ship it', description: null, owner: 'alpha', source: 'lead', ref: null, priority: 2, due: null, goals: [], noGoal: false, week: null, after: [], size: null, type: null, critical: false, pin: null, exempt: null, workClass: null, prepares: null, level: null, designFile: null };

const at = (hour: number): string => `2030-01-07T${String(hour).padStart(2, '0')}:00:00.000Z`;

function create(hour: number, fields: Partial<TaskFields> = {}, by = 'lead'): RegisterEvent {
  return { v: EVENT_VERSION, type: 'create', id: 'T1', at: at(hour), by, task: { ...FIELDS, ...fields } };
}

function update(hour: number, by: string, changes: Partial<TaskFields>, extra: Partial<Pick<UpdateEvent, 'note' | 'verdict' | 'decided' | 'decidedOf'>> = {}): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by, changes, note: null, ...extra };
}

function status(hour: number, by: string, value: TaskStatus, note: string | null = null, waits?: readonly WaitReason[]): RegisterEvent {
  const event: RegisterEvent = { v: EVENT_VERSION, type: 'status', id: 'T1', at: at(hour), by, status: value, note, evidence: null, skill: null };
  return waits === undefined ? event : { ...event, waits };
}

const LEADERS = new Set(['lead', 'sub', 'parent/lead']);

function rowsOf(events: readonly RegisterEvent[], window: Partial<Pick<CallsInput, 'since' | 'until' | 'atStart'>> = {}): CallRow[] {
  return callRows({ atStart: new Map(), events, since: 0, until: Date.parse(at(23)), ownerSource: 'owner', isLeader: (by) => LEADERS.has(by), ...window });
}

const OWNER_WAIT: readonly WaitReason[] = [{ kind: 'decision', who: 'owner' }];

describe('callRows: the leaders calls', () => {
  it('lists a leader changing the priority of a task it does not own, from and to', () => {
    const rows = rowsOf([create(9), update(10, 'lead', { priority: 1 }, { note: 'the contributor waits' })]);
    assert.deepEqual(rows, [{ task: 'T1', at: at(10), by: 'lead', kind: 'lead', category: 'priority', changes: [{ field: 'priority', from: 'p2', to: 'p1' }], why: 'the contributor waits', ownerSet: false }]);
  });

  it('gives one row per category when one update changes fields of several', () => {
    const rows = rowsOf([create(9), update(10, 'lead', { priority: 1, due: '2030-01-09', owner: 'bravo', exempt: 'lead' })]);
    assert.deepEqual(
      rows.map((row) => [row.category, row.changes.map((change) => `${change.field}:${String(change.from)}->${String(change.to)}`)]),
      [
        ['priority', ['priority:p2->p1']],
        ['dates', ['due:null->2030-01-09']],
        ['scope', ['owner:alpha->bravo']],
        ['budget', ['exempt:null->lead']],
      ],
    );
  });

  it('skips a field set to the value it already had, and fields no call watches', () => {
    assert.deepEqual(rowsOf([create(9), update(10, 'lead', { priority: 2, title: 'Renamed', size: 3 })]), []);
  });

  it('gives no row for a step a leader adds or closes, as no watched field changes (T5202)', () => {
    const added: RegisterEvent = { v: EVENT_VERSION, type: 'subtask', id: 'T1', at: at(10), by: 'lead', action: 'add', n: 1, title: 'Write the specs' };
    const done: RegisterEvent = { v: EVENT_VERSION, type: 'subtask', id: 'T1', at: at(11), by: 'lead', action: 'done', n: 1 };
    assert.deepEqual(rowsOf([create(9), added, done]), []);
  });

  it('skips a leader editing its own task, and a session that leads no one', () => {
    assert.deepEqual(rowsOf([create(9, { owner: 'lead' }), update(10, 'lead', { priority: 1 })]), []);
    assert.deepEqual(rowsOf([create(9), update(10, 'bravo', { priority: 1 })]), []);
  });

  it("counts a parent team's lead, written as its address", () => {
    assert.deepEqual(rowsOf([create(9), update(10, 'parent/lead', { week: '2030-01-14' })]).map((row) => [row.by, row.category]), [['parent/lead', 'dates']]);
  });

  it('lists a drop of a task the leader does not own as scope, from its status before', () => {
    const rows = rowsOf([create(9), status(10, 'alpha', 'in-progress'), status(11, 'lead', 'dropped', 'covered by T9')]);
    assert.deepEqual(rows, [{ task: 'T1', at: at(11), by: 'lead', kind: 'lead', category: 'scope', changes: [{ field: 'status', from: 'in-progress', to: 'dropped' }], why: 'covered by T9', ownerSet: false }]);
  });

  it("lists a leader's verdict as an approval, even on a wait it was asked", () => {
    const rows = rowsOf([create(9), status(10, 'alpha', 'waiting', 'merge?', [{ kind: 'approval', who: 'lead' }]), update(11, 'lead', {}, { verdict: 'approved', note: 'head checked' })]);
    assert.deepEqual(
      rows.map((row) => [row.kind, row.category, row.changes, row.why]),
      [['lead', 'approval', [{ field: 'verdict', from: null, to: 'approved' }], 'head checked']],
    );
  });

  it("lists a leader's answer to its own decision wait as scope", () => {
    const rows = rowsOf([create(9), status(10, 'alpha', 'waiting', 'which?', [{ kind: 'decision', who: 'lead' }]), update(11, 'lead', {}, { decided: true, decidedOf: 'lead', note: 'take B' })]);
    assert.deepEqual(rows.map((row) => [row.kind, row.category, row.why]), [['lead', 'scope', 'take B']]);
  });
});

describe('callRows: on what the owner set', () => {
  it('flags any call on a task the owner asked for', () => {
    const rows = rowsOf([create(9, { source: 'owner' }), update(10, 'lead', { due: '2030-01-10' }), status(11, 'lead', 'dropped')]);
    assert.deepEqual(rows.map((row) => [row.kind, row.category, row.ownerSet]), [['owner', 'order', false], ['lead', 'dates', true], ['lead', 'scope', true]]);
  });

  it('flags a call on a field the owner set last, and no other field', () => {
    const rows = rowsOf([create(9), update(10, 'owner', { due: '2030-01-09' }), update(11, 'lead', { due: '2030-01-12', priority: 1 })]);
    assert.deepEqual(rows.map((row) => [row.kind, row.category, row.ownerSet]), [['owner', 'dates', false], ['lead', 'priority', false], ['lead', 'dates', true]]);
  });

  it('no longer flags a field a leader set after the owner', () => {
    const rows = rowsOf([create(9), update(10, 'owner', { due: '2030-01-09' }), update(11, 'sub', { due: '2030-01-10' }), update(12, 'lead', { due: '2030-01-12' })]);
    assert.deepEqual(rows.map((row) => row.ownerSet), [false, true, false]);
  });

  it('remembers who set a field before the window', () => {
    const rows = rowsOf([create(9), update(10, 'owner', { due: '2030-01-09' }), update(12, 'lead', { due: '2030-01-12' })], { since: Date.parse(at(11)) });
    assert.deepEqual(rows.map((row) => [row.at, row.ownerSet]), [[at(12), true]]);
  });
});

describe("callRows: the owner's decisions", () => {
  it('lists a Decided that answers the owner, whoever recorded it', () => {
    const asked = [create(9), status(10, 'alpha', 'waiting', 'which?', OWNER_WAIT)];
    const byLead = rowsOf([...asked, update(11, 'lead', {}, { decided: true, note: 'owner decided: B' })]);
    const byOwner = rowsOf([...asked, update(11, 'owner', {}, { decided: true, note: 'B' })]);
    assert.deepEqual(byLead.map((row) => [row.by, row.kind, row.category, row.why]), [['lead', 'owner', 'decision', 'owner decided: B']]);
    assert.deepEqual(byOwner.map((row) => [row.by, row.kind, row.category, row.why]), [['owner', 'owner', 'decision', 'B']]);
  });

  it("lists a status whose note records the owner's decision on a task that waited on the owner", () => {
    const rows = rowsOf([create(9), status(10, 'alpha', 'waiting', 'which?', OWNER_WAIT), status(11, 'alpha', 'in-progress', 'owner decided: take A')]);
    assert.deepEqual(rows.map((row) => [row.by, row.kind, row.category, row.why]), [['alpha', 'owner', 'decision', 'owner decided: take A']]);
  });

  it('does not count that note on a task that never waited on the owner', () => {
    assert.deepEqual(rowsOf([create(9), status(10, 'alpha', 'in-progress', 'owner decided: take A')]), []);
  });

  it('lists an order the owner gave, and an edit the owner made', () => {
    const rows = rowsOf([create(9, { source: 'owner' }), update(10, 'owner', { priority: 1 })]);
    assert.deepEqual(rows.map((row) => [row.kind, row.category]), [['owner', 'order'], ['owner', 'priority']]);
  });
});

describe('callRows: the window', () => {
  it('keeps only rows in the window, both ends included', () => {
    const events = [create(9), update(10, 'lead', { priority: 1 }), update(11, 'lead', { priority: 3 }), update(12, 'lead', { priority: 2 })];
    const rows = rowsOf(events, { since: Date.parse(at(10)), until: Date.parse(at(11)) });
    assert.deepEqual(rows.map((row) => row.at), [at(10), at(11)]);
  });

  it('reads the before-state from a snapshot when the events start after the create', () => {
    const atStart: ReadonlyMap<string, Task> = foldEvents([create(9), update(10, 'lead', { priority: 3 })]).tasks;
    const rows = rowsOf([update(11, 'lead', { priority: 1 })], { atStart });
    assert.deepEqual(rows.map((row) => row.changes), [[{ field: 'priority', from: 'p3', to: 'p1' }]]);
  });

  it('skips an event on a task it does not know', () => {
    assert.deepEqual(rowsOf([update(10, 'lead', { priority: 1 })]), []);
  });
});

describe('notelessOwnerCalls (T5682)', () => {
  const before = (fields: Partial<TaskFields> = {}): Task => {
    const task = foldEvents([create(9, fields)]).tasks.get('T1');
    assert.ok(task !== undefined);
    return task;
  };
  const noteless = (task: Task, events: readonly RegisterEvent[]): CallRow[] => notelessOwnerCalls({ before: task, events }, 'owner', (by) => LEADERS.has(by));

  it("finds a leader's noteless change to a task the owner asked for, and its drop", () => {
    const owners = before({ source: 'owner' });
    assert.deepEqual(noteless(owners, [update(10, 'lead', { due: '2030-01-20' })]).map((row) => row.category), ['dates']);
    assert.deepEqual(noteless(owners, [status(10, 'lead', 'dropped')]).map((row) => row.category), ['scope']);
  });

  it('finds none with a note, on a task someone else asked for, on the leader own task, or from a session that leads none', () => {
    assert.deepEqual(noteless(before({ source: 'owner' }), [update(10, 'lead', { priority: 1 }, { note: 'the release needs it' })]), []);
    assert.deepEqual(noteless(before(), [update(10, 'lead', { priority: 1 })]), []);
    assert.deepEqual(noteless(before({ source: 'owner', owner: 'lead' }), [update(10, 'lead', { priority: 1 })]), []);
    assert.deepEqual(noteless(before({ source: 'owner' }), [update(10, 'alpha', { priority: 1 })]), []);
  });
});
