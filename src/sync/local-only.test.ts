import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { localOnlyReason, type LocalOnlyRule } from './local-only.ts';

const RULE: LocalOnlyRule = { securityReviewer: 'security', criticalOwners: ['data'] };

describe('localOnlyReason (T3349)', () => {
  it('lets the wording decide for an ordinary task, a plain bug and an issue-later ref', () => {
    assert.equal(localOnlyReason(testTask(), RULE), undefined);
    assert.equal(localOnlyReason(testTask({ type: 'bug' }), RULE), undefined);
    assert.equal(localOnlyReason(testTask({ ref: 'issue later: opened by the lead' }), RULE), undefined);
  });

  it('keeps a task with a local ref local until its owner clears the ref', () => {
    assert.match(localOnlyReason(testTask({ ref: 'local: names a host' }), RULE) ?? '', /its ref keeps it local; clear that ref first/u);
  });

  it('keeps a critical bug and a bug of a critical owner local', () => {
    assert.match(localOnlyReason(testTask({ type: 'bug', critical: true }), RULE) ?? '', /it is critical/u);
    assert.match(localOnlyReason(testTask({ type: 'bug', owner: 'data' }), RULE) ?? '', /it is critical/u);
  });

  it("keeps the security reviewer's task local, and none when no reviewer is set", () => {
    assert.match(localOnlyReason(testTask({ owner: 'security' }), RULE) ?? '', /the security reviewer \(security\) owns it/u);
    assert.equal(localOnlyReason(testTask({ owner: 'security' }), { ...RULE, securityReviewer: undefined }), undefined);
  });
});
