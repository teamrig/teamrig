import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IssueTarget } from '../../issues/host.ts';
import type { LinkWrite } from '../../issues/links.ts';
import { FakeIssueHost } from '../../testing/fake-issue-host.ts';
import { addLinks } from './issue-links.ts';

const PARENT: IssueTarget = { repo: 'acme/web', number: 12 };
const CHILD: IssueTarget = { repo: 'acme/web', number: 10 };

const WRITES: readonly LinkWrite[] = [
  { kind: 'sub-issue-remove', parent: PARENT, child: CHILD, childId: 1010 },
  { kind: 'blocked-by', target: PARENT, blocker: CHILD, blockerId: 1010 },
];

describe('issue links: the writes of one repository', () => {
  it('takes a sub-issue off, then adds the rest, on a tracker that can (T3155)', async () => {
    const host = new FakeIssueHost();
    const said: string[] = [];
    const end = await addLinks(host, WRITES, (line) => said.push(line));
    assert.deepEqual(end, { added: 2, skipped: 0, byHand: 0, failure: undefined });
    assert.deepEqual(said, []);
    assert.deepEqual(host.calls.map((call) => call.kind), ['sub-issue-remove', 'blocked-by']);
  });

  it('names a take-off a tracker without one (plugin API before 1.2.0) leaves by hand, apart from a failure, and adds the rest (T3155)', async () => {
    const host = new FakeIssueHost().withoutSubIssueRemove();
    const said: string[] = [];
    const end = await addLinks(host, WRITES, (line) => said.push(line));
    assert.deepEqual(end, { added: 1, skipped: 0, byHand: 1, failure: undefined });
    assert.deepEqual(said, ['SKIPPED TAKE-OFF #10 from under #12: only planned after it, not its part: this tracker cannot take a sub-issue off; take it off there by hand']);
    assert.deepEqual(host.calls.map((call) => call.kind), ['blocked-by']);
  });
});
