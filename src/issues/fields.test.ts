import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { issueTypesOf, type HostFieldRead } from './fields.ts';

const READ: HostFieldRead = { kind: 'read', fields: [], types: ['Task', 'Bug'], issues: [], notes: [] };

function fieldsOf(host: FakeIssueHost): NonNullable<FakeIssueHost['fields']> {
  const { fields } = host;
  assert.ok(fields !== undefined);
  return fields;
}

describe('issueTypesOf (T3349)', () => {
  it("reads the tracker's own types read when it has one", async () => {
    const host = new FakeIssueHost().hasFields(READ, undefined, { kind: 'read', types: ['Feature'] });
    assert.deepEqual(await issueTypesOf(fieldsOf(host), 'acme/web'), { kind: 'read', types: ['Feature'] });
  });

  it('falls back to the types of a whole fields read for a tracker built before plugin API 1.1.0', async () => {
    assert.deepEqual(await issueTypesOf(fieldsOf(new FakeIssueHost().hasFields(READ)), 'acme/web'), { kind: 'read', types: ['Task', 'Bug'] });
    const none = new FakeIssueHost().hasFields({ kind: 'none', reason: 'acme/web has no issue fields or issue types' });
    assert.deepEqual(await issueTypesOf(fieldsOf(none), 'acme/web'), { kind: 'read', types: [] });
    const failed = new FakeIssueHost().hasFields({ kind: 'failed', reason: 'gh failed' });
    assert.deepEqual(await issueTypesOf(fieldsOf(failed), 'acme/web'), { kind: 'failed', reason: 'gh failed' });
  });
});
