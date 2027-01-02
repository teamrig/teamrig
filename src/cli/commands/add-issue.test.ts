import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ISSUE_FIELDS } from '../../config/defaults.ts';
import type { AtCreateSetup } from '../../issues/at-create.ts';
import { sessionLogins } from '../../issues/status-push.ts';
import type { TaskFields } from '../../register/events.ts';
import type { AddInput, Verdict } from '../../register/policy.ts';
import { FakeIssueHost } from '../../testing/fake-issue-host.ts';
import { draftOf, type WrittenDraft } from '../../testing/open-post-gate.ts';
import { testTask } from '../../testing/task.ts';
import { EXIT, RefusedError } from '../runtime.ts';
import { addWithIssue, type IssueAddRegister, type IssueAddWrite, type TrackerOff } from './add-issue.ts';

const INPUT: AddInput = { title: 'Private health check', description: 'private what and why', owner: 'alpha', source: 'lead', priority: 2 };
const DRAFT: WrittenDraft = { repo: 'acme/web', title: 'Add a health check', body: 'A probe the load balancer reads.', labels: [] };
const SETUP: AtCreateSetup = { assignees: { logins: sessionLogins({ MonaLisa: 'alpha' }), design: [] }, fields: { ...DEFAULT_ISSUE_FIELDS, push: true } };
const WRITTEN: Verdict<IssueAddWrite> = { ok: true, value: { task: testTask({ status: 'in-progress', owner: 'alpha' }) } };

/** A register that judges and writes as a test sets, and keeps each add it was asked for. */
class FakeAddRegister implements IssueAddRegister<IssueAddWrite> {
  readonly adds: AddInput[] = [];
  private readonly judged: Verdict<TaskFields>;
  private readonly written: Verdict<IssueAddWrite>;

  constructor(judged: Verdict<TaskFields> = { ok: true, value: testTask() }, written: Verdict<IssueAddWrite> = { ok: false, error: 'T1 already tracks this (open, owner alpha)' }) {
    this.judged = judged;
    this.written = written;
  }

  judgeAdd(): Promise<Verdict<TaskFields>> {
    return Promise.resolve(this.judged);
  }

  add(_caller: string, input: AddInput): Promise<Verdict<IssueAddWrite>> {
    this.adds.push(input);
    return Promise.resolve(this.written);
  }
}

async function run(register: FakeAddRegister, host: FakeIssueHost | TrackerOff): Promise<{ end: Awaited<ReturnType<typeof addWithIssue>>; said: string[] }> {
  const said: string[] = [];
  const end = await addWithIssue((line) => said.push(line), register, host, 'lead', INPUT, draftOf(DRAFT), SETUP);
  return { end, said };
}

describe('addWithIssue', () => {
  it('refuses an add the register would refuse, opening nothing', async () => {
    const register = new FakeAddRegister({ ok: false, error: 'priority p9 is out of range' });
    const host = new FakeIssueHost();
    await assert.rejects(run(register, host), (error: unknown) => error instanceof RefusedError && /priority p9/u.test(error.message));
    assert.deepEqual([host.calls, register.adds], [[], []]);
  });

  it('refuses with GitHub off on the machine, naming the variable that turns it off, writing nothing and saying how to go on', async () => {
    for (const offBy of ['TEAMRIG_GITHUB', 'TEAMRIG_CONNECTOR_GITHUB']) {
      const register = new FakeAddRegister();
      await assert.rejects(
        run(register, { offBy }),
        (error: unknown) => error instanceof RefusedError && error.message.startsWith(`${offBy}=off turns GitHub off`) && /nothing is written: turn GitHub on, or add the task with --local <reason>$/u.test(error.message),
      );
      assert.deepEqual(register.adds, []);
    }
  });

  it('writes nothing when GitHub cannot be reached', async () => {
    const register = new FakeAddRegister();
    const host = new FakeIssueHost().unreachable('no token saved for acme');
    const { end, said } = await run(register, host);
    assert.deepEqual(end, { kind: 'stopped', code: EXIT.failed });
    assert.deepEqual(said, ["FAILED the new task's issue: no token saved for acme; nothing is written"]);
    assert.deepEqual([host.calls, register.adds], [[], []]);
  });

  it('writes nothing when the issue fails to open', async () => {
    const register = new FakeAddRegister();
    const host = new FakeIssueHost().failsOpen('HTTP 502');
    const { end, said } = await run(register, host);
    assert.deepEqual(end, { kind: 'stopped', code: EXIT.failed });
    assert.deepEqual(said, ["FAILED the new task's issue: HTTP 502; nothing is written"]);
    assert.deepEqual(register.adds, []);
  });

  it('writes the task with its ref pointing at the issue just opened', async () => {
    const register = new FakeAddRegister();
    const host = new FakeIssueHost();
    const { end } = await run(register, host);
    assert.equal(end.kind === 'written' ? end.ref : end.kind, 'gh:acme/web#1');
    assert.deepEqual(register.adds, [{ ...INPUT, ref: 'gh:acme/web#1' }]);
  });

  it('closes the issue as not planned when the write is refused after it opened', async () => {
    const register = new FakeAddRegister();
    const host = new FakeIssueHost();
    const { end, said } = await run(register, host);
    assert.equal(end.kind === 'written' && !end.verdict.ok ? end.verdict.error : 'written', 'T1 already tracks this (open, owner alpha)');
    assert.deepEqual(host.calls.at(-1), { kind: 'close', target: { repo: 'acme/web', number: 1 }, reason: 'not-planned' });
    assert.deepEqual(said, ['CLOSED gh:acme/web#1 as not planned: the task it opened for was refused']);
    assert.ok(host.calls.every((call) => call.kind !== 'assign' && call.kind !== 'type'));
  });

  it('assigns and types the issue just opened once its task is written, as the pushes would (T3349)', async () => {
    const register = new FakeAddRegister(undefined, WRITTEN);
    const host = new FakeIssueHost().hasFields({ kind: 'read', fields: [], types: ['Task'], issues: [], notes: [] }, undefined, { kind: 'read', types: ['Task'] });
    const { said } = await run(register, host);
    assert.deepEqual(said, ['ASSIGNED T1 gh:acme/web#1 to MonaLisa', 'TYPED T1 gh:acme/web#1 as Task']);
    assert.deepEqual(host.calls.slice(-2), [
      { kind: 'assign', target: { repo: 'acme/web', number: 1 }, logins: ['MonaLisa'] },
      { kind: 'type', target: { repo: 'acme/web', number: 1 }, type: 'Task' },
    ]);
  });

  it('says to close the issue by hand when that close fails too', async () => {
    const register = new FakeAddRegister();
    const host = new FakeIssueHost().failsClose('HTTP 403');
    const { said } = await run(register, host);
    assert.deepEqual(said, ['FAILED to close gh:acme/web#1: HTTP 403; close it by hand, the task it opened for was refused']);
  });
});
