import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ISSUE_FIELDS } from '../config/defaults.ts';
import { FAKE_VIEWER, FakeIssueHost } from '../testing/fake-issue-host.ts';
import { testTask } from '../testing/task.ts';
import { settleNewIssue, type AtCreateSetup } from './at-create.ts';
import type { HostFieldRead } from './fields.ts';
import type { IssueTarget } from './host.ts';
import { sessionLogins } from './status-push.ts';

const TARGET: IssueTarget = { repo: 'acme/web', number: 7 };
const WHICH = 'T1 gh:acme/web#7';
const SETUP: AtCreateSetup = { assignees: { logins: sessionLogins({ MonaLisa: 'alpha' }), design: ['Octocat'] }, fields: DEFAULT_ISSUE_FIELDS };
const FIELDS: HostFieldRead = { kind: 'read', fields: [], types: ['Task', 'Bug', 'Design'], issues: [], notes: [] };
const STARTED = testTask({ status: 'in-progress' });

async function settle(host: FakeIssueHost, task = STARTED, labels: readonly string[] = [], setup = SETUP): Promise<string[]> {
  const said: string[] = [];
  await settleNewIssue(host, TARGET, task, labels, setup, WHICH, (line) => said.push(line));
  return said;
}

describe('settleNewIssue (T3349)', () => {
  it("assigns a scheduled task's new issue to its owner's login and types it as the field push would", async () => {
    const host = new FakeIssueHost().hasFields(FIELDS, undefined, { kind: 'read', types: ['Task', 'Bug'] });
    assert.deepEqual(await settle(host), [`ASSIGNED ${WHICH} to MonaLisa`, `TYPED ${WHICH} as Task`]);
    assert.deepEqual(host.calls, [
      { kind: 'assign', target: TARGET, logins: ['MonaLisa'] },
      { kind: 'type', target: TARGET, type: 'Task' },
    ]);
  });

  it('assigns the login the sync runs as when the owner maps to none, and a bug its bug type through a whole fields read', async () => {
    const host = new FakeIssueHost().hasFields(FIELDS);
    assert.deepEqual(await settle(host, testTask({ owner: 'beta', status: 'in-progress', type: 'bug' })), [`ASSIGNED ${WHICH} to ${FAKE_VIEWER}`, `TYPED ${WHICH} as Bug`]);
  });

  it('leaves an open task no session scheduled unassigned, open to anyone, as the status push does', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual(await settle(host, testTask({ status: 'open', due: null })), []);
    assert.deepEqual(host.calls, []);
  });

  it('gives a design issue to the design assignees, never its session', async () => {
    const host = new FakeIssueHost().hasFields(FIELDS);
    assert.deepEqual(await settle(host, STARTED, ['design']), [`ASSIGNED ${WHICH} to Octocat`, `TYPED ${WHICH} as Design`]);
  });

  it('types nothing while the field push is off, for a tracker with no fields, or a repository with none of the types', async () => {
    const off = new FakeIssueHost().hasFields(FIELDS);
    await settle(off, STARTED, [], { ...SETUP, fields: { ...DEFAULT_ISSUE_FIELDS, push: false } });
    assert.deepEqual(off.calls.map((call) => call.kind), ['assign']);
    assert.deepEqual(await settle(new FakeIssueHost()), [`ASSIGNED ${WHICH} to MonaLisa`]);
    const none = new FakeIssueHost().hasFields(FIELDS, undefined, { kind: 'read', types: ['Epic'] });
    assert.deepEqual((await settle(none)).slice(1), ['NOTE acme/web: acme/web has none of the issue types Task for a task, so its issues keep their type']);
  });

  it('says each failure in one line and stops nothing, as the pushes set it later', async () => {
    const host = new FakeIssueHost().failsAssign('HTTP 502').hasFields(FIELDS, { kind: 'failed', reason: 'HTTP 403' });
    assert.deepEqual(await settle(host), [`UNASSIGNED ${WHICH}: HTTP 502; the status push assigns it later`, `UNTYPED ${WHICH}: HTTP 403; the field push types it later`]);
    const unread = new FakeIssueHost().hasFields(FIELDS, undefined, { kind: 'failed', reason: 'gh timed out' });
    assert.deepEqual((await settle(unread)).at(-1), `UNTYPED ${WHICH}: gh timed out; the field push types it later`);
  });

  it('passes over a login the repository may not assign for the next in line', async () => {
    const host = new FakeIssueHost().cannotAssign('MonaLisa');
    const said = await settle(host);
    assert.equal(said.at(-1), `ASSIGNED ${WHICH} to ${FAKE_VIEWER}`);
    assert.ok(said[0]?.startsWith('UNASSIGNED acme/web: MonaLisa may not be assigned there'));
  });
});
