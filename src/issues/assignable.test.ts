import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { assignableOf, assignDesign, readAssignable } from './assignable.ts';

describe('readAssignable', () => {
  it('reads each login once, as the host spells it, and lists those the repository may not assign', async () => {
    const host = new FakeIssueHost().spells('MonaLisa').cannotAssign('outsider');
    const read = await readAssignable(host, 'acme/web', ['monalisa', 'outsider', 'monalisa', 'octocat']);
    assert.deepEqual(read, { kind: 'read', spelled: new Map([['monalisa', 'MonaLisa'], ['octocat', 'octocat']]), unassignable: ['outsider'] });
    assert.deepEqual(assignableOf(['outsider', 'octocat', 'monalisa'], read.kind === 'read' ? read : { spelled: new Map() }), ['octocat', 'MonaLisa']);
  });

  it('stops at a failed read', async () => {
    const host = new FakeIssueHost().readsAssignee({ kind: 'failed', reason: 'gh was stopped' });
    assert.deepEqual(await readAssignable(host, 'acme/web', ['octocat']), { kind: 'failed', reason: 'gh was stopped' });
  });
});

describe('assignDesign', () => {
  const TARGET = { repo: 'acme/web', number: 7 };
  const LATER = 'the status push assigns it later';

  it('assigns each design assignee the repository may, as the host spells it, and names each it may not', async () => {
    const host = new FakeIssueHost().spells('MonaLisa').cannotAssign('outsider');
    assert.deepEqual(await assignDesign(host, TARGET, ['monalisa', 'outsider'], 'acme/web#7', LATER), [
      'UNASSIGNED acme/web#7: outsider may not be assigned there (not a person with access to it); name a login that may under github.designAssignees',
      'ASSIGNED acme/web#7 to MonaLisa',
    ]);
    assert.deepEqual(host.calls, [{ kind: 'assign', target: TARGET, logins: ['MonaLisa'] }]);
  });

  it('reads and writes nothing when no design assignee is named', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual(await assignDesign(host, TARGET, [], 'acme/web#7', LATER), []);
    assert.deepEqual(host.calls, []);
  });

  it('ends a failed read or assign with what assigns it instead, stopping nothing', async () => {
    const read = new FakeIssueHost().readsAssignee({ kind: 'failed', reason: 'gh was stopped' });
    assert.deepEqual(await assignDesign(read, TARGET, ['octocat'], 'acme/web#7', LATER), ['UNASSIGNED acme/web#7: gh was stopped; the status push assigns it later']);
    const write = new FakeIssueHost().failsAssign('the host refused it');
    assert.deepEqual(await assignDesign(write, TARGET, ['octocat'], 'acme/web#7', 'assign it by hand'), ['UNASSIGNED acme/web#7: the host refused it; assign it by hand']);
  });
});
