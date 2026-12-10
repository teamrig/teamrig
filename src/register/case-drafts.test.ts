import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CASE_AT, caseHeader } from '../testing/case-records.ts';
import { caseDraftFlags } from './case-drafts.ts';
import { testTask } from '../testing/task.ts';

const HOUR = 3_600_000;
const TASKS = new Map([['T12', testTask({ id: 'T12', owner: 'api' })]]);

describe('CASE-UNCONFIRMED: a draft case record left unconfirmed', () => {
  it('rides on its task once past the hours, naming the owner and the confirm', () => {
    const [flag, ...more] = caseDraftFlags([caseHeader({ tasks: ['T9', 'T12'] })], TASKS, CASE_AT + 25 * HOUR, 24);
    assert.deepEqual(more, []);
    assert.equal(flag?.kind, 'CASE-UNCONFIRMED');
    assert.equal(flag?.task.id, 'T12');
    assert.equal(flag?.detail, 'case record C3 (bug) A stale lock kept the sync from writing is a draft 25 h after it was written: api confirms it with case confirm C3 --why "<why>"');
  });

  it('raises none before the hours, for a confirmed record, or for a draft whose task left the working set', () => {
    assert.deepEqual(caseDraftFlags([caseHeader({ tasks: ['T12'] })], TASKS, CASE_AT + 23 * HOUR, 24), []);
    assert.deepEqual(caseDraftFlags([caseHeader({ tasks: ['T12'], status: 'confirmed' })], TASKS, CASE_AT + 48 * HOUR, 24), []);
    assert.deepEqual(caseDraftFlags([caseHeader({ tasks: ['T7'] })], TASKS, CASE_AT + 48 * HOUR, 24), []);
  });
});
