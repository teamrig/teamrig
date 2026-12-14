import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stackCheckFlag, stackCheckHolder } from './stack-check-flag.ts';
import type { StackCheckRun } from './stack-check.ts';

const NOW = new Date('2030-01-31T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function ranDaysAgo(days: number): StackCheckRun {
  return { by: 'guard', at: NOW.getTime() - days * DAY, findings: [] };
}

describe('stackCheckHolder', () => {
  it("is the team's own security reviewer", () => {
    assert.equal(stackCheckHolder({ lead: 'lead', securityReviewer: 'guard' }, 'app'), 'guard');
  });

  it('is the lead when the team has no reviewer, or leaves the role to a team above it', () => {
    assert.equal(stackCheckHolder({ lead: 'lead' }, 'app'), 'lead');
    assert.equal(stackCheckHolder({ lead: 'lead', securityReviewer: 'root/guard' }, 'app'), 'lead');
  });
});

describe('stackCheckFlag', () => {
  it('flags the holder at once when no run was recorded', () => {
    assert.deepEqual(stackCheckFlag({ holder: 'guard', everyDays: 30, last: undefined, now: NOW }), {
      kind: 'STACK-CHECK-DUE',
      session: 'guard',
      detail: 'no run recorded yet',
      action: "run the security skill's Monthly stack check, then record it (teamrig stack-check --done --findings <T<id>,...|none>)",
    });
  });

  it('stays clear until everyDays passed since the last run, then names its day and the due day', () => {
    assert.equal(stackCheckFlag({ holder: 'guard', everyDays: 30, last: ranDaysAgo(29), now: NOW }), undefined);
    assert.equal(stackCheckFlag({ holder: 'guard', everyDays: 30, last: ranDaysAgo(30), now: NOW })?.detail, 'last run 2030-01-01, due 2030-01-31');
  });

  it('never flags while everyDays is 0', () => {
    assert.equal(stackCheckFlag({ holder: 'guard', everyDays: 0, last: undefined, now: NOW }), undefined);
    assert.equal(stackCheckFlag({ holder: 'guard', everyDays: 0, last: ranDaysAgo(400), now: NOW }), undefined);
  });
});
