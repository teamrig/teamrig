import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { JERUSALEM } from '../testing/zone.ts';
import type { Task } from '../register/fold.ts';
import { answeredFlags, askingOwners } from './answered.ts';

// testTask's waits began 2030-01-07 09:00 UTC.
const ASKED = { status: 'waiting' as const, waits: [{ kind: 'decision' as const, who: 'lead' }] };

function details(tasks: readonly Task[], lines: Record<string, readonly string[]>): string[] {
  return answeredFlags(tasks, (owner) => lines[owner] ?? [], JERUSALEM).map((flag) => `${flag.kind} ${flag.task.id}: ${flag.detail}`);
}

describe('answeredFlags (T6311)', () => {
  it("flags a wait whose party posted a line naming the task to its owner since the wait began, on the newest line", () => {
    const lines = ['- 2030-01-07 09:00 lead: T1 yes, go with option 2', '- 2030-01-07 10:30 lead: T1 and option 2 stands'];
    assert.deepEqual(details([testTask(ASKED)], { alpha: lines }), [
      'ANSWERED? T1: lead posted a line naming it 01-07 12:30 IST: read it (show T1), then set its next status or wait again',
    ]);
  });

  it('skips a line from before the wait, from someone else, naming another task, or in another inbox', () => {
    const lines = ['- 2030-01-07 08:59 lead: T1 hold on', '- 2030-01-07 10:00 bravo: T1 looks fine', '- 2030-01-07 10:00 lead: T10 yes', '- 2030-01-07 10:00 lead: web/T1 yes'];
    assert.deepEqual(details([testTask(ASKED)], { alpha: lines, bravo: ['- 2030-01-07 10:00 lead: T1 yes'] }), []);
  });

  it("raises nothing once the register holds the answer, nor on a task that asks nothing or is finished", () => {
    const line = '- 2030-01-07 10:00 lead: T1 approved';
    const approved = testTask({ status: 'waiting', waits: [{ kind: 'approval', who: 'lead' }], answer: { by: 'lead', verdict: 'approved', at: '2030-01-07T10:00:00.000Z', note: null } });
    assert.deepEqual(details([approved, testTask({ id: 'T2', status: 'waiting', waits: [{ kind: 'task', id: 'T1' }] }), testTask({ ...ASKED, status: 'done' })], { alpha: [line] }), []);
  });

  it("reads another team's party by its address, and a verifying task's proof waits too", () => {
    const task = testTask({ status: 'verifying', proof: 'the run', waits: [{ kind: 'approval', who: 'solius/security' }] });
    assert.deepEqual(
      details([task], { alpha: ['- 2030-01-07 11:00 solius/security: T1 verdict PASS'] }).map((line) => line.slice(0, 13)),
      ['ANSWERED? T1:'],
    );
  });
});

describe('askingOwners', () => {
  it('names each owner of an active task with an unanswered ask once', () => {
    const tasks = [testTask(ASKED), testTask({ ...ASKED, id: 'T2' }), testTask({ ...ASKED, id: 'T3', owner: 'bravo', status: 'dropped' }), testTask({ id: 'T4', owner: 'charlie' })];
    assert.deepEqual(askingOwners(tasks), ['alpha']);
  });
});
