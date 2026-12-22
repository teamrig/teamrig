import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CASE_AT, caseHeader } from '../testing/case-records.ts';
import { caseDraftFlags } from './case-drafts.ts';
import { testTask } from '../testing/task.ts';

const HOUR = 3_600_000;
const TASKS = new Map([['T2', testTask({ id: 'T2', owner: 'api' })]]);

describe('CASE-UNCONFIRMED: a draft case record left unconfirmed', () => {
  it('rides on its task once past the hours, naming the owner and the confirm', () => {
    const [flag, ...more] = caseDraftFlags([caseHeader({ tasks: ['T9', 'T2'] })], TASKS, CASE_AT + 25 * HOUR, 24);
    assert.deepEqual(more, []);
    assert.equal(flag?.kind, 'CASE-UNCONFIRMED');
    assert.equal(flag?.task.id, 'T2');
    assert.equal(flag?.detail, 'case record C3 (bug) A stale lock kept the sync from writing is a draft 25 h after it was written: api confirms it with case confirm C3 --why "<why>"');
  });

  it('raises none before the hours, for a confirmed record, or for a draft whose task left the working set', () => {
    assert.deepEqual(caseDraftFlags([caseHeader({ tasks: ['T2'] })], TASKS, CASE_AT + 23 * HOUR, 24), []);
    assert.deepEqual(caseDraftFlags([caseHeader({ tasks: ['T2'], status: 'confirmed' })], TASKS, CASE_AT + 48 * HOUR, 24), []);
    assert.deepEqual(caseDraftFlags([caseHeader({ tasks: ['T7'] })], TASKS, CASE_AT + 48 * HOUR, 24), []);
  });

  it("names the session that decided it, not its task's owner, and the task's owner for one the owner decided", () => {
    const peer = caseDraftFlags([caseHeader({ tasks: ['T2'], decidedBy: 'web' })], TASKS, CASE_AT + 25 * HOUR, 24)[0];
    assert.equal(peer?.task.id, 'T2');
    assert.match(peer?.detail ?? '', /: web confirms it with case confirm C3/);
    const owners = caseDraftFlags([caseHeader({ tasks: ['T2'], decidedBy: 'owner' })], TASKS, CASE_AT + 25 * HOUR, 24)[0];
    assert.match(owners?.detail ?? '', /: api confirms it with case confirm C3/);
  });
});
