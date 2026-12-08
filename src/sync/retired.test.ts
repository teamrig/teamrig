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

/** The refs a sync planned with `holders` would add for `issues`. */
function addedRefs(issues: Parameters<typeof planSync>[0], holders: Awaited<ReturnType<typeof syncHolders>>): string[] {
  return planSync(issues, holders.imported, RULES, GITHUB_TRACKER, holders.linked).steps.flatMap((step) => (step.kind === 'add' ? [step.ref] : []));
}

describe('syncHolders', () => {
  it('reads no history when the working set holds every open issue', async () => {
    const history = historyOf([]);
    const holders = await syncHolders([testHostIssue(7)], [imported('T1', 7)], GITHUB_SOURCE, RULES, GITHUB_TRACKER, history.read);
    assert.equal(history.reads(), 0);
    assert.deepEqual(addedRefs([testHostIssue(7)], holders), []);
  });

  it('adds no task for an open issue whose import a compaction retired (T6771)', async () => {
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

});

describe('historyOnce', () => {
  it('reads the history once however many places ask', async () => {
    const history = historyOf([imported('T1', 7)]);
    const once = historyOnce(history.read);
    assert.deepEqual(await once(), await once());
    assert.equal(history.reads(), 1);
  });
});
