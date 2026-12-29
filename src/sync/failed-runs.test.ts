import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostWorkflowRun } from '../issues/host.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { failedRunPage, isUrgent, keptWatches, parseWatches, readWatchedRuns, runNewsLine, runVerdict, unpagedRunLine, untoldRuns, watchesRecord, watchStep, type StaleCheck, type WorkflowWatch } from './failed-runs.ts';

const WORKFLOW = 'acme/web/release.yml';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const NOW = Date.parse('2030-01-08T12:00:00Z');
const HOUR = 3_600_000;

/** No stale hours: the workflow never goes stale. */
const NO_AGE: StaleCheck = { hours: undefined, now: NOW };

/** Six stale hours, as the security review picked for the npm watch. */
const SIX_HOURS: StaleCheck = { hours: 6, now: NOW };

function ran(id: number, conclusion: string, endedAt?: string): HostWorkflowRun {
  const run = { kind: 'run', id, conclusion, url: `https://github.com/acme/web/actions/runs/${id}`, sha: SHA } as const;
  return endedAt === undefined ? run : { ...run, endedAt };
}

/** An ISO time `hours` before NOW, in whole seconds as GitHub prints it. */
function hoursAgo(hours: number): string {
  return new Date(NOW - hours * HOUR).toISOString().replace(/\.\d{3}Z$/u, 'Z');
}

describe('runVerdict', () => {
  it('fails a run that failed, ran out of time, never started or was cancelled, passes one that did its job or had none', () => {
    assert.deepEqual(['failure', 'timed_out', 'startup_failure', 'cancelled'].map(runVerdict), ['failed', 'failed', 'failed', 'failed']);
    assert.deepEqual(['success', 'neutral', 'skipped'].map(runVerdict), ['passed', 'passed', 'passed']);
  });

  it('says nothing of a run waiting on a human, or a conclusion it does not know', () => {
    assert.deepEqual(['action_required', 'stale', 'new_word'].map(runVerdict), ['unknown', 'unknown', 'unknown']);
  });
});

describe('watchStep', () => {
  it('tells a failure the first time a workflow is read, and keeps it', () => {
    const step = watchStep(WORKFLOW, undefined, ran(9, 'failure'), NO_AGE);
    assert.deepEqual(step.watch, { id: 9, failed: true, stale: false });
    assert.deepEqual(step.news, [{ kind: 'failed', workflow: WORKFLOW, id: 9, conclusion: 'failure', url: 'https://github.com/acme/web/actions/runs/9', sha: SHA }]);
  });

  it('tells nothing of a first read that passed', () => {
    assert.deepEqual(watchStep(WORKFLOW, undefined, ran(9, 'success'), NO_AGE), { watch: { id: 9, failed: false, stale: false }, news: [] });
  });

  it('tells a failure after a pass, and a pass after a failure, once each', () => {
    const failed = watchStep(WORKFLOW, { id: 8, failed: false, stale: false }, ran(9, 'timed_out'), NO_AGE);
    assert.deepEqual(failed.news.map((news) => news.kind), ['failed']);
    const passed = watchStep(WORKFLOW, failed.watch, ran(10, 'success'), NO_AGE);
    assert.deepEqual(passed.news.map((news) => news.kind), ['passed']);
    assert.deepEqual(passed.watch, { id: 10, failed: false, stale: false });
  });

  it('tells a cancelled run as a failure (T6803 D3)', () => {
    const step = watchStep(WORKFLOW, { id: 8, failed: false, stale: false }, ran(9, 'cancelled'), NO_AGE);
    assert.deepEqual(step.news.map((news) => [news.kind, news.conclusion]), [['failed', 'cancelled']]);
    assert.deepEqual(step.watch, { id: 9, failed: true, stale: false });
  });

  it('tells nothing while a workflow keeps failing or keeps passing, a new run or the same one', () => {
    assert.deepEqual(watchStep(WORKFLOW, { id: 9, failed: true, stale: false }, ran(10, 'failure'), NO_AGE), { watch: { id: 10, failed: true, stale: false }, news: [] });
    assert.deepEqual(watchStep(WORKFLOW, { id: 9, failed: true, stale: false }, ran(9, 'failure'), NO_AGE), { watch: { id: 9, failed: true, stale: false }, news: [] });
    assert.deepEqual(watchStep(WORKFLOW, { id: 9, failed: false, stale: false }, ran(10, 'skipped'), NO_AGE), { watch: { id: 10, failed: false, stale: false }, news: [] });
  });

  it('keeps what was known on a run waiting on a human, no run, a missing workflow or a failed read', () => {
    const before: WorkflowWatch = { id: 9, failed: true, stale: false };
    const reads: HostWorkflowRun[] = [ran(10, 'action_required'), { kind: 'none' }, { kind: 'missing' }, { kind: 'failed', reason: 'gh failed' }];
    for (const read of reads) {
      assert.deepEqual(watchStep(WORKFLOW, before, read, NO_AGE), { watch: before, news: [] }, read.kind);
    }
    assert.deepEqual(watchStep(WORKFLOW, undefined, { kind: 'none' }, SIX_HOURS), { watch: undefined, news: [] });
  });
});

describe('watchStep, the stale watch (T6803 D3)', () => {
  const PASSING: WorkflowWatch = { id: 9, failed: false, stale: false };

  it('tells a passing workflow whose newest run ended past its hours as stale once, then fresh once a run is within them', () => {
    const stale = watchStep(WORKFLOW, PASSING, ran(9, 'success', hoursAgo(7)), SIX_HOURS);
    assert.deepEqual(stale.news, [{ kind: 'stale', workflow: WORKFLOW, id: 9, conclusion: 'success', url: 'https://github.com/acme/web/actions/runs/9', sha: SHA, endedAt: hoursAgo(7), hours: 6 }]);
    assert.deepEqual(stale.watch, { id: 9, failed: false, stale: true });
    const still = watchStep(WORKFLOW, stale.watch, ran(9, 'success', hoursAgo(9)), SIX_HOURS);
    assert.deepEqual(still, { watch: { id: 9, failed: false, stale: true }, news: [] }, 'a workflow that stays stale is told once');
    const fresh = watchStep(WORKFLOW, still.watch, ran(10, 'success', hoursAgo(1)), SIX_HOURS);
    assert.deepEqual(fresh.news.map((news) => news.kind), ['fresh']);
    assert.deepEqual(fresh.watch, { id: 10, failed: false, stale: false });
  });

  it('keeps a run within its hours fresh, and the hour mark itself too', () => {
    assert.deepEqual(watchStep(WORKFLOW, PASSING, ran(9, 'success', hoursAgo(6)), SIX_HOURS).news, []);
  });

  it('never tells stale a workflow without hours, or a run its code host gives no end time', () => {
    assert.deepEqual(watchStep(WORKFLOW, PASSING, ran(9, 'success', hoursAgo(700)), NO_AGE), { watch: PASSING, news: [] });
    assert.deepEqual(watchStep(WORKFLOW, PASSING, ran(9, 'success'), SIX_HOURS), { watch: PASSING, news: [] });
  });

  it('tells a failure, not staleness, for an old failed run, and no fresh line when a stale workflow then fails', () => {
    const failed = watchStep(WORKFLOW, PASSING, ran(10, 'failure', hoursAgo(20)), SIX_HOURS);
    assert.deepEqual(failed.news.map((news) => news.kind), ['failed']);
    assert.deepEqual(failed.watch, { id: 10, failed: true, stale: false });
    const afterStale = watchStep(WORKFLOW, { id: 9, failed: false, stale: true }, ran(10, 'failure', hoursAgo(1)), SIX_HOURS);
    assert.deepEqual(afterStale.news.map((news) => news.kind), ['failed']);
  });

  it('judges the age of a run waiting on a human, keeping the verdict known, and starts a watch from a first such read', () => {
    const step = watchStep(WORKFLOW, PASSING, ran(10, 'action_required', hoursAgo(8)), SIX_HOURS);
    assert.deepEqual(step.news.map((news) => news.kind), ['stale']);
    assert.deepEqual(step.watch, { id: 9, failed: false, stale: true });
    const first = watchStep(WORKFLOW, undefined, ran(10, 'action_required', hoursAgo(8)), SIX_HOURS);
    assert.deepEqual(first.watch, { id: 10, failed: false, stale: true }, 'kept, so the next sync does not tell it again');
  });
});

describe('untoldRuns', () => {
  const PASSING: WorkflowWatch = { id: 9, failed: false, stale: false };
  const turns = [
    { from: PASSING, read: ran(10, 'failure'), kind: 'failed' },
    { from: { ...PASSING, failed: true }, read: ran(10, 'success'), kind: 'passed' },
    { from: PASSING, read: ran(9, 'success', hoursAgo(7)), kind: 'stale' },
    { from: { ...PASSING, stale: true }, read: ran(10, 'success', hoursAgo(1)), kind: 'fresh' },
  ];

  for (const { from, read, kind } of turns) {
    it(`keeps a ${kind} turn while the state is the one it was made from or holds no watch, and drops it once another sync told it`, () => {
      const { news, watch } = watchStep(WORKFLOW, from, read, SIX_HOURS);
      assert.deepEqual(news.map((turn) => turn.kind), [kind]);
      assert.ok(watch !== undefined);
      assert.deepEqual(untoldRuns(news, new Map([[WORKFLOW, from]])), news);
      assert.deepEqual(untoldRuns(news, new Map()), news);
      assert.deepEqual(untoldRuns(news, new Map([[WORKFLOW, watch]])), []);
    });
  }
});

describe('the lines of a change', () => {
  it('asks the sessions told to read a failure and fix it or hand it on, and pages the owner its workflow and run', () => {
    const [news] = watchStep(WORKFLOW, undefined, ran(9, 'failure'), NO_AGE).news;
    assert.ok(news !== undefined && isUrgent(news));
    assert.equal(runNewsLine(news), `Workflow ${WORKFLOW} failed on its default branch (failure, commit 0123456789): read the run, then fix it or hand it on: https://github.com/acme/web/actions/runs/9`);
    assert.equal(failedRunPage(news), `teamrig: workflow ${WORKFLOW} failed on its default branch (failure): https://github.com/acme/web/actions/runs/9`);
    assert.equal(unpagedRunLine(news, 'no hook'), `Workflow ${WORKFLOW} failed on its default branch, but the owner was not paged: no hook`);
  });

  it('says a pass after a failure in a quiet line', () => {
    const [news] = watchStep(WORKFLOW, { id: 9, failed: true, stale: false }, ran(10, 'success'), NO_AGE).news;
    assert.ok(news !== undefined && !isUrgent(news));
    assert.equal(runNewsLine(news), `Workflow ${WORKFLOW} passes again on its default branch (commit 0123456789): https://github.com/acme/web/actions/runs/10`);
  });

  it('asks the sessions told to read a stale workflow, pages the owner its hours, and says a run again quietly', () => {
    const [stale] = watchStep(WORKFLOW, { id: 9, failed: false, stale: false }, ran(9, 'success', '2030-01-08T03:00:00Z'), SIX_HOURS).news;
    assert.ok(stale !== undefined && isUrgent(stale));
    assert.equal(
      runNewsLine(stale),
      `Workflow ${WORKFLOW} has had no finished run on its default branch for over 6 h (the newest ended 2030-01-08T03:00:00Z): its schedule may have stopped or the workflow been disabled; read it, then fix it or hand it on: https://github.com/acme/web/actions/runs/9`,
    );
    assert.equal(failedRunPage(stale), `teamrig: workflow ${WORKFLOW} has had no finished run on its default branch for over 6 h: https://github.com/acme/web/actions/runs/9`);
    assert.equal(unpagedRunLine(stale, 'no hook'), `Workflow ${WORKFLOW} has had no finished run on its default branch for over 6 h, but the owner was not paged: no hook`);
    const [fresh] = watchStep(WORKFLOW, { id: 9, failed: false, stale: true }, ran(10, 'success', hoursAgo(1)), SIX_HOURS).news;
    assert.ok(fresh !== undefined && !isUrgent(fresh));
    assert.equal(runNewsLine(fresh), `Workflow ${WORKFLOW} ran again on its default branch within 6 h (commit 0123456789): https://github.com/acme/web/actions/runs/10`);
  });
});

describe('the stored watches', () => {
  it('keep only the workflows still watched', () => {
    const watches = new Map([[WORKFLOW, { id: 9, failed: true, stale: false }], ['acme/web/old.yml', { id: 3, failed: false, stale: false }]]);
    assert.deepEqual([...keptWatches(watches, [WORKFLOW])], [[WORKFLOW, { id: 9, failed: true, stale: false }]]);
  });

  it('read back as written, and as none when the file holds none', () => {
    const watches = new Map([[WORKFLOW, { id: 9, failed: true, stale: false }], ['acme/web/nightly.yml', { id: 4, failed: false, stale: true }]]);
    assert.deepEqual(parseWatches(JSON.parse(JSON.stringify(watchesRecord(watches)))), watches);
    assert.deepEqual(parseWatches(undefined), new Map());
  });

  it('read as damaged when any entry is not an id and both flags', () => {
    for (const value of [[], 'x', { [WORKFLOW]: 1 }, { [WORKFLOW]: { id: 0, failed: true, stale: false } }, { [WORKFLOW]: { id: 1.5, failed: true, stale: false } }, { [WORKFLOW]: { id: 9, failed: 'yes', stale: false } }, { [WORKFLOW]: { id: 9, failed: true } }, { [WORKFLOW]: { id: 9, failed: true, stale: 'yes' } }]) {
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
    const before = new Map<string, WorkflowWatch>([[OTHER, { id: 3, failed: true, stale: false }], ['acme/old/gone.yml', { id: 1, failed: true, stale: false }]]);
    const read = await readWatchedRuns(reader, { workflows: [WORKFLOW, OTHER], staleHours: {} }, before, NOW);
    assert.deepEqual(read.runs, new Map([[OTHER, { id: 4, failed: false, stale: false }], [WORKFLOW, { id: 9, failed: true, stale: false }]]));
    assert.deepEqual(read.news.map((news) => [news.workflow, news.kind]), [[WORKFLOW, 'failed'], [OTHER, 'passed']]);
    assert.deepEqual(read.failures, []);
    assert.deepEqual(host.runReads, [WORKFLOW, OTHER]);
  });

  it("judges only the workflows named in staleHours, each by its own hours", async () => {
    const host = new FakeIssueHost().ranWorkflow(WORKFLOW, ran(9, 'success', hoursAgo(10))).ranWorkflow(OTHER, ran(4, 'success', hoursAgo(10)));
    const reader = host.workflowRuns;
    assert.ok(reader !== undefined);
    const read = await readWatchedRuns(reader, { workflows: [WORKFLOW, OTHER], staleHours: { [WORKFLOW]: 6 } }, new Map(), NOW);
    assert.deepEqual(read.news.map((news) => [news.workflow, news.kind]), [[WORKFLOW, 'stale']]);
    assert.deepEqual(read.runs.get(OTHER), { id: 4, failed: false, stale: false });
  });

  it('keeps the watch of a workflow GitHub does not show or whose read failed, and names each as a failure', async () => {
    const host = new FakeIssueHost().ranWorkflow(WORKFLOW, { kind: 'missing' }).ranWorkflow(OTHER, { kind: 'failed', reason: 'HTTP 502' });
    const reader = host.workflowRuns;
    assert.ok(reader !== undefined);
    const before = new Map<string, WorkflowWatch>([[WORKFLOW, { id: 9, failed: true, stale: false }], [OTHER, { id: 4, failed: false, stale: true }]]);
    const read = await readWatchedRuns(reader, { workflows: [WORKFLOW, OTHER], staleHours: { [OTHER]: 6 } }, before, NOW);
    assert.deepEqual(read.runs, before);
    assert.deepEqual(read.news, []);
    assert.deepEqual(read.failures, [
      { repo: WORKFLOW, reason: 'workflow runs: the code host shows no such workflow (renamed, removed, or the token cannot read its runs)' },
      { repo: OTHER, reason: 'workflow runs: HTTP 502' },
    ]);
  });

  it('reads no workflow for a ref that is not one, and names it as a failure', async () => {
    const host = new FakeIssueHost().ranWorkflow(WORKFLOW, ran(9, 'success'));
    const reader = host.workflowRuns;
    assert.ok(reader !== undefined);
    const read = await readWatchedRuns(reader, { workflows: ['acme/web'], staleHours: {} }, new Map(), NOW);
    assert.deepEqual(read.failures, [{ repo: 'acme/web', reason: 'workflow runs: not an owner/name/file.yml ref' }]);
    assert.deepEqual(host.runReads, []);
  });
});
