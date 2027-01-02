import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_HOUR } from '../core/time.ts';
import type { OwnerProofRecord } from '../owner-proof/record.ts';
import { TEST_CARD } from '../testing/card.ts';
import { OWNER_PROOF_RECORD } from '../testing/owner-proof-record.ts';
import type { DecisionCard } from './card.ts';
import { cutOf, cutTask } from './description-cut.ts';
import { EVENT_VERSION, type ApprovalVerdict, type RegisterEvent, type TaskFields, type UpdateEvent } from './events.ts';
import { droppedApproval, foldEvents, RegisterFold, timeInProgress, type Task } from './fold.ts';
import type { TaskStatus } from './model.ts';
import type { ProblemReview } from './review.ts';
import type { SubtaskChange } from './subtasks.ts';
import type { WaitReason } from './waits.ts';

const FIELDS: TaskFields = { title: 'Ship it', description: null, owner: 'alpha', source: 'lead', ref: null, priority: 2, due: null, goals: [], noGoal: false, week: null, after: [], size: null, type: null, critical: false, pin: null, exempt: null, workClass: null, prepares: null, level: null, designFile: null };

const at = (hour: number): string => `2030-01-07T${String(hour).padStart(2, '0')}:00:00.000Z`;

function create(hour: number): RegisterEvent {
  return { v: EVENT_VERSION, type: 'create', id: 'T1', at: at(hour), by: 'lead', task: FIELDS };
}

function status(hour: number, value: TaskStatus, waits?: readonly WaitReason[], note = 'n'): RegisterEvent {
  const event: RegisterEvent = { v: EVENT_VERSION, type: 'status', id: 'T1', at: at(hour), by: 'alpha', status: value, note, evidence: null, skill: null };
  return waits === undefined ? event : { ...event, waits };
}

function update(hour: number, changes: Partial<TaskFields>): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by: 'lead', changes, note: null };
}

function noted(hour: number, by: string, note: string, changes: Partial<TaskFields> = {}): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by, changes, note };
}

function taskAfter(events: readonly RegisterEvent[]): Task {
  const task = foldEvents(events).tasks.get('T1');
  assert.ok(task !== undefined);
  return task;
}

describe('RegisterFold.task', () => {
  it('gives a task as the events so far left it, and none before its create or after it moved', () => {
    const fold = new RegisterFold();
    assert.equal(fold.task('T1'), undefined);
    fold.apply(create(9));
    fold.apply(update(10, { priority: 1 }));
    assert.equal(fold.task('T1')?.priority, 1);
    fold.apply({ v: EVENT_VERSION, type: 'moved', id: 'T1', at: at(11), by: 'lead', to: 'other' });
    assert.equal(fold.task('T1'), undefined);
  });
});

describe('foldEvents: the note a task shows', () => {
  it("takes an update's note from the task's owner, as a restated set note", () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting'), noted(11, 'alpha', 'restated')]).note, 'restated');
  });

  it('keeps it on a note from another session, and on an update with no note', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting'), noted(11, 'lead', 'owner decided: yes')]).note, 'n');
    assert.equal(taskAfter([create(9), status(10, 'waiting'), noted(11, 'bravo', 'context')]).note, 'n');
    assert.equal(taskAfter([create(9), status(10, 'waiting'), update(11, { priority: 1 })]).note, 'n');
  });

  it('takes the note of an owner who hands the task over in the same update', () => {
    const task = taskAfter([create(9), status(10, 'in-progress'), noted(11, 'alpha', 'bravo takes the docs', { owner: 'bravo' })]);
    assert.deepEqual([task.owner, task.note], ['bravo', 'bravo takes the docs']);
  });
});

describe('foldEvents: the size base OVER-SIZE counts from (T649)', () => {
  const base = { day: '2030-01-07', w: 12_000_000 };
  const resized = (hour: number, size: number | null): RegisterEvent => ({ ...update(hour, { size }), ...(size === null ? {} : { sizeBase: base }) });

  it('starts with none, even on a task created with a size', () => {
    assert.equal(taskAfter([{ v: EVENT_VERSION, type: 'create', id: 'T1', at: at(9), by: 'lead', task: { ...FIELDS, size: 1 } }]).sizeBase, null);
  });

  it('takes the base of an update that gives a size, and keeps it through other updates', () => {
    assert.deepEqual(taskAfter([create(9), resized(10, 0.5)]).sizeBase, base);
    assert.deepEqual(taskAfter([create(9), resized(10, 0.5), update(11, { priority: 1 }), status(12, 'in-progress')]).sizeBase, base);
  });

  it('drops it when the size is cleared, or given by a line with no base', () => {
    assert.equal(taskAfter([create(9), resized(10, 0.5), resized(11, null)]).sizeBase, null);
    assert.equal(taskAfter([create(9), resized(10, 0.5), update(11, { size: 2 })]).sizeBase, null, 'a teamrig before T649 sized it: all spend counts');
  });
});

describe("foldEvents: the security verdict on a task's card (T2761)", () => {
  const read = { question: TEST_CARD.question, options: TEST_CARD.options, recommend: TEST_CARD.recommend };
  const judged = (hour: number, by: string, text: string): RegisterEvent => ({ v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by, changes: {}, note: null, securityVerdict: { text, read } });

  it('starts with none, keeps the latest with who gave it and when, and keeps it through a status change', () => {
    assert.equal(taskAfter([create(9)]).securityVerdict, null);
    const task = taskAfter([create(9), judged(10, 'gamma', 'Fail: grants write'), judged(11, 'gamma', 'Pass: read only'), status(12, 'waiting')]);
    assert.deepEqual(task.securityVerdict, { text: 'Pass: read only', read, by: 'gamma', at: at(11) });
  });
});

describe('foldEvents: the hand step files audited for a task (T2312)', () => {
  const first = 'a'.repeat(64);
  const second = 'b'.repeat(64);
  const audited = (hour: number, by: string, path: string, sha256: string): RegisterEvent => ({ v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by, changes: {}, note: 'read it', audit: { path, sha256 } });

  it('starts with none', () => {
    assert.deepEqual(taskAfter([create(9)]).audits, []);
  });

  it('pins each audited file with who audited it and when, and keeps the pins through a status change', () => {
    const task = taskAfter([create(9), audited(10, 'gamma', '/w/a.ps1', first), audited(11, 'gamma', '/w/b.md', second), status(12, 'waiting')]);
    assert.deepEqual(task.audits, [
      { path: '/w/a.ps1', sha256: first, by: 'gamma', at: at(10) },
      { path: '/w/b.md', sha256: second, by: 'gamma', at: at(11) },
    ]);
  });

  it('replaces the pin of a path audited again, in its place', () => {
    const task = taskAfter([create(9), audited(10, 'gamma', '/w/a.ps1', first), audited(11, 'gamma', '/w/b.md', first), audited(12, 'lead', '/w/a.ps1', second)]);
    assert.deepEqual(task.audits, [
      { path: '/w/a.ps1', sha256: second, by: 'lead', at: at(12) },
      { path: '/w/b.md', sha256: first, by: 'gamma', at: at(11) },
    ]);
  });

  it('keeps them through an update with no audit', () => {
    assert.equal(taskAfter([create(9), audited(10, 'gamma', '/w/a.ps1', first), update(11, { priority: 1 })]).audits.length, 1);
  });
});

describe('foldEvents: when a task took its status and priority', () => {
  it('starts both at the creation', () => {
    const task = taskAfter([create(9)]);
    assert.deepEqual([task.statusAt, task.priorityAt], [at(9), at(9)]);
  });

  it('moves statusAt on a new status only, never on a repeat of the same one', () => {
    assert.equal(taskAfter([create(9), status(10, 'in-progress')]).statusAt, at(10));
    assert.equal(taskAfter([create(9), status(10, 'in-progress'), status(11, 'in-progress')]).statusAt, at(10));
    assert.equal(taskAfter([create(9), status(10, 'waiting'), status(12, 'open')]).statusAt, at(12));
  });

  it('sums the in-progress stretches a status change ends, and keeps the sum on a repeat of the same status (T5043)', () => {
    const hours = (task: Task) => task.inProgressMs / MS_PER_HOUR;
    assert.equal(hours(taskAfter([create(9)])), 0);
    assert.equal(hours(taskAfter([create(9), status(10, 'in-progress'), status(11, 'in-progress')])), 0, 'the stretch still runs');
    assert.equal(hours(taskAfter([create(9), status(10, 'in-progress'), status(12, 'waiting')])), 2);
    assert.equal(hours(taskAfter([create(9), status(10, 'in-progress'), status(12, 'waiting'), status(20, 'in-progress'), status(21, 'verifying')])), 3, 'the wait never counts');
    assert.equal(hours(taskAfter([create(9), status(10, 'waiting'), status(15, 'open')])), 0);
  });

  it('counts a task in progress now with its current stretch, and one in another status with its sum alone (T5043)', () => {
    const running = taskAfter([create(9), status(10, 'in-progress'), status(12, 'waiting'), status(14, 'in-progress')]);
    assert.equal(timeInProgress(running, Date.parse(at(17))), 5 * MS_PER_HOUR);
    assert.equal(timeInProgress(running, Date.parse(at(13))), 2 * MS_PER_HOUR, 'a clock before the stretch adds nothing');
    const parked = taskAfter([create(9), status(10, 'in-progress'), status(12, 'waiting')]);
    assert.equal(timeInProgress(parked, Date.parse(at(23))), 2 * MS_PER_HOUR);
  });

  it('moves priorityAt on a changed priority only, never on other changes or the same priority', () => {
    assert.equal(taskAfter([create(9), update(10, { priority: 1 })]).priorityAt, at(10));
    assert.equal(taskAfter([create(9), update(10, { priority: 2 })]).priorityAt, at(9));
    assert.equal(taskAfter([create(9), update(10, { due: '2030-01-09' }), status(11, 'in-progress')]).priorityAt, at(9));
  });
});

describe('foldEvents: when a task last asked for something new (T2089)', () => {
  const lead: WaitReason = { kind: 'approval', who: 'lead' };
  const other: WaitReason = { kind: 'task', id: 'T5' };
  const verdict = (hour: number): RegisterEvent => ({ v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by: 'lead', changes: {}, note: null, verdict: 'approved' });
  const waitsNow = (hour: number, waits: readonly WaitReason[]): RegisterEvent => ({ v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by: 'lead', changes: {}, note: null, waits });

  it('starts at the creation', () => {
    assert.equal(taskAfter([create(9)]).waitsAt, at(9));
  });

  it('moves on a status naming its first wait', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead])]).waitsAt, at(10));
  });

  it('moves on a wait added under the same status, which statusAt cannot see', () => {
    const task = taskAfter([create(9), status(10, 'waiting', [other]), status(12, 'waiting', [other, lead])]);
    assert.deepEqual([task.statusAt, task.waitsAt], [at(10), at(12)]);
  });

  it('moves on an update that adds a wait, as a Later does', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', [other]), waitsNow(12, [other, lead])]).waitsAt, at(12));
  });

  it('holds through the same waits restated, a wait dropped, and an update that names none', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead]), status(12, 'waiting', [lead])]).waitsAt, at(10));
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead, other]), status(12, 'waiting', [lead])]).waitsAt, at(10));
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead, other]), waitsNow(12, [lead])]).waitsAt, at(10));
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead]), update(12, { priority: 1 })]).waitsAt, at(10));
  });

  it('moves when a status names the waits again after an answer and a new head: the answer is gone, so it asks anew', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead]), verdict(11), status(14, 'waiting', [lead], 'approve 301c2359d?')]).waitsAt, at(14));
  });

  it('moves when the waits are named again with no head in the note, which asks anew (T3094)', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead]), verdict(11), status(14, 'waiting', [lead])]).waitsAt, at(14));
  });

  it('holds through an update after an answer, which clears no answer', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead]), verdict(11), update(14, { priority: 1 })]).waitsAt, at(10));
  });

  it('moves again on a wait named after the task left waiting', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', [lead]), status(11, 'in-progress'), status(14, 'waiting', [lead])]).waitsAt, at(14));
  });
});

describe('foldEvents: the sighting a done task is watched for (T1306)', () => {
  const watched: RegisterEvent = { v: EVENT_VERSION, type: 'status', id: 'T1', at: at(10), by: 'alpha', status: 'done', note: 'n', evidence: 'abc1234', skill: 'none', watch: 'the row shows' };

  it('keeps the watch of the done line that closed it, and none for a task never watched', () => {
    assert.equal(taskAfter([create(9), watched]).watch, 'the row shows');
    assert.equal(taskAfter([create(9), status(10, 'done')]).watch, null);
  });

  it('clears it when set done again without one, or reopened', () => {
    assert.equal(taskAfter([create(9), watched, status(11, 'done')]).watch, null);
    assert.equal(taskAfter([create(9), watched, status(11, 'in-progress')]).watch, null);
  });
});

describe('foldEvents: what a waiting task waits for, and when it started', () => {
  const OWNER: readonly WaitReason[] = [{ kind: 'decision', who: 'owner' }];

  it('keeps the reasons of the latest waiting or verifying status, and clears them on any other', () => {
    const later: readonly WaitReason[] = [{ kind: 'task', id: 'T2' }];
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', OWNER)]).waits, OWNER);
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', OWNER), status(11, 'waiting', later)]).waits, later);
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', OWNER), status(11, 'in-progress')]).waits, []);
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting')]).waits, [], 'a line from before reasons has none');
    assert.deepEqual(taskAfter([create(9), status(10, 'verifying', later)]).waits, later, 'a verifying task keeps what its proof waits for');
    assert.deepEqual(taskAfter([create(9), status(10, 'verifying', later), status(11, 'done')]).waits, []);
  });

  it('starts a task at its first in-progress or verifying status, and keeps that time', () => {
    assert.equal(taskAfter([create(9), status(10, 'waiting', OWNER)]).startedAt, null);
    assert.equal(taskAfter([create(9), status(10, 'verifying')]).startedAt, at(10));
    assert.equal(taskAfter([create(9), status(10, 'in-progress'), status(11, 'open'), status(12, 'in-progress')]).startedAt, at(10));
  });

  it('keeps the proof of the latest verifying status, and clears it when the task leaves verifying', () => {
    const verifying = (hour: number, proof?: string): RegisterEvent => ({ ...status(hour, 'verifying'), ...(proof === undefined ? {} : { proof }) });
    assert.equal(taskAfter([create(9), verifying(10, 'the nightly run')]).proof, 'the nightly run');
    assert.equal(taskAfter([create(9), verifying(10, 'the nightly run'), status(11, 'in-progress')]).proof, null);
    assert.equal(taskAfter([create(9), verifying(10)]).proof, null, 'a line from before --proof has none');
  });

  it('counts a re-park only when a verifying task with waits names other waits, and starts again on any other status', () => {
    const night: readonly WaitReason[] = [{ kind: 'time', at: '2030-01-08 02:00' }];
    const nextNight: readonly WaitReason[] = [{ kind: 'time', at: '2030-01-09 02:00' }];
    const run: readonly WaitReason[] = [{ kind: 'task', id: 'T2' }];
    assert.equal(taskAfter([create(9), status(10, 'verifying', night)]).reparks, 0, 'a first park is not a re-park');
    assert.equal(taskAfter([create(9), status(10, 'verifying'), status(11, 'verifying', night)]).reparks, 0, 'naming its first waits is not a re-park');
    assert.equal(taskAfter([create(9), status(10, 'verifying', night), status(11, 'verifying', night)]).reparks, 0, 'the same waits again');
    assert.equal(taskAfter([create(9), status(10, 'verifying', [...night, ...run]), status(11, 'verifying', run)]).reparks, 0, 'a cleared wait dropped');
    const twice = [create(9), status(10, 'verifying', night), status(11, 'verifying', nextNight), status(12, 'verifying', run)];
    assert.equal(taskAfter(twice).reparks, 2);
    assert.equal(taskAfter([...twice, status(13, 'in-progress')]).reparks, 0);
    assert.equal(taskAfter([...twice, status(13, 'in-progress'), status(14, 'verifying', night)]).reparks, 0);
  });

  it('gathers the follow-ups every status change named, each once, in the order first named', () => {
    const closing = (hour: number, value: TaskStatus, followups: readonly string[]): RegisterEvent => ({
      v: EVENT_VERSION,
      type: 'status',
      id: 'T1',
      at: at(hour),
      by: 'alpha',
      status: value,
      note: 'n',
      evidence: null,
      skill: null,
      followups,
    });
    const reopened = [create(9), closing(10, 'verifying', ['T4']), status(11, 'in-progress'), closing(12, 'done', ['T5', 'T4'])];
    assert.deepEqual(taskAfter(reopened).followups, ['T4', 'T5']);
    assert.deepEqual(taskAfter([create(9), closing(10, 'done', [])]).followups, []);
    assert.deepEqual(taskAfter([create(9), status(10, 'done')]).followups, [], 'a line from before --followups names none');
  });

  it("keeps every review part a bug's status changes gave, a later one replacing it", () => {
    const reviewing = (hour: number, value: TaskStatus, review: ProblemReview): RegisterEvent => ({
      v: EVENT_VERSION,
      type: 'status',
      id: 'T1',
      at: at(hour),
      by: 'alpha',
      status: value,
      note: 'n',
      evidence: null,
      skill: null,
      review,
    });
    const events = [
      create(9),
      reviewing(10, 'in-progress', { cause: 'the parser skipped blank rows', how: 'a refactor dropped the guard' }),
      status(11, 'waiting'),
      reviewing(12, 'verifying', { cause: 'the reader skipped blank rows', prevent: 'a spec feeds a blank row' }),
    ];
    assert.deepEqual(taskAfter(events).review, {
      cause: 'the reader skipped blank rows',
      how: 'a refactor dropped the guard',
      prevent: 'a spec feeds a blank row',
    });
    assert.deepEqual(taskAfter([create(9), status(10, 'done')]).review, {}, 'a line from before reviews gives none');
  });

  it('keeps the tasks a task is planned after', () => {
    assert.deepEqual(taskAfter([create(9), update(10, { after: ['T5', 'T6'] })]).after, ['T5', 'T6']);
    assert.deepEqual(taskAfter([create(9), update(10, { after: ['T5'] }), update(11, { after: [] })]).after, []);
  });
});

describe('foldEvents: a pin holds for the owner it was set for (T637)', () => {
  it('clears the pin when the task is handed on, unless the same update pins it', () => {
    assert.equal(taskAfter([create(9), update(10, { pin: 'lead' })]).pin, 'lead');
    assert.equal(taskAfter([create(9), update(10, { pin: 'lead' }), update(11, { owner: 'bravo' })]).pin, null);
    assert.equal(taskAfter([create(9), update(10, { pin: 'lead' }), update(11, { owner: 'bravo', pin: 'lead' })]).pin, 'lead');
    assert.equal(taskAfter([create(9), update(10, { pin: 'lead' }), update(11, { priority: 1 })]).pin, 'lead', 'another change keeps it');
  });
});

describe('RegisterFold: going on from a folded state', () => {
  const T2: TaskFields = { ...FIELDS, title: 'Second', owner: 'bravo' };
  const events: RegisterEvent[] = [
    create(9),
    { v: EVENT_VERSION, type: 'create', id: 'T2', at: at(10), by: 'bravo', task: T2 },
    status(11, 'in-progress'),
    { v: EVENT_VERSION, type: 'status', id: 'T7', at: at(12), by: 'alpha', status: 'open', note: null, evidence: null, skill: null },
    update(13, { priority: 1, owner: 'bravo' }),
    { v: EVENT_VERSION, type: 'create', id: 'T2', at: at(14), by: 'lead', task: FIELDS },
    status(15, 'done'),
  ];

  it('gives the full replay whatever event it resumes after', () => {
    const full = foldEvents(events, ['T4']);
    for (let split = 0; split <= events.length; split += 1) {
      const head = foldEvents(events.slice(0, split), ['T4']);
      assert.deepEqual(foldEvents(events.slice(split), [], head), full, `resumed after ${split} event(s)`);
    }
  });

  it('says which events applied and counts the rest as orphans', () => {
    const fold = new RegisterFold();
    assert.deepEqual(
      events.map((event) => fold.apply(event)),
      [true, true, true, false, true, false, true],
    );
    assert.equal(fold.state().orphans, 2);
    assert.equal(fold.state().nextId, 'T8', 'the orphan id stays reserved');
  });

  it('never changes the state it went on from, nor a state it already handed out', () => {
    const head = foldEvents(events.slice(0, 2));
    const fold = new RegisterFold(head);
    const before = fold.state();
    fold.apply(status(11, 'waiting'));
    assert.equal(head.tasks.get('T1')?.status, 'open');
    assert.equal(before.tasks.get('T1')?.status, 'open');
    assert.equal(fold.state().tasks.get('T1')?.status, 'waiting');
  });

  it('keeps the next id of the state it went on from, even with no tasks in it', () => {
    const state = foldEvents([], [], { tasks: new Map(), orphans: 3, nextId: 'T40', moved: new Map() });
    assert.deepEqual([state.nextId, state.orphans, state.tasks.size], ['T40', 3, 0]);
  });
});

describe('foldEvents: a task a team import carried here (T5950)', () => {
  const imported = (hour: number, id = 'T1'): RegisterEvent => ({ v: EVENT_VERSION, type: 'imported', id, at: at(hour), by: 'owner', manifestSha256: 'c'.repeat(64) });
  const read = { question: TEST_CARD.question, options: TEST_CARD.options, recommend: TEST_CARD.recommend };
  const waits: readonly WaitReason[] = [{ kind: 'approval', who: 'lead' }];
  const given: readonly RegisterEvent[] = [
    create(9),
    { v: EVENT_VERSION, type: 'status', id: 'T1', at: at(10), by: 'alpha', status: 'waiting', note: 'merge it', evidence: null, skill: null, waits, card: TEST_CARD },
    { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(11), by: 'gamma', changes: {}, note: 'read it', audit: { path: '/w/a.ps1', sha256: 'a'.repeat(64) } },
    { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(12), by: 'gamma', changes: {}, note: null, securityVerdict: { text: 'Pass', read } },
    { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(13), by: 'lead', changes: {}, note: 'the owner picked A', decided: true },
    { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(14), by: 'lead', changes: {}, note: 'checked', verdict: 'approved' },
  ];

  it('clears the audits, card, decision, approval and security verdict given on the old machine', () => {
    const before = taskAfter(given);
    assert.deepEqual([before.audits.length, before.card !== null, before.decided !== null, before.answer !== null, before.securityVerdict !== null], [1, true, true, true, true]);
    const task = taskAfter([...given, imported(15)]);
    assert.deepEqual([task.audits, task.card, task.decided, task.answer, task.securityVerdict], [[], null, null, null, null]);
  });

  it('keeps the status, waits and note, so the task asks anew, and marks who wrote it and when', () => {
    const task = taskAfter([...given, imported(15)]);
    assert.deepEqual([task.status, task.waits, task.note, task.statusAt, task.updatedAt, task.updatedBy], ['waiting', waits, 'merge it', at(10), at(15), 'owner']);
  });

  it('counts an imported line naming no task as an orphan', () => {
    assert.equal(foldEvents([imported(9, 'T5')]).orphans, 1);
  });
});

describe('foldEvents: a task\'s subtasks (T5202)', () => {
  const subtask = (hour: number, change: SubtaskChange, by = 'alpha'): RegisterEvent => ({ v: EVENT_VERSION, type: 'subtask', id: 'T1', at: at(hour), by, ...change });
  const started = [create(9), status(10, 'in-progress')];

  it('starts a task with none', () => {
    assert.deepEqual(taskAfter([create(9)]).subtasks, []);
  });

  it('adds numbered steps, marks one done and opens it again, each stamped by its event', () => {
    const task = taskAfter([...started, subtask(11, { action: 'add', n: 1, title: 'One' }), subtask(12, { action: 'add', n: 2, title: 'Two' }), subtask(13, { action: 'done', n: 1 })]);
    assert.deepEqual(task.subtasks, [
      { n: 1, title: 'One', status: 'done', at: at(13), by: 'alpha' },
      { n: 2, title: 'Two', status: 'open', at: at(12), by: 'alpha' },
    ]);
    const reopened = taskAfter([...started, subtask(11, { action: 'add', n: 1, title: 'One' }), subtask(12, { action: 'done', n: 1 }), subtask(13, { action: 'reopen', n: 1 }, 'lead')]);
    assert.deepEqual(reopened.subtasks, [{ n: 1, title: 'One', status: 'open', at: at(13), by: 'lead' }]);
  });

  it('keeps the task\'s status and note, and marks the update and the owner\'s sighting', () => {
    const task = taskAfter([...started, subtask(11, { action: 'add', n: 1, title: 'One' })]);
    assert.deepEqual([task.status, task.statusAt, task.note, task.updatedAt, task.updatedBy, task.ownerSeenAt], ['in-progress', at(10), 'n', at(11), 'alpha', at(11)]);
    const byLead = taskAfter([...started, subtask(11, { action: 'add', n: 1, title: 'One' }, 'lead')]);
    assert.equal(byLead.ownerSeenAt, at(10), 'a leader\'s step is no sighting by the owner');
  });

  it('skips a change that does not apply, a gap in the numbers or a step moved from where it is not', () => {
    const given = [...started, subtask(11, { action: 'add', n: 1, title: 'One' })];
    const task = taskAfter([...given, subtask(12, { action: 'add', n: 3, title: 'Gap' }), subtask(13, { action: 'reopen', n: 1 }), subtask(14, { action: 'done', n: 7 })]);
    assert.deepEqual(task.subtasks, taskAfter(given).subtasks);
  });

  it('keeps the steps through a status change', () => {
    const task = taskAfter([...started, subtask(11, { action: 'add', n: 1, title: 'One' }), status(12, 'done')]);
    assert.equal(task.subtasks.length, 1);
  });
});

function moved(hour: number, to: string, id = 'T1'): RegisterEvent {
  return { v: EVENT_VERSION, type: 'moved', id, at: at(hour), by: 'lead', to };
}

describe('foldEvents: a task that moved to another team (T1144)', () => {
  it('takes the task out and records the team it went to', () => {
    const state = foldEvents([create(9), status(10, 'in-progress'), moved(11, 'web')]);
    assert.deepEqual([state.tasks.size, [...state.moved], state.orphans, state.nextId], [0, [['T1', 'web']], 0, 'T2']);
  });

  it('counts any later event on the id as an orphan, a create too', () => {
    const fold = new RegisterFold();
    assert.deepEqual(
      [create(9), moved(10, 'web'), status(11, 'done'), update(12, { priority: 1 }), create(13), moved(14, 'ops')].map((event) => fold.apply(event)),
      [true, true, false, false, false, false],
    );
    assert.deepEqual([fold.state().tasks.size, fold.state().orphans, fold.state().moved.get('T1')], [0, 4, 'web']);
  });

  it('counts a moved line naming no task as an orphan, and records no move', () => {
    const state = foldEvents([moved(9, 'web', 'T5')]);
    assert.deepEqual([state.orphans, state.moved.size, state.nextId], [1, 0, 'T6']);
  });

  it('gives the full replay whatever event it resumes after, and never changes a state it handed out', () => {
    const events = [create(9), { ...create(10), id: 'T2' }, moved(11, 'web'), status(12, 'done'), moved(13, 'ops', 'T2')];
    const full = foldEvents(events);
    for (let split = 0; split <= events.length; split += 1) {
      assert.deepEqual(foldEvents(events.slice(split), [], foldEvents(events.slice(0, split))), full, `resumed after ${split} event(s)`);
    }
    const head = foldEvents(events.slice(0, 3));
    const fold = new RegisterFold(head);
    fold.apply(moved(13, 'ops', 'T2'));
    assert.deepEqual([[...head.moved.keys()], [...fold.state().moved.keys()]], [['T1'], ['T1', 'T2']]);
  });
});

describe('foldEvents: the decision card', () => {
  const OWNER: readonly WaitReason[] = [{ kind: 'decision', who: 'owner' }];
  const carded = (hour: number, card: DecisionCard): RegisterEvent => ({
    v: EVENT_VERSION,
    type: 'status',
    id: 'T1',
    at: at(hour),
    by: 'alpha',
    status: 'waiting',
    note: 'n',
    evidence: null,
    skill: null,
    waits: OWNER,
    card,
  });

  it("keeps the latest waiting status's card, and drops it when the task leaves waiting", () => {
    const later: DecisionCard = { ...TEST_CARD, recommend: 'Pro, since the launch is late' };
    assert.deepEqual(taskAfter([create(9), carded(10, TEST_CARD)]).card, TEST_CARD);
    assert.deepEqual(taskAfter([create(9), carded(10, TEST_CARD), carded(11, later)]).card, later);
    assert.equal(taskAfter([create(9), carded(10, TEST_CARD), status(11, 'in-progress')]).card, null);
    assert.equal(taskAfter([create(9), status(10, 'waiting', OWNER)]).card, null, 'a line from before cards has none');
  });
});

function answered(hour: number, verdict: ApprovalVerdict, note = 'tests green'): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by: 'lead', changes: {}, note, verdict };
}

describe("foldEvents: the lead's answer to an approval (T684)", () => {
  const asked = [create(9), status(10, 'waiting', [{ kind: 'approval', who: 'lead' }])];

  it('holds the answer with who gave it, when and its note, and keeps the note the task shows', () => {
    const task = taskAfter([...asked, answered(11, 'approved')]);
    assert.deepEqual(task.answer, { verdict: 'approved', by: 'lead', at: at(11), note: 'tests green' });
    assert.equal(task.note, 'n');
  });

  it('takes the latest answer and keeps it through an update without one', () => {
    const task = taskAfter([...asked, answered(11, 'declined', 'no tests'), answered(12, 'approved'), update(13, { priority: 1 })]);
    assert.deepEqual([task.answer?.verdict, task.answer?.at], ['approved', at(12)]);
  });

  it('clears it on the next status change, so an approval covers only what was asked', () => {
    assert.equal(taskAfter([create(9)]).answer, null);
    assert.equal(taskAfter([...asked, answered(11, 'approved'), status(12, 'verifying')]).answer, null);
  });

  describe('the same approval wait set again (T3044)', () => {
    const lead: WaitReason = { kind: 'approval', who: 'lead' };
    const approved = [...asked, answered(11, 'approved', 'Approved 2bd9a4a70: PASS')];

    it('keeps the approval of an unchanged head when its note names that head, and asks the lead nothing new', () => {
      for (const note of ['merge denied by the classifier, head 2bd9a4a70, not retried', '2bd9a4a70 merges once allowed', 'head 2BD9A4A70E1F']) {
        const again = taskAfter([...approved, status(12, 'waiting', [lead], note)]);
        assert.deepEqual([again.answer?.verdict, again.answer?.at], ['approved', at(11)], note);
        assert.equal(again.waitsAt, at(10), 'no new wait on the lead');
      }
    });

    it('drops it unless the note names the approved head, and asks the lead anew (T3094)', () => {
      for (const note of ['new head ready, please re-approve', 'merge denied by the classifier, not retried', 'head 2bd9a4a', 'rebased: approve 301C2359D?']) {
        const again = taskAfter([...approved, status(12, 'waiting', [lead], note)]);
        assert.equal(again.answer, null, note);
        assert.equal(again.waitsAt, at(12), `the lead is asked anew: ${note}`);
      }
    });

    it('drops it when the note names another commit: a new head needs a new approval', () => {
      assert.equal(taskAfter([...approved, status(12, 'waiting', [lead], 'rebased: approve 301c2359d?')]).answer, null);
      assert.equal(taskAfter([...asked, answered(11, 'approved', 'looks good'), status(12, 'waiting', [lead], 'approve 301c2359d?')]).answer, null);
      const held = taskAfter([...approved, status(12, 'waiting', [lead, { kind: 'task', id: 'T7' }], 'behind T7, head 301c2359d')]);
      assert.equal(held.answer, null, 'a hold naming a new head asks anew too');
    });
  });

  describe('an approved task held behind another task or a time (T2117)', () => {
    const lead: WaitReason = { kind: 'approval', who: 'lead' };
    const blocker: WaitReason = { kind: 'task', id: 'T7' };
    const approved = [...asked, answered(11, 'approved')];

    it('keeps the approval when the set names it again beside a task or a time, and through a second hold', () => {
      const held = taskAfter([...approved, status(12, 'waiting', [lead, blocker])]);
      assert.deepEqual([held.answer?.verdict, held.answer?.at], ['approved', at(11)]);
      assert.equal(held.waitsAt, at(12), 'the hold is a new wait');
      const timed = taskAfter([...approved, status(12, 'waiting', [lead, { kind: 'time', at: at(20) }])]);
      assert.equal(timed.answer?.verdict, 'approved');
      const twice = taskAfter([...approved, status(12, 'waiting', [lead, blocker]), status(13, 'waiting', [lead, blocker, { kind: 'task', id: 'T8' }])]);
      assert.equal(twice.answer?.verdict, 'approved');
    });

    it("keeps it beside the owner's step, a decision or approval of someone other than the approver (T7126)", () => {
      for (const owner of [{ kind: 'decision', who: 'owner' }, { kind: 'approval', who: 'owner' }] as const) {
        const held = taskAfter([...approved, status(12, 'waiting', [lead, owner], 'the owner pushes the workflow first')]);
        assert.deepEqual([held.answer?.verdict, held.answer?.at], ['approved', at(11)], owner.kind);
        assert.deepEqual(held.waits, [lead, owner]);
      }
      const newHead = taskAfter([...asked, answered(11, 'approved', 'Approved 2bd9a4a70'), status(12, 'waiting', [lead, { kind: 'decision', who: 'owner' }], 'rebased to 301c2359d')]);
      assert.equal(newHead.answer, null, 'a note naming a new head still asks anew');
    });

    it('clears it on a set that drops the approval, or adds a decision or another approval of the approver', () => {
      const sets: readonly (readonly WaitReason[])[] = [
        [blocker],
        [lead, blocker, { kind: 'decision', who: 'lead' }],
        [{ kind: 'approval', who: 'owner' }],
      ];
      for (const waits of sets) {
        assert.equal(taskAfter([...approved, status(12, 'waiting', waits)]).answer, null, JSON.stringify(waits));
      }
      const restated = taskAfter([...approved, status(12, 'waiting', [lead, blocker]), status(13, 'waiting', [lead, blocker])]);
      assert.equal(restated.answer, null, 'a restated hold naming no head asks anew (T3094)');
      const withHead = taskAfter([...asked, answered(11, 'approved', 'Approved 2bd9a4a70: PASS'), status(12, 'waiting', [lead, blocker]), status(13, 'waiting', [lead, blocker], 'still behind T7, head 2bd9a4a70')]);
      assert.equal(withHead.answer?.verdict, 'approved', 'a restated hold naming the approved head keeps it');
    });

    it('clears a declined answer, and any answer on a status other than waiting', () => {
      assert.equal(taskAfter([...asked, answered(11, 'declined', 'no tests'), status(12, 'waiting', [lead, blocker])]).answer, null);
      assert.equal(taskAfter([...approved, status(12, 'in-progress'), status(13, 'waiting', [lead, blocker])]).answer, null);
      assert.equal(taskAfter([...approved, status(12, 'verifying', [lead, blocker])]).answer, null);
    });
  });

  describe('droppedApproval: the approval a status change clears before its step ends (T3207)', () => {
    const lead: WaitReason = { kind: 'approval', who: 'lead' };
    const task = taskAfter([...asked, answered(11, 'approved')]);

    it('names the approval a set clears that neither ends the step nor holds it', () => {
      for (const [next, waits] of [['in-progress', []], ['open', []], ['waiting', [{ kind: 'task', id: 'T7' }]]] as const) {
        assert.deepEqual(droppedApproval(task, next, waits, null), task.answer, `${next} ${JSON.stringify(waits)}`);
      }
    });

    it('names the approval a restated wait clears when its note names a head the approval does not', () => {
      const approvedHead = taskAfter([...asked, answered(11, 'approved', 'approved head 1a2b3c4d')]);
      assert.deepEqual(droppedApproval(approvedHead, 'waiting', [lead], 'new head 9f8e7d6c'), approvedHead.answer);
      assert.equal(droppedApproval(approvedHead, 'waiting', [lead], 'merge refused at 1a2b3c4d, queued again'), null);
    });

    it('names the approval the same wait set again clears when its note names no head (T3094)', () => {
      assert.deepEqual(droppedApproval(task, 'waiting', [lead], null), task.answer);
      assert.deepEqual(droppedApproval(task, 'waiting', [lead], 'merge queued again'), task.answer);
    });

    it('is null for a set that ends the step or keeps the approval, and for a task with no approval', () => {
      for (const next of ['verifying', 'done', 'dropped'] as const) {
        assert.equal(droppedApproval(task, next, [], null), null, next);
      }
      assert.equal(droppedApproval(task, 'waiting', [lead, { kind: 'task', id: 'T7' }], null), null);
      assert.equal(droppedApproval(taskAfter(asked), 'in-progress', [], null), null);
      assert.equal(droppedApproval(taskAfter([...asked, answered(11, 'declined', 'no tests')]), 'in-progress', [], null), null);
    });
  });
});

function later(hour: number, waits: readonly WaitReason[], by = 'lead'): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id: 'T1', at: at(hour), by, changes: {}, note: 'after the demo', waits };
}

describe('foldEvents: the waits a Later gives a task (T1295)', () => {
  const OWNER: readonly WaitReason[] = [{ kind: 'decision', who: 'owner' }];
  const PUT_OFF: readonly WaitReason[] = [...OWNER, { kind: 'time', at: '2030-01-09 12:00' }];

  it("replaces a waiting or verifying task's waits, keeping its status, when it took it and the note it shows", () => {
    const task = taskAfter([create(9), status(10, 'waiting', OWNER), later(11, PUT_OFF)]);
    assert.deepEqual([task.waits, task.status, task.statusAt, task.note], [PUT_OFF, 'waiting', at(10), 'n']);
    assert.deepEqual(taskAfter([create(9), status(10, 'verifying', OWNER), later(11, PUT_OFF)]).waits, PUT_OFF);
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', PUT_OFF), later(11, OWNER)]).waits, OWNER, 'a Later brought back drops its time');
  });

  it('means nothing on a task in any other status, and a status set after it clears its waits as any', () => {
    assert.deepEqual(taskAfter([create(9), status(10, 'in-progress'), later(11, PUT_OFF)]).waits, []);
    assert.deepEqual(taskAfter([create(9), later(10, PUT_OFF)]).waits, [], 'an open task');
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', OWNER), later(11, PUT_OFF), status(12, 'in-progress')]).waits, []);
  });

  it('keeps the waits through an update that names none', () => {
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', OWNER), later(11, PUT_OFF), update(12, { priority: 1 })]).waits, PUT_OFF);
  });
});

function decided(hour: number, waits: readonly WaitReason[], ownerProof?: OwnerProofRecord): UpdateEvent {
  return {
    v: EVENT_VERSION,
    type: 'update',
    id: 'T1',
    at: at(hour),
    by: 'lead',
    changes: {},
    note: 'owner decided: ship it',
    waits,
    decided: true,
    ...(ownerProof === undefined ? {} : { ownerProof }),
  };
}

describe("foldEvents: the owner's decision a leader records (T1366)", () => {
  const OWNER: readonly WaitReason[] = [{ kind: 'decision', who: 'owner' }];

  it('drops the owner wait and marks the task decided, keeping its status and the note it shows', () => {
    const task = taskAfter([create(9), status(10, 'waiting', OWNER), decided(11, [])]);
    assert.deepEqual([task.waits, task.status, task.note], [[], 'waiting', 'n']);
    assert.deepEqual(task.decided, { by: 'lead', at: at(11), note: 'owner decided: ship it' });
  });

  it("keeps the owner's own answer on the decision (T5900), and none on a leader's update --decided", () => {
    const answered: UpdateEvent = { ...decided(11, []), answer: { kind: 'approve' } };
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', OWNER), answered]).decided?.answer, { kind: 'approve' });
    assert.ok(!('answer' in (taskAfter([create(9), status(10, 'waiting', OWNER), decided(11, [])]).decided ?? {})));
  });

  it("keeps a signed Decided's proof record on the decision (T4758 C1), and none on an unsigned one", () => {
    const task = taskAfter([create(9), status(10, 'waiting', OWNER), decided(11, [], OWNER_PROOF_RECORD)]);
    assert.deepEqual(task.decided, { by: 'lead', at: at(11), note: 'owner decided: ship it', ownerProof: OWNER_PROOF_RECORD });
    assert.ok(!('ownerProof' in (taskAfter([create(9), status(10, 'waiting', OWNER), decided(11, [])]).decided ?? {})));
  });

  it('means nothing outside a wait status, and the next status clears it', () => {
    assert.equal(taskAfter([create(9), status(10, 'in-progress'), decided(11, [])]).decided, null);
    assert.equal(taskAfter([create(9), status(10, 'waiting', OWNER), decided(11, []), status(12, 'in-progress')]).decided, null);
    assert.equal(taskAfter([create(9), status(10, 'waiting', OWNER), later(11, OWNER)]).decided, null, 'a Later is no decision');
  });
});

describe('foldEvents: the approvals a task asked for and the Decided that gave one (T5900)', () => {
  const OWNER_APPROVAL: readonly WaitReason[] = [{ kind: 'approval', who: 'owner' }];
  const BOTH: readonly WaitReason[] = [{ kind: 'approval', who: 'lead' }, ...OWNER_APPROVAL];

  it('records who each approval wait asked, once each, from a status and from an update', () => {
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', BOTH), status(11, 'waiting', OWNER_APPROVAL)]).approvals, { asked: ['lead', 'owner'], decided: null });
    assert.deepEqual(taskAfter([create(9), status(10, 'waiting', [{ kind: 'decision', who: 'owner' }]), later(11, OWNER_APPROVAL)]).approvals.asked, ['owner']);
    assert.deepEqual(taskAfter([create(9)]).approvals, { asked: [], decided: null });
  });

  it('keeps a Decided that dropped an approval, with whose, through later status changes', () => {
    const answered: UpdateEvent = { ...decided(11, [{ kind: 'approval', who: 'lead' }], OWNER_PROOF_RECORD), answer: { kind: 'approve' } };
    const task = taskAfter([create(9), status(10, 'waiting', BOTH), answered, status(12, 'in-progress'), status(13, 'verifying')]);
    assert.equal(task.decided, null, 'the status change cleared the decision');
    assert.deepEqual(task.approvals.decided, { by: 'lead', at: at(11), note: 'owner decided: ship it', ownerProof: OWNER_PROOF_RECORD, answer: { kind: 'approve' }, cleared: ['owner'] });
  });

  it('keeps no Decided that dropped no approval, and keeps the earlier one past it', () => {
    const decision: readonly WaitReason[] = [{ kind: 'decision', who: 'owner' }];
    assert.equal(taskAfter([create(9), status(10, 'waiting', decision), decided(11, [])]).approvals.decided, null);
    const task = taskAfter([create(9), status(10, 'waiting', OWNER_APPROVAL), decided(11, []), status(12, 'waiting', decision), decided(13, [])]);
    assert.equal(task.approvals.decided?.at, at(11));
  });

  it('records nothing from an update outside a wait status', () => {
    assert.deepEqual(taskAfter([create(9), status(10, 'in-progress'), later(11, OWNER_APPROVAL)]).approvals, { asked: [], decided: null });
  });
});

describe('foldEvents: the mark of a description a task line left out (T4781)', () => {
  const described: RegisterEvent = { v: EVENT_VERSION, type: 'create', id: 'T1', at: at(9), by: 'lead', task: { ...FIELDS, description: 'what and why' } };

  /** The task after `events`, folded on from a task line that cut its description. */
  function afterCut(events: readonly RegisterEvent[]): Task {
    const line = cutTask(taskAfter([described]));
    const task = foldEvents(events, [], { tasks: new Map([[line.id, line]]), orphans: 0, nextId: 'T2', moved: new Map() }).tasks.get('T1');
    assert.ok(task !== undefined);
    return task;
  }

  it('is null on a task folded from its own events, whatever its description', () => {
    assert.equal(taskAfter([create(9)]).descriptionCut, null);
    const whole = taskAfter([described, status(10, 'in-progress')]);
    assert.deepEqual([whole.description, whole.descriptionCut], ['what and why', null]);
  });

  it('stays through a status and an update of other fields', () => {
    const task = afterCut([status(10, 'in-progress'), update(11, { priority: 1 }), noted(12, 'alpha', 'a note')]);
    assert.deepEqual([task.description, task.descriptionCut], [null, cutOf('what and why')]);
  });

  it('ends at an update that gives a description, which the task holds whole', () => {
    const task = afterCut([update(10, { description: 'a new text' })]);
    assert.deepEqual([task.description, task.descriptionCut], ['a new text', null]);
  });

  it('ends at an update that clears the description', () => {
    const task = afterCut([update(10, { description: null })]);
    assert.deepEqual([task.description, task.descriptionCut], [null, null]);
  });
});
