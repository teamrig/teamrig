import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IssueReads } from '../issues/host.ts';
import type { HostIssue } from '../issues/issue.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { confirmIssue, planConfirmed, type ConfirmRun } from './confirm.ts';
import type { SyncPlan, SyncStep } from './plan.ts';
import { issueTrust } from './trust.ts';

const ACCEPT = 'teamrig';
const REPO = 'acme/web';

/** An outsider's issue of acme/web that a maintainer accepted after its last edit. */
function accepted(number: number, overrides: Partial<HostIssue> = {}): HostIssue {
  return {
    repo: REPO,
    number,
    title: `Issue ${number}`,
    body: '',
    state: 'open',
    stateReason: '',
    labels: [ACCEPT],
    assignees: [],
    url: `https://github.com/acme/web/issues/${number}`,
    updatedAt: '2030-01-01T00:00:00Z',
    closedAt: undefined,
    lastEditedAt: undefined,
    authorAssociation: 'NONE',
    author: 'stranger',
    authorName: '',
    authorKind: 'User',
    labelEvents: [{ label: ACCEPT, at: '2030-01-02T00:00:00Z', actor: 'maintainer', actorKind: 'User' }],
    renamedAt: undefined,
    createdAt: undefined,
    comments: [],
    linkedPulls: 0,
    ruled: undefined,
    ...overrides,
  };
}

/** The same issue as its own read shows it: renamed after the accept. */
function renamed(number: number): HostIssue {
  return accepted(number, { title: 'Other words', renamedAt: '2030-01-03T00:00:00Z' });
}

function readsOf(host: FakeIssueHost): IssueReads {
  assert.ok(host.issueReads !== undefined);
  return host.issueReads;
}

function refOf(issue: HostIssue): string {
  return `gh:${issue.repo}#${issue.number}`;
}

function runOf(host: FakeIssueHost): ConfirmRun {
  return { reads: host.issueReads, acceptLabel: ACCEPT, refOf };
}

/** A plan of these steps; its counts are not what the confirm looks at. */
function planOf(steps: readonly SyncStep[]): { readonly plan: SyncPlan } {
  return { plan: { steps, inserted: 0, changed: steps.length, unchanged: 0, leftOut: [] } };
}

function titleStep(issue: HostIssue): SyncStep {
  return { kind: 'update', ref: refOf(issue), id: `T${issue.number}`, changes: { title: issue.title }, note: '' };
}

/** Plans a new title for the first `cap` issues that are accepted. */
function titlesUpTo(cap: number): (issues: readonly HostIssue[]) => { readonly plan: SyncPlan } {
  return (issues) => planOf(issues.filter((issue) => issueTrust(issue, ACCEPT) === 'accepted').slice(0, cap).map(titleStep));
}

describe('confirmIssue (T7793)', () => {
  it('gives the issue as its own read shows it', async () => {
    const host = new FakeIssueHost().readsOwnIssue({ repo: REPO, number: 7 }, { kind: 'read', issue: renamed(7) });
    assert.deepEqual(await confirmIssue(readsOf(host), accepted(7)), { kind: 'confirmed', issue: renamed(7) });
  });

  it('takes the repository in another case as the same one, under the name the list gave', async () => {
    const host = new FakeIssueHost().readsOwnIssue({ repo: REPO, number: 7 }, { kind: 'read', issue: accepted(7, { repo: 'Acme/Web' }) });
    assert.deepEqual(await confirmIssue(readsOf(host), accepted(7)), { kind: 'confirmed', issue: accepted(7) });
  });

  it('leaves an issue not accepted when its read fails or answers another number or repository', async () => {
    const target = { repo: REPO, number: 7 };
    const cases = [
      { host: new FakeIssueHost().readsOwnIssue(target, { kind: 'failed', reason: 'HTTP 502' }), reason: 'HTTP 502' },
      { host: new FakeIssueHost().readsOwnIssue(target, { kind: 'read', issue: accepted(8) }), reason: 'the read of acme/web#7 answered acme/web#8' },
      { host: new FakeIssueHost().readsOwnIssue(target, { kind: 'read', issue: accepted(7, { repo: 'acme/site' }) }), reason: 'the read of acme/web#7 answered acme/site#7' },
    ];
    for (const { host, reason } of cases) {
      const answer = await confirmIssue(readsOf(host), accepted(7));
      assert.deepEqual(answer, { kind: 'unconfirmed', issue: accepted(7, { labelEvents: [] }), reason });
      assert.equal(issueTrust(answer.issue, ACCEPT), 'untrusted');
    }
  });
});

describe('planConfirmed (T7793)', () => {
  it('lets the plan stand on a tracker that reads no issue alone', async () => {
    const run = runOf(new FakeIssueHost().withoutIssueReads());
    const { planned, unconfirmed } = await planConfirmed(run, [accepted(1)], titlesUpTo(5));
    assert.deepEqual([planned.plan.steps, unconfirmed], [[titleStep(accepted(1))], []]);
  });

  it('reads alone only what it writes, planning again until no accepted issue is left unread', async () => {
    const host = new FakeIssueHost().lists(renamed(1), accepted(2), accepted(3));
    const { planned, unconfirmed } = await planConfirmed(runOf(host), [accepted(1), accepted(2), accepted(3)], titlesUpTo(1));
    assert.deepEqual(planned.plan.steps, [titleStep(accepted(2))]);
    assert.deepEqual(unconfirmed, []);
    assert.deepEqual(host.ownReads.map((target) => target.number), [1, 2], 'the third is past the cap, so it costs no read');
  });

  it('says why an issue could not be read alone, and writes nothing of it', async () => {
    const host = new FakeIssueHost().readsOwnIssue({ repo: REPO, number: 1 }, { kind: 'failed', reason: 'HTTP 502' });
    const { planned, unconfirmed } = await planConfirmed(runOf(host), [accepted(1)], titlesUpTo(5));
    assert.deepEqual([planned.plan.steps, unconfirmed], [[], ['HTTP 502']]);
  });

  it("reads no issue alone for a trusted author's text, a change of priority or a plan of nothing", async () => {
    const host = new FakeIssueHost();
    const inside = accepted(1, { authorAssociation: 'MEMBER' });
    await planConfirmed(runOf(host), [inside], () => planOf([titleStep(inside)]));
    await planConfirmed(runOf(host), [accepted(2)], () => planOf([{ kind: 'update', ref: refOf(accepted(2)), id: 'T2', changes: { priority: 'p1' }, note: '' }]));
    await planConfirmed(runOf(host), [accepted(3)], () => planOf([]));
    assert.deepEqual(host.ownReads, []);
  });

  it('reads an issue alone before its new description is written', async () => {
    const host = new FakeIssueHost().lists(accepted(1));
    await planConfirmed(runOf(host), [accepted(1)], () => planOf([{ kind: 'update', ref: refOf(accepted(1)), id: 'T1', changes: { description: 'New steps' }, note: '' }]));
    assert.deepEqual(host.ownReads, [{ repo: REPO, number: 1 }]);
  });
});
