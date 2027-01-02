import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { OWNER_PROOF_RECORD } from '../testing/owner-proof-record.ts';
import { testTask } from '../testing/task.ts';
import { cutTask, textHash } from './description-cut.ts';
import { BLOCKER_FIELD } from './events.ts';
import { foldEvents, type Task } from './fold.ts';
import { SHORT_TASK_LINES_LAYOUT_VERSION } from './marker.ts';
import { BLOCKER_PRIORITY_ID } from './model.ts';
import { readEvents } from './snapshot.ts';
import { isTaskLine, parseTaskLine, taskLineRecord, TASK_LINE_TYPE } from './task-line.ts';

const GOLDEN_LOGS = ['events-v0.jsonl', 'events-v1.jsonl', 'events-v2.jsonl', 'events-v3.jsonl', 'events-one-commit.jsonl'];

/** The record a task line holds once written to disk and read back: JSON text, parsed. */
function onDisk(task: Task, v = 5): JsonRecord {
  const parsed: unknown = JSON.parse(JSON.stringify(taskLineRecord(v, task)));
  if (!isRecord(parsed)) {
    throw new Error('a task line is not a record');
  }
  return parsed;
}

/** A task line whose task has `change` applied to its written fields: a key set, or dropped when its value is undefined. */
function editedLine(task: Task, change: JsonRecord): JsonRecord {
  const line = onDisk(task);
  const written = line['task'];
  if (!isRecord(written)) {
    throw new Error('a task line holds no task');
  }
  const fields = Object.entries({ ...written, ...change }).filter(([, value]) => value !== undefined);
  return { ...line, task: Object.fromEntries(fields) };
}

/** A task with every part that may be empty set, so a round trip shows each one read back. */
const richTask: Task = testTask({
  id: 'T42',
  description: 'All the parts',
  ref: 'gh:acme/web#7',
  due: '2030-01-09 12:00',
  goals: ['G1', 'G2'],
  week: '2030-01-07',
  after: ['T40', 'T41'],
  size: 3,
  type: 'bug',
  critical: true,
  pin: 'top',
  exempt: 'a launch week',
  workClass: 'Roadmap',
  prepares: { goal: 'G1', slice: 2 },
  level: 'feature',
  designFile: 'docs/design/health-check.md',
  status: 'waiting',
  note: 'waits on the lead',
  evidence: 'commit abc1234',
  skill: 'none',
  waits: [
    { kind: 'approval', who: 'lead' },
    { kind: 'decision', who: 'owner' },
    { kind: 'task', id: 'T40' },
    { kind: 'time', at: '2030-01-09 12:00' },
  ],
  card: {
    question: 'Ship it?',
    options: ['yes', 'no'],
    recommend: 'yes',
    byDefault: 'no',
    whyAsk: 'a permission',
    gate: 'permissions',
    run: 'teamrig exec deploy',
    affects: 'the web service',
    security: true,
  },
  answer: { verdict: 'approved', by: 'lead', at: '2030-01-08T10:00:00.000Z', note: 'checked the diff' },
  decided: { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: 'the owner said yes', ownerProof: OWNER_PROOF_RECORD, answer: { kind: 'approve' } },
  approvals: {
    asked: ['lead', 'owner'],
    decided: { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: 'the owner said yes', ownerProof: OWNER_PROOF_RECORD, answer: { kind: 'approve' }, cleared: ['owner'] },
  },
  proof: 'the health check answers',
  watch: 'a sighting in the log',
  reparks: 2,
  inProgressMs: 7_200_000,
  followups: ['T43'],
  review: { cause: 'web.ts:12', how: 'a refactor', prevent: 'a spec', harden: 'a type', missedTest: 'T44', missedMonitor: 'none fits', missedLog: 'T45' },
  sizeBase: { day: '2030-01-08', w: 12.5 },
  audits: [{ path: 'steps/grant.ps1', sha256: 'a'.repeat(64), by: 'security', at: '2030-01-08T09:00:00.000Z' }],
  securityVerdict: { text: 'PASS', read: { question: 'Ship it?', options: ['yes', 'no'], recommend: 'yes' }, by: 'security', at: '2030-01-08T09:30:00.000Z' },
  startedAt: '2030-01-07T10:00:00.000Z',
  ownerSeenAt: '2030-01-08T12:00:00.000Z',
});

describe('task lines', () => {
  it('reads back every task of the golden logs exactly', async () => {
    let tasks = 0;
    for (const name of GOLDEN_LOGS) {
      const read = readEvents(await readFile(new URL(`./testdata/${name}`, import.meta.url), 'utf8'));
      for (const task of foldEvents(read.events, read.seenIds).tasks.values()) {
        assert.deepEqual(parseTaskLine(onDisk(task)), task, `${name} ${task.id}`);
        tasks += 1;
      }
    }
    assert.ok(tasks >= GOLDEN_LOGS.length, `only ${tasks} tasks folded from the golden logs`);
  });

  it('reads back a task with every optional part set', () => {
    assert.deepEqual(parseTaskLine(onDisk(richTask)), richTask);
  });

  it('reads back a blocker, written as p0 with its mark as an event line writes it (T5541)', () => {
    const task = testTask({ id: 'T7', priority: BLOCKER_PRIORITY_ID });
    const written = onDisk(task)['task'];
    assert.ok(isRecord(written));
    assert.equal(written['priority'], 0);
    assert.equal(written[BLOCKER_FIELD], true);
    assert.deepEqual(parseTaskLine(onDisk(task)), task);
  });

  it("reads back a leader's answer to its own decision wait, named by whose it was (T4325)", () => {
    const task = testTask({ id: 'T6', status: 'waiting', decided: { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: 'lead decided: re-queue', of: 'lead' } });
    assert.deepEqual(parseTaskLine(onDisk(task)), task);
  });

  it('reads back the digest of the card an answer was given on, on the decision and in the approval trail (T8018)', () => {
    const answered = { by: 'owner', at: '2030-01-08T11:00:00.000Z', note: 'approved', answer: { kind: 'approve' }, cardRead: 'a1'.repeat(32) } as const;
    const task = testTask({ id: 'T6', status: 'waiting', decided: answered, approvals: { asked: ['owner'], decided: { ...answered, cleared: ['owner'] } } });
    assert.deepEqual(parseTaskLine(onDisk(task)), task);
  });

  it('reads back the time a task spent in progress (T5541)', () => {
    const task = testTask({ id: 'T8', status: 'done', inProgressMs: 5_400_000 });
    assert.deepEqual(parseTaskLine(onDisk(task)), task);
  });

  it('reads a line written before inProgressMs existed as none spent, so its snapshot stays usable (#2584)', () => {
    const task = testTask({ id: 'T9', status: 'in-progress', inProgressMs: 5_400_000 });
    assert.deepEqual(parseTaskLine(editedLine(task, { inProgressMs: undefined })), { ...task, inProgressMs: 0 });
  });

  it('reads a line written before approvals existed as none asked, so its snapshot stays usable (T5900)', () => {
    assert.deepEqual(parseTaskLine(editedLine(richTask, { approvals: undefined })), { ...richTask, approvals: { asked: [], decided: null } });
  });

  it('refuses bad approvals', () => {
    assert.match(String(parseTaskLine(editedLine(richTask, { approvals: { asked: [1], decided: null } }))), /^T42: bad approvals /);
    assert.match(String(parseTaskLine(editedLine(richTask, { approvals: { asked: [], decided: { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: null } } }))), /^T42: bad approvals /);
    assert.match(String(parseTaskLine(editedLine(richTask, { approvals: { asked: [], decided: { at: 'x', note: null, cleared: [] } } }))), /^T42: bad approvals: bad decision /);
  });

  it('leaves out each task field at the value a create without it gets, and reads the line back to the same task (#1497)', () => {
    const task = testTask({ id: 'T7' });
    const written = onDisk(task)['task'];
    assert.ok(isRecord(written));
    for (const key of ['description', 'ref', 'due', 'goals', 'noGoal', 'week', 'after', 'size', 'type', 'critical', 'pin', 'exempt', 'workClass', 'prepares', 'designFile']) {
      assert.equal(Object.hasOwn(written, key), false, `${key} is written at its default`);
    }
    assert.equal(written['note'], null, 'a fold field is still written');
    assert.deepEqual(parseTaskLine(onDisk(task)), task);
  });

  it('writes every task field that holds a value', () => {
    const written = onDisk(richTask)['task'];
    assert.ok(isRecord(written));
    // noGoal is false whenever a task has goals, as the rich task has.
    const held = Object.keys(richTask).filter((key) => key !== 'noGoal');
    assert.deepEqual(Object.keys(written).sort(), held.sort());
  });

  it('reads a line that writes every field out, as teamrig wrote it before #1497', () => {
    const task = testTask({ id: 'T8' });
    const whole: unknown = JSON.parse(JSON.stringify({ v: 5, type: TASK_LINE_TYPE, task }));
    assert.ok(isRecord(whole));
    assert.deepEqual(parseTaskLine(whole), task);
  });

  it('leaves out each fold field at a new task\'s value from layout 6 on, and reads the line back to the same task (#1497)', async () => {
    const task = testTask({ id: 'T9' });
    const written = onDisk(task, SHORT_TASK_LINES_LAYOUT_VERSION)['task'];
    assert.ok(isRecord(written));
    assert.deepEqual(Object.keys(written).sort(), ['assignedAt', 'createdAt', 'createdBy', 'id', 'owner', 'priority', 'priorityAt', 'source', 'status', 'statusAt', 'title', 'updatedAt', 'updatedBy', 'waitsAt']);
    assert.deepEqual(parseTaskLine(onDisk(task, SHORT_TASK_LINES_LAYOUT_VERSION)), task);
    assert.deepEqual(parseTaskLine(onDisk(richTask, SHORT_TASK_LINES_LAYOUT_VERSION)), richTask);
    for (const name of GOLDEN_LOGS) {
      const read = readEvents(await readFile(new URL(`./testdata/${name}`, import.meta.url), 'utf8'));
      for (const folded of foldEvents(read.events, read.seenIds).tasks.values()) {
        assert.deepEqual(parseTaskLine(onDisk(folded, SHORT_TASK_LINES_LAYOUT_VERSION)), folded, `${name} ${folded.id}`);
      }
    }
  });

  it('reads back a blocker at layout 6, written as p0 with its mark before the defaults are left out (T5541, #1497)', () => {
    const task = testTask({ id: 'T11', priority: BLOCKER_PRIORITY_ID });
    const written = onDisk(task, SHORT_TASK_LINES_LAYOUT_VERSION)['task'];
    assert.ok(isRecord(written));
    assert.equal(written['priority'], 0);
    assert.equal(written[BLOCKER_FIELD], true);
    assert.equal(Object.hasOwn(written, 'note'), false, 'a fold field at its default is left out');
    assert.deepEqual(parseTaskLine(onDisk(task, SHORT_TASK_LINES_LAYOUT_VERSION)), task);
  });

  it('keeps every fold field on a layout 5 line, and reads one missing there as damaged', () => {
    const written = onDisk(testTask({ id: 'T10' }))['task'];
    assert.ok(isRecord(written));
    assert.equal(written['ownerSeenAt'], null);
    assert.deepEqual(written['review'], {});
    assert.equal(parseTaskLine(editedLine(richTask, { ownerSeenAt: undefined })), 'T42: ownerSeenAt is neither text nor null');
    const short = { ...editedLine(richTask, { ownerSeenAt: undefined }), v: SHORT_TASK_LINES_LAYOUT_VERSION };
    assert.deepEqual(parseTaskLine(short), { ...richTask, ownerSeenAt: null });
  });

  it('reads back a card with none of its optional parts', () => {
    const task = testTask({ status: 'waiting', waits: [{ kind: 'decision', who: 'owner' }], card: { question: 'Which?', options: ['a', 'b'], recommend: 'a', byDefault: 'a' } });
    assert.deepEqual(parseTaskLine(onDisk(task)), task);
  });

  it('tells a task line by its type', () => {
    assert.equal(TASK_LINE_TYPE, 'task');
    assert.ok(isTaskLine(onDisk(richTask)));
    assert.equal(isTaskLine({ v: 4, type: 'create', id: 'T1' }), false);
  });

  it('refuses a record that is no task line', () => {
    assert.equal(parseTaskLine({ v: 4, type: 'create', id: 'T1', title: 'x' }), 'not a task line');
    assert.equal(parseTaskLine({ v: 5, type: 'task', task: 'T1' }), 'not a task line');
  });

  it('refuses a task missing a field it folds, as a snapshot written before that field', () => {
    assert.equal(parseTaskLine(editedLine(richTask, { waitsAt: undefined })), 'T42: waitsAt is not text');
    assert.equal(parseTaskLine(editedLine(richTask, { ownerSeenAt: undefined })), 'T42: ownerSeenAt is neither text nor null');
    assert.equal(parseTaskLine(editedLine(richTask, { followups: undefined })), 'T42: followups is missing');
    assert.equal(parseTaskLine(editedLine(richTask, { review: undefined })), 'T42: review is missing');
    assert.match(String(parseTaskLine(editedLine(richTask, { audits: undefined }))), /^T42: audits is not a list$/);
  });

  it('reads back a cut description as its mark, and a whole one with none', () => {
    const cut = cutTask(richTask);
    assert.deepEqual(cut.descriptionCut, { chars: 13, hash: textHash('All the parts') });
    assert.deepEqual(parseTaskLine(onDisk(cut)), cut);
    assert.equal(richTask.descriptionCut, null);
    assert.deepEqual(parseTaskLine(onDisk(richTask)), richTask);
  });

  it('refuses a line written before the mark existed, so its snapshot falls to the history', () => {
    assert.equal(parseTaskLine(editedLine(richTask, { descriptionCut: undefined })), 'T42: descriptionCut is neither a mark nor null');
  });

  it('refuses a bad mark, and one beside a description', () => {
    assert.equal(parseTaskLine(editedLine(richTask, { description: null, descriptionCut: { chars: 13 } })), 'T42: bad descriptionCut {"chars":13}');
    assert.equal(parseTaskLine(editedLine(richTask, { descriptionCut: { chars: 13, hash: '0123abcd' } })), 'T42: holds a description and the mark of a cut one');
  });

  it('refuses a bad id, status or count', () => {
    assert.equal(parseTaskLine(editedLine(richTask, { id: 'X1' })), 'id "X1" is not a task id');
    assert.equal(parseTaskLine(editedLine(richTask, { status: 'paused' })), 'T42: status "paused" is not a status');
    assert.equal(parseTaskLine(editedLine(richTask, { reparks: -1 })), 'T42: reparks is not a count');
    assert.equal(parseTaskLine(editedLine(richTask, { inProgressMs: 1.5 })), 'T42: inProgressMs is not a count');
  });

  it('refuses a bad answer, decision, audit or verdict', () => {
    assert.match(String(parseTaskLine(editedLine(richTask, { answer: { verdict: 'maybe', by: 'lead', at: '2030-01-08T10:00:00.000Z', note: null } }))), /^T42: bad answer /);
    assert.match(String(parseTaskLine(editedLine(richTask, { answer: { verdict: 'approved', at: '2030-01-08T10:00:00.000Z', note: null } }))), /^T42: bad answer /);
    assert.match(String(parseTaskLine(editedLine(richTask, { decided: { by: 'lead', at: '2030-01-08T11:00:00.000Z' } }))), /^T42: bad decision /);
    const unsigned = { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: 'yes', ownerProof: { actId: OWNER_PROOF_RECORD.actId, challenge: OWNER_PROOF_RECORD.challenge } };
    assert.match(String(parseTaskLine(editedLine(richTask, { decided: unsigned }))), /^T42: bad decision: ownerProof has no base64 signature/);
    const unanswered = { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: 'yes', answer: { kind: 'option', option: 0 } };
    assert.equal(parseTaskLine(editedLine(richTask, { decided: unanswered })), "T42: bad decision: answer option 0 is not an option's number from 1");
    const unnamed = { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: 'yes', of: '' };
    assert.equal(parseTaskLine(editedLine(richTask, { decided: unnamed })), 'T42: bad decision: of is "", not a leader');
    const misread = { by: 'owner', at: '2030-01-08T11:00:00.000Z', note: 'yes', answer: { kind: 'approve' }, cardRead: 'a1' };
    assert.equal(parseTaskLine(editedLine(richTask, { decided: misread })), 'T42: bad decision: cardRead is "a1", not a card\'s digest');
    const relayed = { by: 'lead', at: '2030-01-08T11:00:00.000Z', note: 'yes', cardRead: 'a1'.repeat(32) };
    assert.equal(parseTaskLine(editedLine(richTask, { decided: relayed })), "T42: bad decision: cardRead is only kept beside the owner's own answer");
    assert.match(String(parseTaskLine(editedLine(richTask, { audits: [{ path: 'steps/grant.ps1', sha256: 'a'.repeat(64), at: '2030-01-08T09:00:00.000Z' }] }))), /^T42: bad audit /);
    assert.match(String(parseTaskLine(editedLine(richTask, { securityVerdict: { text: 'PASS', read: { question: 'q', options: [], recommend: 'r' }, by: 'security' } }))), /^T42: bad security verdict /);
  });

  it('refuses bad waits, card or size base', () => {
    assert.match(String(parseTaskLine(editedLine(richTask, { waits: [{ kind: 'nap' }] }))), /^T42: /);
    assert.equal(parseTaskLine(editedLine(richTask, { card: { question: 'q', options: [], recommend: 'r' } })), 'T42: card needs question, recommend and byDefault as text');
    assert.match(String(parseTaskLine(editedLine(richTask, { sizeBase: { day: 'today', w: 1 } }))), /^T42: bad sizeBase /);
  });
});
