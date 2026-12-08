import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostWorkflowRun } from '../issues/host.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { failedRunPage, keptWatches, parseWatches, readWatchedRuns, runNewsLine, runVerdict, watchesRecord, watchStep, type WorkflowWatch } from './failed-runs.ts';

const WORKFLOW = 'acme/web/release.yml';
const SHA = '0123456789abcdef0123456789abcdef01234567';

function ran(id: number, conclusion: string): HostWorkflowRun {
  return { kind: 'run', id, conclusion, url: `https://github.com/acme/web/actions/runs/${id}`, sha: SHA };
}

describe('runVerdict', () => {
  it('fails a run that failed, ran out of time or never started, passes one that did its job or had none', () => {
    assert.deepEqual(['failure', 'timed_out', 'startup_failure'].map(runVerdict), ['failed', 'failed', 'failed']);
    assert.deepEqual(['success', 'neutral', 'skipped'].map(runVerdict), ['passed', 'passed', 'passed']);
  });

  it('says nothing of a cancelled run, one waiting on a human, or a conclusion it does not know', () => {
    assert.deepEqual(['cancelled', 'action_required', 'stale', 'new_word'].map(runVerdict), ['unknown', 'unknown', 'unknown', 'unknown']);
  });
});

describe('watchStep', () => {
  it('tells a failure the first time a workflow is read, and keeps it', () => {
    const step = watchStep(WORKFLOW, undefined, ran(9, 'failure'));
    assert.deepEqual(step.watch, { id: 9, failed: true });
    assert.deepEqual(step.news, { kind: 'failed', workflow: WORKFLOW, id: 9, conclusion: 'failure', url: 'https://github.com/acme/web/actions/runs/9', sha: SHA });
  });

  it('tells nothing of a first read that passed', () => {
    assert.deepEqual(watchStep(WORKFLOW, undefined, ran(9, 'success')), { watch: { id: 9, failed: false }, news: undefined });
  });

  it('tells a failure after a pass, and a pass after a failure, once each', () => {
    const failed = watchStep(WORKFLOW, { id: 8, failed: false }, ran(9, 'timed_out'));
    assert.equal(failed.news?.kind, 'failed');
    const passed = watchStep(WORKFLOW, failed.watch, ran(10, 'success'));
    assert.equal(passed.news?.kind, 'passed');
    assert.deepEqual(passed.watch, { id: 10, failed: false });
  });

  it('tells nothing while a workflow keeps failing or keeps passing, a new run or the same one', () => {
    assert.deepEqual(watchStep(WORKFLOW, { id: 9, failed: true }, ran(10, 'failure')), { watch: { id: 10, failed: true }, news: undefined });
    assert.deepEqual(watchStep(WORKFLOW, { id: 9, failed: true }, ran(9, 'failure')), { watch: { id: 9, failed: true }, news: undefined });
    assert.deepEqual(watchStep(WORKFLOW, { id: 9, failed: false }, ran(10, 'skipped')), { watch: { id: 10, failed: false }, news: undefined });
  });

  it('keeps what was known on a cancelled run, no run, a missing workflow or a failed read', () => {
    const before: WorkflowWatch = { id: 9, failed: true };
    const reads: HostWorkflowRun[] = [ran(10, 'cancelled'), { kind: 'none' }, { kind: 'missing' }, { kind: 'failed', reason: 'gh failed' }];
    for (const read of reads) {
      assert.deepEqual(watchStep(WORKFLOW, before, read), { watch: before, news: undefined }, read.kind);
    }
    assert.deepEqual(watchStep(WORKFLOW, undefined, { kind: 'none' }), { watch: undefined, news: undefined });
  });
});

describe('the lines of a change', () => {
  it('asks the sessions told to read a failure and fix it or hand it on, and pages the owner its workflow and run', () => {
    const news = watchStep(WORKFLOW, undefined, ran(9, 'failure')).news;
    assert.ok(news !== undefined);
    assert.equal(runNewsLine(news), `GitHub workflow ${WORKFLOW} failed on its default branch (failure, commit 0123456789): read the run, then fix it or hand it on: https://github.com/acme/web/actions/runs/9`);
    assert.equal(failedRunPage(news), `teamrig: GitHub workflow ${WORKFLOW} failed on its default branch (failure): https://github.com/acme/web/actions/runs/9`);
  });

  it('says a pass after a failure in a quiet line', () => {
    const news = watchStep(WORKFLOW, { id: 9, failed: true }, ran(10, 'success')).news;
    assert.ok(news !== undefined);
    assert.equal(runNewsLine(news), `GitHub workflow ${WORKFLOW} passes again on its default branch (commit 0123456789): https://github.com/acme/web/actions/runs/10`);
  });
});

describe('the stored watches', () => {
  it('keep only the workflows still watched', () => {
    const watches = new Map([[WORKFLOW, { id: 9, failed: true }], ['acme/web/old.yml', { id: 3, failed: false }]]);
    assert.deepEqual([...keptWatches(watches, [WORKFLOW])], [[WORKFLOW, { id: 9, failed: true }]]);
  });

  it('read back as written, and as none when the file holds none', () => {
    const watches = new Map([[WORKFLOW, { id: 9, failed: true }]]);
    assert.deepEqual(parseWatches(JSON.parse(JSON.stringify(watchesRecord(watches)))), watches);
    assert.deepEqual(parseWatches(undefined), new Map());
  });

  it('read as damaged when any entry is not an id and a flag', () => {
    for (const value of [[], 'x', { [WORKFLOW]: 1 }, { [WORKFLOW]: { id: 0, failed: true } }, { [WORKFLOW]: { id: 1.5, failed: true } }, { [WORKFLOW]: { id: 9, failed: 'yes' } }]) {
      assert.equal(parseWatches(value), undefined, JSON.stringify(value));
    }
  });
});

describe('readWatchedRuns', () => {
  const OTHER = 'acme/api/ci.yml';

  it('reads each watched workflow, steps its watch and gives the turns, forgetting one taken off the list', async () => {
    const host = new FakeIssueHost().ranWorkflow(WORKFLOW, ran(9, 'failure')).ranWorkflow(OTHER, ran(4, 'success'));
    const reader = host.workflowRuns;
    assert.ok(reader !== undefined);
    const before = new Map<string, WorkflowWatch>([[OTHER, { id: 3, failed: true }], ['acme/old/gone.yml', { id: 1, failed: true }]]);
    const read = await readWatchedRuns(reader, [WORKFLOW, OTHER], before);
    assert.deepEqual(read.runs, new Map([[OTHER, { id: 4, failed: false }], [WORKFLOW, { id: 9, failed: true }]]));
    assert.deepEqual(read.news.map((news) => [news.workflow, news.kind]), [[WORKFLOW, 'failed'], [OTHER, 'passed']]);
    assert.deepEqual(read.failures, []);
    assert.deepEqual(host.runReads, [WORKFLOW, OTHER]);
  });

  it('keeps the watch of a workflow GitHub does not show or whose read failed, and names each as a failure', async () => {
    const host = new FakeIssueHost().ranWorkflow(WORKFLOW, { kind: 'missing' }).ranWorkflow(OTHER, { kind: 'failed', reason: 'HTTP 502' });
    const reader = host.workflowRuns;
    assert.ok(reader !== undefined);
    const before = new Map<string, WorkflowWatch>([[WORKFLOW, { id: 9, failed: true }], [OTHER, { id: 4, failed: false }]]);
    const read = await readWatchedRuns(reader, [WORKFLOW, OTHER], before);
    assert.deepEqual(read.runs, before);
    assert.deepEqual(read.news, []);
    assert.deepEqual(read.failures, [
      { repo: WORKFLOW, reason: 'workflow runs: GitHub shows no such workflow (renamed, removed, or the token cannot read Actions)' },
      { repo: OTHER, reason: 'workflow runs: HTTP 502' },
    ]);
  });

  it('reads no workflow for a ref that is not one, and names it as a failure', async () => {
    const host = new FakeIssueHost().ranWorkflow(WORKFLOW, ran(9, 'success'));
    const reader = host.workflowRuns;
    assert.ok(reader !== undefined);
    const read = await readWatchedRuns(reader, ['acme/web'], new Map());
    assert.deepEqual(read.failures, [{ repo: 'acme/web', reason: 'workflow runs: not an owner/name/file.yml ref' }]);
    assert.deepEqual(host.runReads, []);
  });
});
