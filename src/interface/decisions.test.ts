import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Cut as BudgetCut } from '../budget/cut.ts';
import type { Lift } from '../budget/lift.ts';
import { printable } from '../core/printable.ts';
import { SecretScanner } from '../core/secrets.ts';
import type { CallRow } from '../register/calls.ts';
import { EVENT_VERSION, type TaskFields } from '../register/events.ts';
import { foldEvents, type Task } from '../register/fold.ts';
import { cutText, decisionsBody, type DecisionsBody } from './index.ts';

/** A text the shipped shapes take for a secret, built here so no secret-shaped line sits in the repository. */
const SECRET = ['pass', 'word', '=', 'hunter2'].join('');
/** A tracker author's title holding an escape sequence, which outside text serves escaped. */
const OUTSIDE = 'From \u001b[31mabroad';
const SINCE = Date.parse('2030-01-01T10:00:00.000Z');
const UNTIL = Date.parse('2030-01-08T10:00:00.000Z');
const FIELDS: TaskFields = { title: 'Ship it', description: null, owner: 'alpha', source: 'owner', ref: null, priority: 2, due: null, goals: [], noGoal: false, week: null, after: [], size: null, type: null, critical: false, pin: null, exempt: null, workClass: null, prepares: null, level: null, designFile: null };

function tasksOf(...made: readonly [string, Partial<TaskFields>][]): ReadonlyMap<string, Task> {
  const events = made.map(([id, fields]) => ({ v: EVENT_VERSION, type: 'create' as const, id, at: '2030-01-02T09:00:00.000Z', by: 'lead', task: { ...FIELDS, ...fields } }));
  return foldEvents(events).tasks;
}

function call(task: string, changes: Partial<CallRow> = {}): CallRow {
  return { task, at: '2030-01-07T10:00:00.000Z', by: 'lead', kind: 'lead', category: 'priority', changes: [{ field: 'priority', from: 'p2', to: 'p1' }], why: 'the contributor waits', ownerSet: true, ...changes };
}

function body(rows: readonly CallRow[], tasks: ReadonlyMap<string, Task>, meetingEnded: number | null = null): DecisionsBody {
  return decisionsBody({ since: SINCE, until: UNTIL, meetingEnded, rows, tasks, budgetCuts: [], lifts: [], connectors: [{ id: 'github', name: 'GitHub' }], shapes: new SecretScanner() });
}

describe('decisionsBody (T5682)', () => {
  it('serves each call with its task title, what it changed, why, and the task status now, in ISO times', () => {
    const answer = body([call('T1')], tasksOf(['T1', {}]), Date.parse('2030-01-07T08:00:00.000Z'));
    assert.deepEqual(answer, {
      since: '2030-01-01T10:00:00.000Z',
      until: '2030-01-08T10:00:00.000Z',
      meetingEnded: '2030-01-07T08:00:00.000Z',
      calls: [
        {
          task: 'T1',
          title: { text: 'Ship it', source: 'team' },
          at: '2030-01-07T10:00:00.000Z',
          by: 'lead',
          kind: 'lead',
          category: 'priority',
          changes: [{ field: 'priority', from: 'p2', to: 'p1' }],
          why: 'the contributor waits',
          ownerSet: true,
          outcome: 'open',
        },
      ],
      holds: [],
      cuts: [],
    });
  });

  it('serves a tracker import title as outside text, and no title or outcome for a task the register no longer holds', () => {
    const answer = body([call('T1'), call('T9', { why: null })], tasksOf(['T1', { source: 'github', title: OUTSIDE }]));
    assert.deepEqual(
      answer.calls.map((served) => [served.task, served.title, served.outcome, served.why]),
      [
        ['T1', { text: printable(OUTSIDE), source: 'outside' }, 'open', 'the contributor waits'],
        ['T9', null, null, null],
      ],
    );
  });

  it('cuts a secret-shaped why, title or changed value, naming the call by its task', () => {
    const answer = body([call('T1', { why: SECRET, changes: [{ field: 'owner', from: 'alpha', to: SECRET }] })], tasksOf(['T1', { title: SECRET }]));
    const [served] = answer.calls;
    const shape = answer.cuts[0]?.shape ?? '';
    assert.deepEqual([served?.title?.text, served?.why, served?.changes], [cutText(shape), cutText(shape), [{ field: 'owner', from: 'alpha', to: cutText(shape) }]]);
    assert.deepEqual(
      answer.cuts.map((cut) => [cut.id, cut.field]),
      [
        ['T1', 'title'],
        ['T1', 'changes.owner.to'],
        ['T1', 'why'],
      ],
    );
  });

  it('serves no meeting time when no meeting has ended', () => {
    assert.equal(body([], new Map()).meetingEnded, null);
  });
});

describe('decisionsBody holds (T5682)', () => {
  const at = (iso: string): number => Date.parse(iso);
  const cut = (fields: Partial<BudgetCut>): BudgetCut => ({ session: 'alpha', endsAt: at('2030-01-08T00:00:00.000Z'), stop: false, reason: 'over its part', by: 'lead', at: at('2030-01-07T10:00:00.000Z'), ...fields });
  const lift = (fields: Partial<Lift>): Lift => ({ session: 'bravo', group: false, partPct: 30, stopPct: 99.3, endsAt: at('2030-01-08T00:00:00.000Z'), reserve: false, quietHoursExempt: true, reason: 'the release', by: 'lead', at: at('2030-01-06T10:00:00.000Z'), ...fields });
  const held = (budgetCuts: readonly BudgetCut[], lifts: readonly Lift[]): DecisionsBody =>
    decisionsBody({ since: SINCE, until: UNTIL, meetingEnded: null, rows: [], tasks: new Map(), budgetCuts, lifts, connectors: [], shapes: new SecretScanner() });

  it('serves each cut, stop and lift given in the window, oldest first, and none given before or after it', () => {
    const answer = held(
      [cut({}), cut({ session: 'charlie', stop: true, at: at('2030-01-05T10:00:00.000Z') }), cut({ at: SINCE - 1 }), cut({ at: UNTIL + 1 })],
      [lift({}), lift({ session: 'root/delta', group: true, reason: '', at: UNTIL + 1 })],
    );
    assert.deepEqual(answer.holds, [
      { session: 'charlie', group: false, kind: 'stop', at: '2030-01-05T10:00:00.000Z', by: 'lead', endsAt: '2030-01-08T00:00:00.000Z', partPct: null, stopPct: null, why: 'over its part' },
      { session: 'bravo', group: false, kind: 'lift', at: '2030-01-06T10:00:00.000Z', by: 'lead', endsAt: '2030-01-08T00:00:00.000Z', partPct: 30, stopPct: 99.3, why: 'the release' },
      { session: 'alpha', group: false, kind: 'cut', at: '2030-01-07T10:00:00.000Z', by: 'lead', endsAt: '2030-01-08T00:00:00.000Z', partPct: null, stopPct: null, why: 'over its part' },
    ]);
  });

  it("serves a group lift as the sub-lead's, and an empty reason as none given", () => {
    const [hold] = held([], [lift({ session: 'echo', group: true, reason: '' })]).holds;
    assert.deepEqual([hold?.session, hold?.group, hold?.why], ['echo', true, null]);
  });

  it('cuts a secret-shaped reason, naming the hold by its kind, session and time', () => {
    const answer = held([cut({ stop: true, reason: SECRET })], []);
    const shape = answer.cuts[0]?.shape ?? '';
    assert.deepEqual(
      [answer.holds[0]?.why, answer.cuts.map((made) => [made.id, made.field])],
      [cutText(shape), [['stop:alpha:2030-01-07T10:00:00.000Z', 'why']]],
    );
  });
});
