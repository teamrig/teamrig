import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Task } from '../register/fold.ts';
import { GITHUB_SOURCE } from '../register/model.ts';
import { testConfig } from '../testing/config.ts';
import { testHostIssue } from '../testing/host-issue.ts';
import { testTask } from '../testing/task.ts';
import { GITHUB_TRACKER, importRules, type ImportRules } from './map.ts';
import { planSync } from './plan.ts';
import { historyOnce, syncHolders, type HistoryTasks } from './retired.ts';

const RULES: ImportRules = importRules(testConfig({ github: { repos: ['acme/web'] } }));

/** The task the GitHub import added for acme/web issue `number`. */
function imported(id: string, number: number, overrides: Partial<Task> = {}): Task {
  return testTask({ id, title: `Issue ${number}`, owner: 'lead', source: 'github', ref: `gh:acme/web#${number}`, ...overrides });
}

/** A history holding `tasks`, and how many times it was read. */
function historyOf(tasks: readonly Task[]): { readonly read: HistoryTasks; readonly reads: () => number } {
  let reads = 0;
  return {
    read: () => {
      reads += 1;
      return Promise.resolve(tasks);
    },
    reads: () => reads,
  };
}

/** The adds a sync planned with `holders` would write for `issues`: each ref, with the note its task is written with. */
function adds(issues: Parameters<typeof planSync>[0], holders: Awaited<ReturnType<typeof syncHolders>>): [string, string | undefined][] {
  return planSync(issues, holders.imported, RULES, GITHUB_TRACKER, holders.linked, holders.archived).steps.flatMap((step) => (step.kind === 'add' ? [[step.ref, step.input.note]] : []));
}

/** The refs a sync planned with `holders` would add for `issues`. */
function addedRefs(issues: Parameters<typeof planSync>[0], holders: Awaited<ReturnType<typeof syncHolders>>): string[] {
  return adds(issues, holders).map(([ref]) => ref);
}

/** testTask's last change is 2030-01-07 09:00 UTC; an issue the tracker changed an hour after it. */
const CHANGED_AFTER = '2030-01-07T10:00:00Z';

describe('syncHolders', () => {
  it('reads no history when the working set holds every open issue', async () => {
    const history = historyOf([]);
    const holders = await syncHolders([testHostIssue(7)], [imported('T1', 7)], GITHUB_SOURCE, RULES, GITHUB_TRACKER, history.read);
    assert.equal(history.reads(), 0);
    assert.deepEqual(addedRefs([testHostIssue(7)], holders), []);
  });

  it('adds no task for an open issue whose import a compaction retired, unchanged since its last change (T6771)', async () => {
    const retired = imported('T1', 7, { status: 'done' });
    const history = historyOf([retired]);
    const holders = await syncHolders([testHostIssue(7)], [], GITHUB_SOURCE, RULES, GITHUB_TRACKER, history.read);
    assert.deepEqual(addedRefs([testHostIssue(7)], holders), []);
    assert.equal(history.reads(), 1);
  });

  it("adds no task for an open issue a retired team task linked, and still adds an issue no task ever held", async () => {
    const linked = testTask({ id: 'T1', status: 'dropped', ref: 'gh:acme/web#7' });
    const history = historyOf([linked]);
    const issues = [testHostIssue(7), testHostIssue(8)];
    const holders = await syncHolders(issues, [], GITHUB_SOURCE, RULES, GITHUB_TRACKER, history.read);
    assert.deepEqual(addedRefs(issues, holders), ['gh:acme/web#8']);
  });

  it('adds a task again, naming the archived one, for an issue the tracker changed after its last change (T6771)', async () => {
    const issues = [testHostIssue(7, { updatedAt: CHANGED_AFTER }), testHostIssue(8, { updatedAt: CHANGED_AFTER })];
    const history = historyOf([imported('T1', 7, { status: 'done' }), testTask({ id: 'T2', status: 'dropped', ref: 'gh:acme/web#8' })]);
    const holders = await syncHolders(issues, [], GITHUB_SOURCE, RULES, GITHUB_TRACKER, history.read);
    assert.deepEqual(adds(issues, holders), [
      ['gh:acme/web#7', 'follows T1, archived done: the issue changed on GitHub after that task\'s last change'],
      ['gh:acme/web#8', 'follows T2, archived dropped: the issue changed on GitHub after that task\'s last change'],
    ]);
  });

  it('judges an issue by the holder changed last when an import and a team link both held it (T6771)', async () => {
    const issues = [testHostIssue(7, { updatedAt: CHANGED_AFTER })];
    const history = historyOf([imported('T1', 7, { status: 'dropped' }), testTask({ id: 'T2', status: 'done', ref: 'gh:acme/web#7', updatedAt: '2030-01-08T00:00:00.000Z' })]);
    const holders = await syncHolders(issues, [], GITHUB_SOURCE, RULES, GITHUB_TRACKER, history.read);
    assert.deepEqual(adds(issues, holders), []);
    assert.equal(holders.archived.get('gh:acme/web#7')?.id, 'T2');
  });
});

describe('historyOnce', () => {
  it('reads the history once however many places ask', async () => {
    const history = historyOf([imported('T1', 7)]);
    const once = historyOnce(history.read);
    assert.deepEqual(await once(), await once());
    assert.equal(history.reads(), 1);
  });
});
