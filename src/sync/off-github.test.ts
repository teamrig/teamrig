import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { offGitHubReason, type OffGitHubRule } from './off-github.ts';

const RULE: OffGitHubRule = { securityReviewer: 'security', criticalOwners: ['data'] };

describe('offGitHubReason (T3349)', () => {
  it('lets the wording decide for an ordinary task, a plain bug and an issue-later ref', () => {
    assert.equal(offGitHubReason(testTask(), RULE), undefined);
    assert.equal(offGitHubReason(testTask({ type: 'bug' }), RULE), undefined);
    assert.equal(offGitHubReason(testTask({ ref: 'issue later: opened by the lead' }), RULE), undefined);
  });

  it('keeps a task with a local ref off GitHub until its owner clears the ref', () => {
    assert.match(offGitHubReason(testTask({ ref: 'local: names a host' }), RULE) ?? '', /its ref keeps it local; clear that ref first/u);
  });

  it('keeps a critical bug and a bug of a critical owner off GitHub', () => {
    assert.match(offGitHubReason(testTask({ type: 'bug', critical: true }), RULE) ?? '', /it is critical/u);
    assert.match(offGitHubReason(testTask({ type: 'bug', owner: 'data' }), RULE) ?? '', /it is critical/u);
  });

  it("keeps the security reviewer's task off GitHub, and none when no reviewer is set", () => {
    assert.match(offGitHubReason(testTask({ owner: 'security' }), RULE) ?? '', /the security reviewer \(security\) owns it/u);
    assert.equal(offGitHubReason(testTask({ owner: 'security' }), { ...RULE, securityReviewer: undefined }), undefined);
  });
});
