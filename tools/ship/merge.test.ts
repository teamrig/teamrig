import assert from 'node:assert/strict';
import { constants } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it, mock, test } from 'node:test';
import { STEP_PRIORITY } from '../../src/core/priority.ts';
import type { WorkCommit } from '../../src/merge/work-commits.ts';
import { FakePriorities } from '../../src/testing/fake-priorities.ts';
import type { MergeClearance } from '../../src/cli/approval-clearance.ts';
import { taskOfBranch } from './approval.ts';
import type { CatchUp } from './catch-up.ts';
import type { Gh, RequiredChecks } from './github.ts';
import type { Credential } from './keychain.ts';
import type { GateDeps } from './local-gate.ts';
import { type MainBranch, type MergeArgs, type MergeDeps, type MergeRequest, type MergeResult, type Waiter, CHECK_READ_TRIES, lackingSections, MERGE_MOVING_MS, MERGE_SETTLE, PULL_HEAD_SETTLE, ciProof, directLanding, mainBranchOf, mergeBranch, mergeCommand, mergeRun, mergeThroughPull, NO_CI_MINUTES, noCiRefusal, parseArgs, promptWhileHeld, pullBody, realMergeDeps, runMerge, missingSections, stepShareOf, timedLines, waitForChecks } from './merge.ts';
import { TimeZone } from '../../src/core/zone.ts';
import type { PullTask } from './pull-task.ts';
import { parseProfiles } from './repos.ts';
import { parseDenylist } from '../scrub/denylist.ts';
import { GENERIC_RULES, type ScrubRule } from '../scrub/rules.ts';
import { stepStatus } from './step-status.ts';
import type { Supersede } from './superseded.ts';
import { TempRepo } from '../lib/temp-repo.ts';

const REPO = 'Owner/repo';
const GH_SECRET = ['github', '_pat_', 'x'].join('');
const SHA = 'abc1234def';
/** The branch mergeThroughPull merges in these tests, and the one the fake GitHub's run checked. */
const HEAD = 'dev';
/** The main SHA was cut from; MOVED is a later main that SHA does not contain. */
const BASE = 'base000aaa';
const MOVED = 'moved00bbb';
const MINUTE = 60_000;
/** The branch's task in the register, linked to issue #9 of REPO (whose name GitHub reads lower-cased). */
const TASK: PullTask = { id: 'T1', priority: 1, type: null, ref: `gh:${REPO}#9` };
const ISSUE_PATH = `repos/${REPO.toLowerCase()}/issues/9`;

/**
 * main on origin: each tip read takes the next of `tips` (the last repeats), and SHA contains BASE only.
 * The merged commit holds `mergedTree` (SHA's tree unless given); every tree read throws `treeError` when given.
 */
function fakeMain(options: { tips?: readonly string[]; mergedTree?: string; treeError?: Error | string } = {}): MainBranch & { reads: string[] } {
  const tips = options.tips ?? [BASE];
  const reads: string[] = [];
  return {
    reads,
    tip: () => {
      const tip = tips[Math.min(reads.length, tips.length - 1)] ?? BASE;
      reads.push(tip);
      return tip;
    },
    contains: (sha, ancestor) => sha === SHA && ancestor === BASE,
    treeOf: sha => {
      if (options.treeError !== undefined) throw options.treeError;
      return sha === SHA ? 'tree-checked' : (options.mergedTree ?? 'tree-checked');
    },
  };
}

/** A clock that only moves when the code under test sleeps. */
function fakeWaiter(): Waiter & { slept: number[] } {
  let now = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async ms => {
      slept.push(ms);
      now += ms;
    },
  };
}

/** A job's name, status and conclusion; `unstarted` gives it no steps, as GitHub shows a job that never got a runner. */
type JobState = readonly [name: string, status: string, conclusion: string | null, unstarted?: 'unstarted'];

/** A head pushed for a pull request: the sha GitHub opens it at, and the branch its workflow run names. */
interface PushedHead {
  readonly sha: string;
  readonly branch: string;
}

interface FakeGitHub {
  gh: ReturnType<typeof mock.fn<Gh>>;
  writes: string[][];
}

const RERUN_PATH = `repos/${REPO}/actions/runs/1/rerun-failed-jobs`;
const COMMENT_PATH = `repos/${REPO}/issues/3/comments`;

/**
 * GitHub with one workflow run whose jobs move through `rounds`, one round per read of the jobs. A re-run of the run
 * makes its next attempt, or throws `rerun` when given. Each merge call answers the next of `merges` (the last
 * repeats) when given, else `merge`. Each read of the open pull requests answers at the next of `openPullShas` (the
 * last repeats, null for none open) when given, else at `openPullSha`. A comment on the pull request
 * throws `comment` when given. `startedAt` is each job's queue time too, as GitHub dates a job no runner has taken.
 */
function fakeGitHub(options: { rounds: readonly (readonly JobState[])[]; startedAt?: string; runStatus?: string; runUpdatedAt?: string; openPullSha?: string | null; openPullShas?: readonly (string | null)[]; noCiReads?: number; openedSha?: string; merge?: string | Error; merges?: readonly (string | Error)[]; rerun?: Error; comment?: Error; branch?: string; heads?: readonly PushedHead[]; repoLabels?: readonly string[] }): FakeGitHub {
  const writes: string[][] = [];
  let round = 0;
  let attempt = 1;
  let mergeCalls = 0;
  let opened = 0;
  let openReads = 0;
  let runListReads = 0;
  const openSha =(): string | null | undefined => (options.openPullShas === undefined ? options.openPullSha : options.openPullShas[Math.min(openReads++, options.openPullShas.length - 1)]);
  const openedHead = (): PushedHead | undefined => options.heads?.[Math.min(opened++, options.heads.length - 1)];
  const branchOf = (path: string): string | undefined => options.heads?.find(head => path.includes(`head_sha=${head.sha}`))?.branch;
  const pull = (sha: string): string => JSON.stringify({ number: 3, html_url: `https://github.com/${REPO}/pull/3`, head: { ref: 'dev', sha }, base: { ref: 'main' } });
  const gh = mock.fn<Gh>(args => {
    const path = args[1] ?? '';
    if (args.includes('-X')) writes.push([...args]);
    if (path.startsWith(`repos/${REPO}/pulls?state=open`)) {
      const open = openSha();
      return open === null || open === undefined ? '[]' : `[${pull(open)}]`;
    }
    if (path === `repos/${REPO}/pulls`) return pull(openedHead()?.sha ?? options.openedSha ?? SHA);
    if (path === `repos/${REPO}/pulls/3/merge`) {
      const answer = options.merges === undefined ? options.merge : options.merges[Math.min(mergeCalls, options.merges.length - 1)];
      mergeCalls += 1;
      if (answer instanceof Error) throw answer;
      return answer ?? '{"sha":"main999","merged":true,"message":"merged"}';
    }
    if (path === COMMENT_PATH) {
      if (options.comment !== undefined) throw options.comment;
      return '{"id":1}';
    }
    if (path === RERUN_PATH) {
      if (options.rerun !== undefined) throw options.rerun;
      attempt += 1;
      return '';
    }
    if (path.includes('/check-suites?')) return '{"check_suites":[]}';
    if (path.includes('/actions/runs?head_sha=')) {
      if (runListReads++ < (options.noCiReads ?? 0)) return '{"workflow_runs":[]}';
      return JSON.stringify({ workflow_runs: [{ id: 1, workflow_id: 1, event: 'pull_request', run_number: 1, run_attempt: attempt, head_branch: branchOf(path) ?? options.branch ?? HEAD, ...(options.runStatus === undefined ? {} : { status: options.runStatus }), ...(options.runUpdatedAt === undefined ? {} : { updated_at: options.runUpdatedAt }) }] });
    }
    if (path.includes('/actions/runs/1/jobs')) {
      const jobs = options.rounds[Math.min(round, options.rounds.length - 1)] ?? [];
      round += 1;
      return JSON.stringify({ jobs: jobs.map(([name, status, conclusion, unstarted]) => ({ name, status, conclusion, steps: unstarted === undefined ? [{ name: 'Set up job' }] : [], ...(options.startedAt === undefined ? {} : { created_at: options.startedAt, started_at: options.startedAt }) })) });
    }
    if (path.endsWith('/status')) return '{"statuses":[]}';
    if (path === ISSUE_PATH) return JSON.stringify({ title: 'Ship titles', labels: [{ name: 'area:cli' }, { name: 'p3' }] });
    if (path === `repos/${REPO}/labels?per_page=100`) return JSON.stringify((options.repoLabels ?? []).map(name => ({ name })));
    if (path === `repos/${REPO}/issues/3/labels`) return '[]';
    throw new Error(`unexpected gh ${args.join(' ')}`);
  });
  return { gh, writes };
}

const request = (overrides: Partial<MergeRequest> = {}): MergeRequest => ({
  repo: REPO,
  head: HEAD,
  base: 'main',
  sha: SHA,
  title: 'Merge dev into main: 2 commit(s)',
  body: '- a\n- b',
  lacks: null,
  opens: true,
  labels: [],
  unlinked: null,
  reachRefused: null,
  ...overrides,
});

const POLLING = { timeoutMs: 10 * MINUTE, intervalMs: MINUTE };
const CHECKS: RequiredChecks = { names: ['gates', 'test'], summary: null, flaky: [], conditional: [], checkMinutes: 30 };

/**
 * mergeThroughPull on the `ci` gate: checks gates and test on GitHub, then GitHub's merge call; `settler` is the clock a
 * merge in progress is waited on with, `headWaiter` the one a pull request head behind the push is read again on.
 */
const mergeOnCi = (gh: Gh, main: MainBranch, log: (line: string) => void, lacks: string | null = null, supersede: Supersede = () => undefined, settler: Waiter = fakeWaiter(), headWaiter: Waiter = fakeWaiter()): Promise<MergeResult> =>
  mergeThroughPull(request({ lacks }), gh, main, ciProof(gh, REPO, HEAD, CHECKS, fakeWaiter(), POLLING), log, supersede, directLanding(gh, main, { waiter: settler, polling: MERGE_SETTLE }), { waiter: headWaiter, polling: PULL_HEAD_SETTLE });

const green: readonly JobState[] = [
  ['gates', 'completed', 'success'],
  ['test', 'completed', 'success'],
];

test('waits while checks run and returns once all are green', async () => {
  const { gh } = fakeGitHub({ rounds: [[['gates', 'queued', null]], [['gates', 'completed', 'success'], ['test', 'in_progress', null]], green] });
  const waiter = fakeWaiter();
  const result = await waitForChecks(gh, REPO, SHA, HEAD, CHECKS,waiter, { timeoutMs: 10 * MINUTE, intervalMs: MINUTE });
  assert.equal(result.verdict, 'passed');
  assert.deepEqual(waiter.slept, [MINUTE, MINUTE]);
});

test('a failed check stops the wait at once', async () => {
  const { gh } = fakeGitHub({ rounds: [[['gates', 'completed', 'failure'], ['test', 'queued', null]]] });
  const waiter = fakeWaiter();
  assert.equal((await waitForChecks(gh, REPO, SHA, HEAD, CHECKS,waiter, { timeoutMs: 10 * MINUTE, intervalMs: MINUTE })).verdict, 'failed');
  assert.deepEqual(waiter.slept, []);
});

test('a head GitHub started no CI for ends the wait after NO_CI_MINUTES, not at the deadline, saying how a person restarts it (T6400)', async () => {
  // 0e61746 (#2943): GitHub's 12-02 incident made no check suite for the pushed head, and the merge waited 45 min.
  const { gh, writes } = fakeGitHub({ rounds: [green], noCiReads: 1000 });
  const waiter = fakeWaiter();
  const result = await waitForChecks(gh, REPO, SHA, HEAD, CHECKS, waiter, { timeoutMs: 45 * MINUTE, intervalMs: MINUTE });
  assert.equal(result.verdict, 'no-ci');
  assert.deepEqual(result.passedOnRerun, []);
  assert.equal(waiter.slept.reduce((sum, ms) => sum + ms, 0), NO_CI_MINUTES * MINUTE);
  assert.deepEqual(writes, [], 'the merge never closes, reopens or pushes anything itself');
  const refusal = await ciProof(fakeGitHub({ rounds: [green], noCiReads: 1000 }).gh, REPO, HEAD, CHECKS, fakeWaiter(), { timeoutMs: 45 * MINUTE, intervalMs: MINUTE }).prove(SHA, () => {});
  assert.deepEqual(refusal, { passed: false, reason: noCiRefusal(SHA, HEAD) });
  assert.match(noCiRefusal(SHA, HEAD), /GitHub started no CI run for abc1234def in 10 min.*githubstatus\.com.*push the branch again or close and reopen its pull request by hand/);
});

test('CI GitHub starts late, inside NO_CI_MINUTES, is waited for as before (T6400)', async () => {
  const { gh } = fakeGitHub({ rounds: [green], noCiReads: NO_CI_MINUTES - 1 });
  assert.equal((await waitForChecks(gh, REPO, SHA, HEAD, CHECKS, fakeWaiter(), { timeoutMs: 45 * MINUTE, intervalMs: MINUTE })).verdict, 'passed');
});

test('a check still missing at the deadline times out, and the last sleep stops at the deadline', async () => {
  const { gh } = fakeGitHub({ rounds: [[['gates', 'completed', 'success']]] });
  const waiter = fakeWaiter();
  const result = await waitForChecks(gh, REPO, SHA, HEAD, CHECKS,waiter, { timeoutMs: 150_000, intervalMs: MINUTE });
  assert.equal(result.verdict, 'timeout');
  assert.deepEqual(waiter.slept, [MINUTE, MINUTE, 30_000]);
  assert.deepEqual(result.outcomes.map(({ state }) => state), ['passed', 'missing']);
});

test('a wait reads the jobs of a run GitHub has not changed once, not at every poll (T6376)', async () => {
  const { gh } = fakeGitHub({ rounds: [[['gates', 'completed', 'success'], ['test', 'queued', null]]], runStatus: 'in_progress', runUpdatedAt: '2026-12-02T16:00:00Z' });
  const paths: string[] = [];
  const counted: Gh = args => {
    paths.push(args[1] ?? '');
    return gh(args);
  };
  const result = await waitForChecks(counted, REPO, SHA, HEAD, CHECKS, fakeWaiter(), { timeoutMs: 150_000, intervalMs: MINUTE });
  assert.equal(result.verdict, 'timeout');
  assert.equal(paths.filter(path => path.includes('/actions/runs?head_sha=')).length, 4, 'four polls');
  assert.equal(paths.filter(path => path.includes('/jobs?')).length, 1, 'one jobs read for the unchanged run');
});

test('a job listed in progress after its run completed ends the wait at once: passed with a success, failed with none (#1341)', async () => {
  const waiter = fakeWaiter();
  const passed = await waitForChecks(fakeGitHub({ rounds: [[['gates', 'completed', 'success'], ['test', 'in_progress', 'success']]], runStatus: 'completed' }).gh, REPO, SHA, HEAD, CHECKS, waiter, POLLING);
  assert.equal(passed.verdict, 'passed');
  const failed = await waitForChecks(fakeGitHub({ rounds: [[['gates', 'completed', 'success'], ['test', 'in_progress', null]]], runStatus: 'completed' }).gh, REPO, SHA, HEAD, CHECKS, waiter, POLLING);
  assert.equal(failed.verdict, 'failed');
  assert.match(failed.outcomes[1]?.detail ?? '', /listed in_progress after its run completed, with no conclusion/);
  assert.deepEqual(waiter.slept, []);
});

test('a check running past its time limit fails the wait, so a stuck job frees the ship slot (#1341)', async () => {
  const stuck: readonly JobState[] = [['gates', 'completed', 'success'], ['test', 'in_progress', null]];
  const limited = await waitForChecks(fakeGitHub({ rounds: [stuck], startedAt: new Date(0).toISOString() }).gh, REPO, SHA, HEAD, { ...CHECKS, checkMinutes: 2 }, fakeWaiter(), POLLING);
  assert.equal(limited.verdict, 'failed');
  assert.match(limited.outcomes[1]?.detail ?? '', /in_progress 2 min, past the 2 min limit/);
  const waiter = fakeWaiter();
  const longAgo = await waitForChecks(fakeGitHub({ rounds: [stuck], startedAt: new Date(-60 * MINUTE).toISOString() }).gh, REPO, SHA, HEAD, CHECKS, waiter, POLLING);
  assert.equal(longAgo.verdict, 'failed', 'past the default 30 minutes at the first read');
  assert.deepEqual(waiter.slept, []);
});

test('a check queued for a runner past the time limit is waited for: it lands once green, else the wait times out (T8231)', async () => {
  // PR 4123: its macOS job waited over 30 min for a runner, every other check green, and the merge was refused.
  const queued: readonly JobState[] = [['gates', 'completed', 'success'], ['test', 'queued', null]];
  const startedAt = new Date(-60 * MINUTE).toISOString();
  const late = await waitForChecks(fakeGitHub({ rounds: [queued, queued, green], startedAt }).gh, REPO, SHA, HEAD, CHECKS, fakeWaiter(), POLLING);
  assert.equal(late.verdict, 'passed');
  const waiter = fakeWaiter();
  const never = await waitForChecks(fakeGitHub({ rounds: [queued], startedAt }).gh, REPO, SHA, HEAD, CHECKS, waiter, POLLING);
  assert.equal(never.verdict, 'timeout');
  assert.equal(waiter.slept.reduce((sum, ms) => sum + ms, 0), POLLING.timeoutMs);
});

test('opens the pull request, waits for green and rebase-merges the checked sha', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green] });
  const log: string[] = [];
  const result = await mergeOnCi(gh, fakeMain(), line => log.push(line));
  assert.deepEqual(result.kind === 'merged' ? [result.pull.number, result.sha] : result, [3, 'main999']);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0]?.slice(0, 4), ['api', `repos/${REPO}/pulls`, '-X', 'POST']);
  assert.deepEqual(writes[1], ['api', `repos/${REPO}/pulls/3/merge`, '-X', 'PUT', '-f', 'merge_method=rebase', '-f', `sha=${SHA}`]);
  assert.deepEqual(log, [`opened pull request #3 https://github.com/${REPO}/pull/3`, 'check passed: gates (success)', 'check passed: test (success)']);
});

test('reuses an open pull request instead of opening a second one', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], openPullSha: SHA });
  const log: string[] = [];
  assert.equal((await mergeOnCi(gh, fakeMain(), line => log.push(line))).kind, 'merged');
  assert.equal(writes.length, 1);
  assert.match(log[0] ?? '', /^found pull request #3/);
});

test('hands the pull request it opened or found to supersede once, before its checks run (T4780)', async () => {
  for (const openPullSha of [null, SHA]) {
    const log: string[] = [];
    const seen: string[][] = [];
    const supersede = mock.fn<Supersede>(() => {
      seen.push([...log]);
    });
    assert.equal((await mergeOnCi(fakeGitHub({ rounds: [green], openPullSha }).gh, fakeMain(), line => log.push(line), null, supersede)).kind, 'merged');
    assert.deepEqual(supersede.mock.calls.map(call => call.arguments[0].number), [3]);
    assert.deepEqual(seen, [[`${openPullSha === null ? 'opened' : 'found'} pull request #3 https://github.com/${REPO}/pull/3`]]);
  }
});

test('supersedes nothing for a pull request at another head, or for the release pull request', async () => {
  const supersede = mock.fn<Supersede>();
  const moved = await mergeOnCi(fakeGitHub({ rounds: [green], openPullSha: 'other99' }).gh, fakeMain(), () => undefined, null, supersede);
  assert.equal(moved.kind, 'refused');
  const { gh } = fakeGitHub({ rounds: [green], openPullSha: SHA });
  const main = fakeMain();
  const release = await mergeThroughPull(request({ opens: false }), gh, main, ciProof(gh, REPO, HEAD, CHECKS, fakeWaiter(), POLLING), () => undefined, supersede, directLanding(gh, main, { waiter: fakeWaiter(), polling: MERGE_SETTLE }), { waiter: fakeWaiter(), polling: PULL_HEAD_SETTLE });
  assert.equal(release.kind, 'merged');
  assert.equal(supersede.mock.callCount(), 0);
});

test('opens no pull request whose body lacks a section the repo asks for, but merges one already open with a warning', async () => {
  const fresh = fakeGitHub({ rounds: [green] });
  const refused = await mergeOnCi(fresh.gh, fakeMain(), () => undefined, '## Reach');
  const reason = "the pull request would lack ## Reach, which this repo's template asks for: write it in a --note-file and ship again";
  assert.deepEqual(refused.kind === 'refused' ? refused.reason : refused, reason);
  assert.equal(fresh.writes.length, 0);
  const open = fakeGitHub({ rounds: [green], openPullSha: SHA });
  const log: string[] = [];
  assert.equal((await mergeOnCi(open.gh, fakeMain(), line => log.push(line), '## Reach')).kind, 'merged');
  assert.equal(log[1], "warning: pull request #3 lacks ## Reach, which this repo's template asks for: add it to its text");
});

/** mergeThroughPull on the `ci` gate for `overrides` of the request. */
const mergeRequestOnCi = (gh: Gh, overrides: Partial<MergeRequest>, log: (line: string) => void): Promise<MergeResult> => {
  const main = fakeMain();
  return mergeThroughPull(request(overrides), gh, main, ciProof(gh, REPO, HEAD, CHECKS, fakeWaiter(), POLLING), log, () => undefined, directLanding(gh, main, { waiter: fakeWaiter(), polling: MERGE_SETTLE }), { waiter: fakeWaiter(), polling: PULL_HEAD_SETTLE });
};

test('opens no pull request for a task that links no issue, but merges one already open with a warning (T4796)', async () => {
  const unlinked = 'T1 links no GitHub issue, so its pull request would close none';
  const fresh = fakeGitHub({ rounds: [green] });
  const refused = await mergeRequestOnCi(fresh.gh, { unlinked }, () => undefined);
  assert.deepEqual(refused.kind === 'refused' ? refused.reason : refused, unlinked);
  assert.equal(fresh.writes.length, 0);
  const open = fakeGitHub({ rounds: [green], openPullSha: SHA });
  const log: string[] = [];
  assert.equal((await mergeRequestOnCi(open.gh, { unlinked }, line => log.push(line))).kind, 'merged');
  assert.equal(log[1], `warning: pull request #3: ${unlinked}`);
});

test('opens no pull request whose note states no allowed reach, but merges one already open with a warning (T3417)', async () => {
  const reachRefused = 'the pull request note cannot open the pull request: its Reach "All users" is none of plugin | contributors | dev-only (<why users do not need it>) | team';
  const fresh = fakeGitHub({ rounds: [green] });
  const refused = await mergeRequestOnCi(fresh.gh, { reachRefused }, () => undefined);
  assert.deepEqual(refused.kind === 'refused' ? refused.reason : refused, reachRefused);
  assert.equal(fresh.writes.length, 0);
  const open = fakeGitHub({ rounds: [green], openPullSha: SHA });
  const log: string[] = [];
  assert.equal((await mergeRequestOnCi(open.gh, { reachRefused }, line => log.push(line))).kind, 'merged');
  assert.equal(log[1], `warning: pull request #3: ${reachRefused}`);
});

test('labels the pull request it opened or found at the head before its checks run, and none at another head (T4796)', async () => {
  const labelsPath = `repos/${REPO}/issues/3/labels`;
  for (const openPullSha of [null, SHA]) {
    const { gh, writes } = fakeGitHub({ rounds: [green], openPullSha });
    const log: string[] = [];
    assert.equal((await mergeRequestOnCi(gh, { labels: ['p1', 'area:cli'] }, line => log.push(line))).kind, 'merged');
    assert.deepEqual(writes.map(write => write[1]), [...(openPullSha === null ? [`repos/${REPO}/pulls`] : []), labelsPath, `repos/${REPO}/pulls/3/merge`]);
    assert.deepEqual(writes.find(write => write[1] === labelsPath)?.slice(2), ['-X', 'POST', '-f', 'labels[]=p1', '-f', 'labels[]=area:cli']);
    assert.deepEqual(log.slice(0, 3), [`${openPullSha === null ? 'opened' : 'found'} pull request #3 https://github.com/${REPO}/pull/3`, 'labelled pull request #3: p1, area:cli', 'check passed: gates (success)']);
  }
  const moved = fakeGitHub({ rounds: [green], openPullSha: 'fff0000older' });
  assert.equal((await mergeRequestOnCi(moved.gh, { labels: ['p1'] }, () => undefined)).kind, 'refused');
  assert.deepEqual(moved.writes, []);
});

test('names each ## section a note lacks of those the repo asks for', () => {
  assert.equal(missingSections('## Reach\nall users\n', ['Reach']), null);
  assert.equal(missingSections('##  Reach  \nall users', ['Reach']), null);
  assert.equal(missingSections(null, []), null);
  assert.equal(missingSections(null, ['Reach', 'Tests']), '## Reach, ## Tests');
  assert.equal(missingSections('Reach: all users\n### Reach\n## Tests', ['Reach']), '## Reach');
});

test('refuses when the pull request head is not the sha that was pushed, before reading any check', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], openPullSha: 'fff0000older' });
  const waiter = fakeWaiter();
  const result = await mergeOnCi(gh, fakeMain(), () => undefined, null, () => undefined, fakeWaiter(), waiter);
  const reason = 'the pull request head fff0000 is still not the pushed dev abc1234 after 120 s: GitHub did not move #3 to the branch\'s head; close and reopen #3 on GitHub, or push dev again, then run merge again';
  assert.deepEqual(result.kind === 'refused' ? result.reason : result, reason);
  assert.deepEqual(waiter.slept, Array.from({ length: 12 }, () => 10_000), 'read every 10 s for two minutes');
  assert.equal(writes.length, 0);
  assert.ok(!gh.mock.calls.some(call => (call.arguments[0][1] ?? '').includes('actions')));
});

test('waits for GitHub to move the pull request to the pushed head after a catch-up push, then merges it (T5611)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], openPullShas: ['fff0000older', 'fff0000older', SHA] });
  const waiter = fakeWaiter();
  const log: string[] = [];
  const result = await mergeOnCi(gh, fakeMain(), line => log.push(line), null, () => undefined, fakeWaiter(), waiter);
  assert.equal(result.kind, 'merged');
  assert.deepEqual(waiter.slept, [10_000, 10_000]);
  assert.deepEqual(log.slice(0, 2), [`found pull request #3 https://github.com/${REPO}/pull/3`, 'pull request #3 is at fff0000, not the pushed dev abc1234: reading it every 10 s until GitHub moves it']);
  assert.deepEqual(writes.map(write => write[1]), [`repos/${REPO}/pulls/3/merge`]);
});

test('refuses at once when the pull request closes while its head is waited on (T5611)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], openPullShas: ['fff0000older', null] });
  const waiter = fakeWaiter();
  const result = await mergeOnCi(gh, fakeMain(), () => undefined, null, () => undefined, fakeWaiter(), waiter);
  assert.deepEqual(result.kind === 'refused' ? result.reason : result, 'pull request #3 from dev is no longer open: open it again, then run merge again');
  assert.deepEqual(waiter.slept, [10_000]);
  assert.equal(writes.length, 0);
});

test('never merges on a failed or timed-out check, and says which', async () => {
  const failed = await mergeOnCi(fakeGitHub({ rounds: [[['gates', 'completed', 'failure'], ['test', 'completed', 'success']]] }).gh, fakeMain(), () => undefined);
  assert.deepEqual(failed.kind === 'refused' ? failed.reason : failed, 'failed: gates (failure)');

  const slow = fakeGitHub({ rounds: [[['gates', 'in_progress', null]]] });
  const timedOut = await mergeOnCi(slow.gh, fakeMain(), () => undefined);
  assert.deepEqual(timedOut.kind === 'refused' ? timedOut.reason : timedOut, 'not green after 10 min: gates (in_progress); test (no job or status of that name)');
  assert.ok(!slow.writes.some(args => args[1]?.endsWith('/merge')));
});

const macosUnstarted: JobState = ['test', 'completed', 'cancelled', 'unstarted'];

test('a job GitHub cancelled before any step ran is re-run once, and the merge goes ahead once it passes (T2675)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [[['gates', 'completed', 'success'], macosUnstarted], [['gates', 'completed', 'success'], ['test', 'queued', null]], green] });
  const log: string[] = [];
  const result = await mergeOnCi(gh, fakeMain(), line => log.push(line));
  assert.equal(result.kind, 'merged');
  assert.deepEqual(writes.filter(args => args[1] === RERUN_PATH), [['api', RERUN_PATH, '-X', 'POST']]);
  assert.ok(log.includes('re-ran run 1: test cancelled before any step ran (no runner came); waiting on its attempt 2'), log.join('\n'));
  assert.ok(!writes.some(args => args[1] === COMMENT_PATH), 'a job no runner came for is no flake: the pull request gets no flake note');
});

test('a leg no runner came for is re-run again on its second attempt, and refused on its third (T2675, T6492)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [[['gates', 'completed', 'success'], macosUnstarted]] });
  const log: string[] = [];
  const result = await mergeOnCi(gh, fakeMain(), line => log.push(line));
  assert.deepEqual(result.kind === 'refused' ? result.reason : result, 'failed: test (cancelled before any step ran, again on attempt 3)');
  assert.equal(writes.filter(args => args[1] === RERUN_PATH).length, 2);
  assert.ok(log.includes('re-ran run 1: test cancelled before any step ran (no runner came); waiting on its attempt 3'), log.join('\n'));
});

test('each re-run of a leg no runner came for waits a fresh window, so a late second attempt still lands (T6492)', async () => {
  const queued: readonly JobState[] = [['gates', 'completed', 'success'], ['test', 'queued', null]];
  const starved: readonly JobState[] = [['gates', 'completed', 'success'], macosUnstarted];
  // Minute 0 starves and is re-run; minute 9 starves again, one minute short of the 10 min window; minute 15 passes.
  const rounds = [starved, ...Array<readonly JobState[]>(8).fill(queued), starved, ...Array<readonly JobState[]>(5).fill(queued), green];
  const { gh, writes } = fakeGitHub({ rounds });
  const waiter = fakeWaiter();
  const result = await waitForChecks(gh, REPO, SHA, HEAD, CHECKS, waiter, POLLING);
  assert.equal(result.verdict, 'passed');
  assert.equal(writes.filter(args => args[1] === RERUN_PATH).length, 2);
  assert.equal(waiter.now(), 15 * MINUTE);
});

test('a timeout after a re-run names the minutes it really waited (T6492)', async () => {
  const queued: readonly JobState[] = [['gates', 'completed', 'success'], ['test', 'queued', null]];
  const starved: readonly JobState[] = [['gates', 'completed', 'success'], macosUnstarted];
  // A 4 min window: the re-run at minute 3 waits to minute 7, not to minute 4.
  const rounds = [starved, queued, queued, starved, queued];
  const proof = ciProof(fakeGitHub({ rounds }).gh, REPO, HEAD, CHECKS, fakeWaiter(), { timeoutMs: 4 * MINUTE, intervalMs: MINUTE });
  const result = await proof.prove(SHA, () => undefined);
  assert.deepEqual(result, { passed: false, reason: 'not green after 7 min: test (queued)' });
});

test('a job cancelled after a step ran, or a failure beside an unstarted job, refuses without a re-run (T2675)', async () => {
  const started = fakeGitHub({ rounds: [[['gates', 'completed', 'success'], ['test', 'completed', 'cancelled']]] });
  const cancelled = await mergeOnCi(started.gh, fakeMain(), () => undefined);
  assert.deepEqual(cancelled.kind === 'refused' ? cancelled.reason : cancelled, 'failed: test (cancelled)');

  const failing = fakeGitHub({ rounds: [[['gates', 'completed', 'failure'], macosUnstarted]] });
  const failed = await mergeOnCi(failing.gh, fakeMain(), () => undefined);
  assert.deepEqual(failed.kind === 'refused' ? failed.reason : failed, 'failed: gates (failure)');
  assert.ok(![...started.writes, ...failing.writes].some(args => args[1] === RERUN_PATH));
});

test('an unstarted job waits for the rest of the run before its re-run (T2675)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [[['gates', 'in_progress', null], macosUnstarted], [['gates', 'completed', 'success'], macosUnstarted], green] });
  const waiter = fakeWaiter();
  const result = await waitForChecks(gh, REPO, SHA, HEAD, CHECKS,waiter, POLLING);
  assert.equal(result.verdict, 'passed');
  assert.equal(writes.filter(args => args[1] === RERUN_PATH).length, 1);
  assert.equal(gh.mock.calls.findIndex(call => call.arguments[0][1] === RERUN_PATH) > gh.mock.calls.findIndex(call => (call.arguments[0][1] ?? '').includes('/jobs')), true);
  assert.deepEqual(waiter.slept, [MINUTE, MINUTE]);
});

test('a re-run GitHub refuses fails the unstarted check with its error; one still waiting at the deadline is named (T2675)', async () => {
  const refusing = fakeGitHub({ rounds: [[['gates', 'completed', 'success'], macosUnstarted]], rerun: new Error('gh api repos/Owner/repo/actions/runs/1/rerun-failed-jobs: HTTP 403') });
  const refused = await mergeOnCi(refusing.gh, fakeMain(), () => undefined);
  assert.deepEqual(
    refused.kind === 'refused' ? refused.reason : refused,
    'failed: test (cancelled before any step ran; the re-run failed: gh api repos/Owner/repo/actions/runs/1/rerun-failed-jobs: HTTP 403)',
  );

  // GitHub has not started the new attempt yet: the same run is not re-run twice, and the deadline names it.
  const stuck = fakeGitHub({ rounds: [[['gates', 'completed', 'success'], macosUnstarted]] });
  const sameAttempt: Gh = args => (args[1]?.includes('/actions/runs?head_sha=') === true ? '{"workflow_runs":[{"id":1,"workflow_id":1,"event":"pull_request","run_number":1,"run_attempt":1,"head_branch":"dev"}]}' : stuck.gh(args));
  const result = await waitForChecks(sameAttempt, REPO, SHA, HEAD, CHECKS,fakeWaiter(), { timeoutMs: 2 * MINUTE, intervalMs: MINUTE });
  assert.equal(result.verdict, 'timeout');
  assert.equal(stuck.writes.filter(args => args[1] === RERUN_PATH).length, 1);
  const timedOut = await ciProof(sameAttempt, REPO, HEAD, CHECKS,fakeWaiter(), { timeoutMs: MINUTE, intervalMs: MINUTE }).prove(SHA, () => undefined);
  assert.deepEqual(timedOut, { passed: false, reason: 'not green after 1 min: test (cancelled before any step ran)' });
});

test('the summary job failing beside an unstarted leg is re-run with it; failing again past the re-run cap refuses (T2675)', async () => {
  const withSummary: RequiredChecks = { names: ['gates', 'test', 'all'], summary: 'all', flaky: [], conditional: [], checkMinutes: 30 };
  const echo: readonly JobState[] = [['gates', 'completed', 'success'], macosUnstarted, ['all', 'completed', 'failure']];
  const recovers = fakeGitHub({ rounds: [echo, [...green, ['all', 'completed', 'success']]] });
  const passed = await waitForChecks(recovers.gh, REPO, SHA, HEAD, withSummary,fakeWaiter(), POLLING);
  assert.equal(passed.verdict, 'passed');
  assert.equal(recovers.writes.filter(args => args[1] === RERUN_PATH).length, 1);

  const again = await waitForChecks(fakeGitHub({ rounds: [echo] }).gh, REPO, SHA, HEAD, withSummary,fakeWaiter(), POLLING);
  assert.equal(again.verdict, 'failed');
  assert.deepEqual(again.outcomes.filter(({ state }) => state === 'failed').map(({ name, detail }) => `${name}: ${detail}`), [
    'test: cancelled before any step ran, again on attempt 3',
    'all: failure',
  ]);
});

test('a merge GitHub refuses (not mergeable, head moved) is reported, not thrown', async () => {
  const refused = await mergeOnCi(fakeGitHub({ rounds: [green], merge: new Error('gh api repos/Owner/repo/pulls/3/merge: HTTP 409: Head branch was modified') }).gh, fakeMain(), () => undefined);
  assert.deepEqual(refused.kind === 'refused' ? refused.reason : refused, 'GitHub refused the merge: gh api repos/Owner/repo/pulls/3/merge: HTTP 409: Head branch was modified');
  const unmerged = await mergeOnCi(fakeGitHub({ rounds: [green], merge: '{"merged":false,"message":"Rebase failed"}' }).gh, fakeMain(), () => undefined);
  assert.deepEqual(unmerged.kind === 'refused' ? unmerged.reason : unmerged, 'GitHub refused the merge: Rebase failed');
});

const STALE = 'main moved to moved00, which dev abc1234 does not contain: rebase dev onto origin/main, push it and run merge again';

test('a branch main moved past comes back as moved, with main\'s tip, before opening a pull request or reading a check', async () => {
  const { gh } = fakeGitHub({ rounds: [green] });
  const result = await mergeOnCi(gh, fakeMain({ tips: [MOVED] }), () => undefined);
  assert.deepEqual(result.kind === 'moved' ? [result.pull, result.tip, result.reason] : result, [null, MOVED, STALE]);
  assert.equal(gh.mock.callCount(), 0);
});

test('a main that moves while the checks run comes back as moved, without merging', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green] });
  const main = fakeMain({ tips: [BASE, MOVED] });
  const result = await mergeOnCi(gh, main, () => undefined);
  assert.deepEqual(result.kind === 'moved' ? [result.pull?.number, result.tip, result.reason] : result, [3, MOVED, STALE]);
  assert.ok(!writes.some(args => args[1]?.endsWith('/merge')));
  assert.deepEqual(main.reads, [BASE, MOVED]);
});

test("GitHub's 405 for a base branch modified as it merged reads main and comes back as moved (T2696)", async () => {
  const merge = new Error('gh api repos/Owner/repo/pulls/3/merge: HTTP 405: Base branch was modified. Review and try the merge again.');
  const main = fakeMain({ tips: [BASE, BASE, MOVED] });
  const result = await mergeOnCi(fakeGitHub({ rounds: [green], merge }).gh, main, () => undefined);
  assert.deepEqual(result.kind === 'moved' ? [result.pull?.number, result.tip, result.reason] : result, [3, MOVED, STALE]);
  assert.deepEqual(main.reads, [BASE, BASE, MOVED]);

  const still = await mergeOnCi(fakeGitHub({ rounds: [green], merge }).gh, fakeMain(), () => undefined);
  assert.equal(still.kind === 'refused' ? still.reason : still, `GitHub refused the merge: ${merge.message}`, 'a 405 with main still in the head stays a refusal');
});

test('reads main before opening, again right before merging, and once more to confirm the merged tree is the checked one', async () => {
  const main = fakeMain();
  const result = await mergeOnCi(fakeGitHub({ rounds: [green] }).gh, main, () => undefined);
  assert.equal(result.kind, 'merged');
  assert.equal(main.reads.length, 3);
});

test('reports a merge onto a main that moved after the last read as drifted, and one whose tree it could not compare as unchecked', async () => {
  const drifted = await mergeOnCi(fakeGitHub({ rounds: [green] }).gh, fakeMain({ mergedTree: 'tree-other' }), () => undefined);
  assert.deepEqual(drifted.kind === 'drifted' ? [drifted.pull.number, drifted.sha, drifted.reason] : drifted, [
    3,
    'main999',
    'main moved just before the merge: main999 is not the tree the checks passed on abc1234; check it (a plugin version bump may be lost) and ship a fix',
  ]);
  for (const [treeError, detail] of [[new Error('fatal: bad object main999'), 'fatal: bad object main999'], ['git exited 128', 'git exited 128']] as const) {
    const unknown = await mergeOnCi(fakeGitHub({ rounds: [green] }).gh, fakeMain({ treeError }), () => undefined);
    assert.deepEqual(unknown.kind === 'unchecked' ? [unknown.sha, unknown.reason] : unknown, ['main999', `could not compare main999 with the checked abc1234: ${detail}`]);
  }
});

const LANDED = 'landed0ccc';
const BAD_GATEWAY = new Error('gh api repos/Owner/repo/pulls/3/merge: HTTP 502: Server Error');
const mergeWrites = (writes: readonly string[][]): number => writes.filter(args => args[1] === `repos/${REPO}/pulls/3/merge`).length;

test('a merge call GitHub answers with a 502 after main took the rebase is merged, not refused (T2709)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], merge: BAD_GATEWAY });
  const main = fakeMain({ tips: [BASE, BASE, LANDED] });
  const log: string[] = [];
  const result = await mergeOnCi(gh, main, line => log.push(line));
  assert.deepEqual(result.kind === 'merged' ? [result.pull.number, result.sha] : result, [3, LANDED]);
  assert.equal(mergeWrites(writes), 1, 'a landed merge is never called again');
  assert.ok(log.includes(`the merge call failed (${BAD_GATEWAY.message}), but main moved to landed0 holding the checked tree: #3 merged; GitHub may show it open until its head is deleted`), log.join('\n'));
});

test('a merge call with no answer and main unchanged goes once more, still pinned to the checked head (T2709)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], merges: [BAD_GATEWAY, '{"sha":"main999","merged":true,"message":"merged"}'] });
  const log: string[] = [];
  const result = await mergeOnCi(gh, fakeMain(), line => log.push(line));
  assert.deepEqual(result.kind === 'merged' ? result.sha : result, 'main999');
  assert.deepEqual(writes.filter(args => args[1] === `repos/${REPO}/pulls/3/merge`), [0, 1].map(() => ['api', `repos/${REPO}/pulls/3/merge`, '-X', 'PUT', '-f', 'merge_method=rebase', '-f', `sha=${SHA}`]));
  assert.ok(log.includes(`the merge call failed (${BAD_GATEWAY.message}) and main does not hold the checked tree: trying once more`), log.join('\n'));
});

test('a second call failing because the first landed late is merged; a main that moved elsewhere comes back as moved (T2709)', async () => {
  const baseModified = new Error('gh api repos/Owner/repo/pulls/3/merge: HTTP 405: Base branch was modified. Review and try the merge again.');
  const late = await mergeOnCi(fakeGitHub({ rounds: [green], merges: [BAD_GATEWAY, baseModified] }).gh, fakeMain({ tips: [BASE, BASE, BASE, LANDED] }), () => undefined);
  assert.deepEqual(late.kind === 'merged' ? late.sha : late, LANDED);

  const elsewhere = await mergeOnCi(fakeGitHub({ rounds: [green], merges: [BAD_GATEWAY, baseModified] }).gh, fakeMain({ tips: [BASE, BASE, MOVED], mergedTree: 'tree-other' }), () => undefined);
  assert.deepEqual(elsewhere.kind === 'moved' ? [elsewhere.tip, elsewhere.reason] : elsewhere, [MOVED, STALE]);
});

const IN_PROGRESS = new Error('gh api repos/Owner/repo/pulls/3/merge: HTTP 405: Merge already in progress');
const SETTLE_STEP = MERGE_SETTLE.intervalMs;

test('a second call GitHub answers with a merge in progress reads main until the first lands, never calling a third time (T3011)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], merges: [BAD_GATEWAY, IN_PROGRESS] });
  // Reads: before opening, before merging, after the 502, then one after each settle sleep.
  const main = fakeMain({ tips: [BASE, BASE, BASE, BASE, LANDED] });
  const settler = fakeWaiter();
  const log: string[] = [];
  const result = await mergeOnCi(gh, main, line => log.push(line), null, () => undefined, settler);
  assert.deepEqual(result.kind === 'merged' ? [result.pull.number, result.sha] : result, [3, LANDED]);
  assert.equal(mergeWrites(writes), 2);
  assert.deepEqual(settler.slept, [SETTLE_STEP, SETTLE_STEP]);
  assert.ok(log.includes('GitHub says a merge of #3 is already in progress: reading main every 15 s until it lands, never calling again'), log.join('\n'));
});

test('a first call GitHub answers with a merge in progress is waited on, not refused or called again (T3011)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], merge: IN_PROGRESS });
  const settler = fakeWaiter();
  const result = await mergeOnCi(gh, fakeMain({ tips: [BASE, BASE, LANDED] }), () => undefined, null, () => undefined, settler);
  assert.deepEqual(result.kind === 'merged' ? result.sha : result, LANDED);
  assert.equal(mergeWrites(writes), 1);
  assert.deepEqual(settler.slept, [SETTLE_STEP]);
});

test('a merge in progress that never lands refuses once the settle time is out, naming the pull request to check (T3011)', async () => {
  const { gh, writes } = fakeGitHub({ rounds: [green], merge: IN_PROGRESS });
  const settler = fakeWaiter();
  const result = await mergeOnCi(gh, fakeMain(), () => undefined, null, () => undefined, settler);
  assert.equal(result.kind === 'refused' ? result.reason : result, `GitHub refused the merge: ${IN_PROGRESS.message}; GitHub did not land it within 180 s, so check #3 on GitHub before shipping again`);
  assert.equal(mergeWrites(writes), 1);
  assert.equal(settler.slept.reduce((sum, ms) => sum + ms, 0), MERGE_SETTLE.timeoutMs);
});

test('two merge calls with no answer and main never holding the checked tree refuse, naming both and what to check (T2709)', async () => {
  const reset = new Error('gh api repos/Owner/repo/pulls/3/merge: connection reset by peer');
  const { gh, writes } = fakeGitHub({ rounds: [green], merges: [BAD_GATEWAY, reset] });
  const result = await mergeOnCi(gh, fakeMain(), () => undefined);
  assert.deepEqual(
    result.kind === 'refused' ? result.reason : result,
    `GitHub refused the merge: ${BAD_GATEWAY.message}; again: ${reset.message}; main does not hold the checked tree, so check #3 on GitHub before shipping again`,
  );
  assert.equal(mergeWrites(writes), 2, 'never a third call');

  const log: string[] = [];
  const unread = await mergeOnCi(fakeGitHub({ rounds: [green], merge: BAD_GATEWAY }).gh, fakeMain({ tips: [BASE, BASE, LANDED], treeError: 'git exited 128' }), line => log.push(line));
  assert.equal(unread.kind, 'refused');
  assert.equal(log.filter(line => line === 'could not read main after the merge call: git exited 128').length, 2);
});

test("a merge GitHub refuses with a 4xx is not read back from main nor called again (T2709)", async () => {
  const main = fakeMain();
  const { gh, writes } = fakeGitHub({ rounds: [green], merge: new Error('gh api repos/Owner/repo/pulls/3/merge: HTTP 409: Head branch was modified') });
  assert.equal((await mergeOnCi(gh, main, () => undefined)).kind, 'refused');
  assert.equal(mergeWrites(writes), 1);
  assert.deepEqual(main.reads, [BASE, BASE]);
});

test("reads main through git in the repo dir: a fetch then origin's tip, containment by merge-base, a commit's tree", () => {
  const calls: string[] = [];
  const answers: Record<string, string> = {
    'fetch --quiet origin trunk': '',
    'rev-parse refs/remotes/origin/trunk': BASE,
    [`merge-base ${SHA} ${BASE}`]: BASE,
    [`merge-base ${SHA} ${MOVED}`]: BASE,
    [`rev-parse ${SHA}^{tree}`]: 'tree-checked',
  };
  const main = mainBranchOf((...args) => {
    const key = args.join(' ');
    calls.push(key);
    return answers[key] ?? assert.fail(`unexpected git ${key}`);
  }, 'trunk');
  assert.equal(main.tip(), BASE);
  assert.deepEqual(calls, ['fetch --quiet origin trunk', 'rev-parse refs/remotes/origin/trunk']);
  assert.equal(main.contains(SHA, BASE), true);
  assert.equal(main.contains(SHA, MOVED), false);
  assert.equal(main.treeOf(SHA), 'tree-checked');
});

test("fetches main once more when the fetch lost a ref-store race with another fetch, and only then (#1452)", () => {
  const fetchesFailing = (errors: readonly string[]): { main: MainBranch; calls: string[] } => {
    const calls: string[] = [];
    let failed = 0;
    const main = mainBranchOf((...args) => {
      const key = args.join(' ');
      calls.push(key);
      if (key === 'fetch --quiet origin trunk') {
        if (failed < errors.length) throw new Error(errors[failed++]);
        return '';
      }
      return key === 'rev-parse refs/remotes/origin/trunk' ? BASE : assert.fail(`unexpected git ${key}`);
    }, 'trunk');
    return { main, calls };
  };
  const raced = fetchesFailing([REF_RACE]);
  assert.equal(raced.main.tip(), BASE);
  assert.deepEqual(raced.calls, ['fetch --quiet origin trunk', 'fetch --quiet origin trunk', 'rev-parse refs/remotes/origin/trunk']);

  const twice = fetchesFailing([REF_RACE, REF_RACE]);
  assert.throws(() => twice.main.tip(), /incorrect old value provided/);
  assert.equal(twice.calls.length, 2, 'one retry, no more');

  const offline = fetchesFailing(['Command failed: git fetch --quiet origin trunk\nfatal: unable to access the remote']);
  assert.throws(() => offline.main.tip(), /unable to access/);
  assert.equal(offline.calls.length, 1, 'any other fetch failure is not retried');
});

test('reads the repo dir and the polling flags', () => {
  assert.deepEqual(parseArgs(['C:/repo']), { dir: 'C:/repo', head: null, timeoutMin: 45, intervalS: 60, noteFile: null, approved: null, release: null, preflight: false });
  assert.deepEqual(parseArgs(['C:/repo', '--head', 'feature/x', '--timeout-min', '5', '--interval-s', '10']), { dir: 'C:/repo', head: 'feature/x', timeoutMin: 5, intervalS: 10, noteFile: null, approved: null, release: null, preflight: false });
  assert.equal(parseArgs(['C:/repo', '--approved', 'abc1234def']).approved, 'abc1234def');
  assert.throws(() => parseArgs(['C:/repo', '--approved', 'HEAD']), /usage: ship\.ts merge/);
  assert.throws(() => parseArgs([]), /usage: ship\.ts merge/);
  assert.throws(() => parseArgs(['--head', 'dev']), /usage: ship\.ts merge/);
  assert.throws(() => parseArgs(['C:/repo', '--timeout-min', '0']), /usage: ship\.ts merge/);
  assert.throws(() => parseArgs(['C:/repo', '--head', 'a b']), /usage: ship\.ts merge/);
  assert.throws(() => parseArgs(['C:/repo', '--interval-s']), /--interval-s needs a value/);
});

interface RunFixture {
  remote?: string;
  /** What `rev-parse --abbrev-ref HEAD` prints in the repo dir: a branch, or HEAD when detached. */
  checkedOut?: string;
  pushedSha?: string;
  /** The branch's local head, SHA unless given: a head a killed merge left on an unpushed replay (T7044). */
  localSha?: string;
  /** What `status --porcelain` prints in the repo dir; nothing unless given. */
  changes?: string;
  subjects?: string;
  credential?: Credential;
  rounds?: readonly (readonly JobState[])[];
  /** main's sha on origin (BASE unless given) and the tree of the commit GitHub merges as (SHA's unless given). */
  mainTip?: string;
  mergedTree?: string;
  /** Merge on the `local` gate: what the repo dir has checked out, its changes, a stored pass record and the check's exit. */
  local?: { checkedOut?: string; status?: string; record?: string; exit?: number };
  /** What the renamed-callers gate refuses with; null (the default) lets the merge go on. */
  renamedCallers?: string;
  /** The scrub's rules for the repo, or why they could not be loaded (T3442); the generic rules unless given. */
  scrubRules?: readonly ScrubRule[] | string;
  /** What the merge's clearance finds (T2788); the lead's approval by default. */
  clearance?: MergeClearance;
  /** What catching up a head main moved past answers, in turn (the last repeats); CAUGHT_UP_REFUSED unless given. */
  catchUp?: readonly CatchUp[];
  /** Whether REBASED still misses main's tip, as when main moved again during its checks. */
  rebasedBehind?: boolean;
  /** Whether the step's host share is set aside (yes unless given), and why taking it back fails (it never does unless given). */
  away?: boolean;
  lostShare?: string;
  /** Whether main, at BASE when the merge starts, moves to MOVED while the first head's checks run (mainTip unset). */
  movesDuringWait?: boolean;
  /** The work commits each head carries over main (approval.ts `workCommitsOf`); SHA and REBASED the same two unless given. */
  work?: Readonly<Record<string, readonly WorkCommit[]>>;
  /** How many of main's fetches after the merge call fail on a ref-store race with another fetch (#1452); none unless given. */
  racedFetches?: number;
  /**
   * The repo's release pull request (T4645), on RELEASE at SHA as origin has it: whether it is open (yes unless given)
   * and why the release check refuses its head (it never does unless given). Unset, repos.json lists none.
   */
  release?: { open?: boolean; refusal?: string; queue?: boolean };
  /**
   * What catching up the release head main moved past answers, in turn (the last repeats; T5055); refused unless
   * given. A rebased answer moves the release branch on origin to its sha, or to `releaseRewritten` when given, as the
   * release tool's own push would.
   */
  releaseCatchUp?: readonly CatchUp[];
  releaseRewritten?: string;
  /** The release branch's head on origin before any catch-up, SHA unless given: a head the release tool wrote again (T5117). */
  releaseAt?: string;
  /** The heads whose `pull_request` runs GitHub holds for a maintainer's approval (T5915); none unless given. */
  heldAt?: readonly string[];
  /**
   * What pushing a held release head again answers, in turn (the last repeats; T5915); RELEASE_REPUSHED unless given.
   * A rebased answer moves the release branch on origin to its sha.
   */
  releaseRepush?: readonly CatchUp[];
  /** Whether main merges through GitHub's merge queue (T3386): its pull request is out of the queue, then merged at QUEUED. */
  queue?: boolean;
  /**
   * Whether repos.json lists a release pull request that lands through the merge queue (T5853) while GitHub holds no
   * open one, for a merge of the repo's own branch; `release.queue` sets it for the release pull request's own merge.
   */
  releaseQueued?: boolean;
  /** The register's task of the branch (T4796): TASK unless given; null for none. */
  task?: PullTask | null;
  /** The labels the repo has (T4796); none unless given, so no label is added. */
  repoLabels?: readonly string[];
  /** Each head's leading work commits main holds under other shas (work-commits.ts `landedRun`); none unless given. */
  landed?: Readonly<Record<string, readonly WorkCommit[]>>;
  /** The head of a pull request already open from the change branch (T6679); none unless given. */
  openPullSha?: string;
  /** Whether repos.json leaves the whole suite to required CI, `"mergeChecks": "changed"` (T8501); full unless given. */
  shortPush?: boolean;
  /** The paths the change branch changes against main (T8501); reading them fails unless given. */
  changedPaths?: readonly string[];
}

/** The git read of what the change branch changes, which sizes its catch-up's host share (T8501). */
const CHANGED_PATHS_READ = `diff --name-only --no-renames refs/remotes/origin/main...refs/heads/${BRANCH}`;

/** The queue's merge commit of the pull request, which main on origin holds once it landed. */
const QUEUED = 'queued0eee';

/** GitHub's merge queue in front of `rest`, its pull request at `headSha`: the graphql reads and the enqueue go to it, every other call to `rest`. */
function withMergeQueue(rest: Gh, enqueued: string[][], headSha: () => string): Gh {
  let reads = 0;
  return args => {
    if (args[1] !== 'graphql') return rest(args);
    if (args.some(arg => arg.startsWith('query=mutation'))) {
      enqueued.push([...args]);
      return JSON.stringify({ data: { enqueuePullRequest: { mergeQueueEntry: { state: 'QUEUED', position: 1 } } } });
    }
    const merged = reads++ > 0;
    return JSON.stringify({
      data: { repository: { pullRequest: { id: 'PR_node3', headRefOid: headSha(), merged, mergeCommit: merged ? { oid: QUEUED } : null, mergeQueueEntry: null, timelineItems: { nodes: [] } } } },
    });
  };
}

/** The branch the release tool keeps the release pull request on (T4645). */
const RELEASE = 'release-please--branches--main';

/** The head a catch-up pushes: BRANCH rebased onto MOVED. */
/** The head the fake catch-up answers: merge.ts merges whatever head it names (catch-up.ts keeps the name, T4907). */
const NEXT = 't9-change-2';
const REBASED = 'rebased0ccc';
const CAUGHT_UP: CatchUp = { kind: 'rebased', head: NEXT, sha: REBASED };
const CAUGHT_UP_REFUSED: CatchUp = { kind: 'refused', reason: 'main moved to moved00, which t9-change abc1234 does not contain, and rebasing it onto that tip conflicts' };
/** The release head caught up onto MOVED, on the same branch (release-catch-up.ts, T5055). */
const RELEASE_CAUGHT_UP: CatchUp = { kind: 'rebased', head: 'release-please--branches--main', sha: REBASED };
const RELEASE_REFUSAL = `main moved to moved00, which the release pull request's head abc1234 does not contain, and 5ca1ab1e "feat: b" may change the release notes`;
const RELEASE_REFUSED: CatchUp = { kind: 'refused', reason: RELEASE_REFUSAL };
/** A head the release tool pushed itself while the merge caught up its own. */
const REWRITTEN = 'rewritten0fff';
/** The release head pushed again by the merge, on the same branch, because GitHub held its runs (T5915). */
const RELEASE_REPUSHED: CatchUp = { kind: 'rebased', head: RELEASE, sha: REBASED };
/** The link of the run GitHub holds on a head `heldAt` names. */
const HELD_RUN = `https://github.com/${REPO}/actions/runs/7`;

/** GitHub as `rest` has it, but each head in `held` has a `pull_request` run waiting for a maintainer's approval. */
function withHeldRuns(rest: Gh, held: readonly string[]): Gh {
  return args => {
    const path = args[1] ?? '';
    if (!path.includes('&event=pull_request')) return rest(args);
    const runs = held.some(sha => path.includes(`head_sha=${sha}&`)) ? [{ id: 7, workflow_id: 1, event: 'pull_request', run_number: 1, run_attempt: 1, head_branch: RELEASE, status: 'completed', conclusion: 'action_required' }] : [];
    return JSON.stringify({ workflow_runs: runs });
  };
}

/** The approved head's two work commits, and the same patches as REBASED carries them. */
const APPROVED_WORK: readonly WorkCommit[] = [
  { sha: 'aaaa1111aaaa', subject: 'cli: a', merge: false, patch: 'patch-a' },
  { sha: 'bbbb2222bbbb', subject: 'docs: b', merge: false, patch: 'patch-b' },
];
const REBASED_WORK: readonly WorkCommit[] = [
  { sha: 'cccc3333cccc', subject: 'cli: a', merge: false, patch: 'patch-a' },
  { sha: 'dddd4444dddd', subject: 'docs: b', merge: false, patch: 'patch-b' },
];

/** The git folder as git names it for a linked worktree: absolute on every OS ('C:/repo/.git' is relative on POSIX). */
const GIT_DIR = resolve('/repo/.git');
const RECORD_PATH = join(GIT_DIR, 'local-ci', 'tree-checked.json').replaceAll('\\', '/');
const LOCAL_PROFILE = '"local":{"runner":"tools/ci/local.ts"}';
const RUNNER = 'runner tools/ci/local.ts';

interface FakeGate {
  gate: GateDeps;
  runs: string[];
  written: string[];
}

function fakeGate(local: NonNullable<RunFixture['local']>, log: (line: string) => void): FakeGate {
  const runs: string[] = [];
  const written: string[] = [];
  const answers: Record<string, string> = {
    'rev-parse HEAD': local.checkedOut ?? SHA,
    'status --porcelain': local.status ?? '',
    'rev-parse HEAD^{tree}': 'tree-checked',
    'rev-parse --git-common-dir': GIT_DIR,
  };
  const gate: GateDeps = {
    git: (...args) => {
      const answer = answers[args.join(' ')];
      if (answer === undefined) throw new Error(`unexpected gate git ${args.join(' ')}`);
      return answer;
    },
    exists: path => path.replaceAll('\\', '/') === 'C:/repo/tools/ci/local.ts',
    readText: path => (path.replaceAll('\\', '/') === RECORD_PATH ? (local.record ?? null) : null),
    writeText: (path, text) => written.push(`${path.replaceAll('\\', '/')} ${text}`),
    run: check => {
      runs.push(check.name);
      return { status: local.exit ?? 0, output: 'lint: 1 problem', ms: 2000 };
    },
    now: () => new Date('2026-10-15T10:00:00Z'),
    log,
  };
  return { gate, runs, written };
}

const BRANCH = 't9-change';

/** How git fails a fetch while another worktree of the repo updates the same remote ref (#1452). */
const REF_RACE = 'Command failed: git fetch --quiet origin main\nerror: fetching ref refs/remotes/origin/main failed: incorrect old value provided';

function runFixture(fixture: RunFixture = {}): {
  deps: MergeDeps;
  gitCalls: string[];
  out: string[];
  err: string[];
  ghFor: ReturnType<typeof mock.fn<(token: string) => Gh>>;
  ghWrites: string[][];
  local: FakeGate;
  renamedCallers: ReturnType<typeof mock.fn<MergeDeps['renamedCallers']>>;
  sweep: ReturnType<typeof mock.fn<MergeDeps['sweep']>>;
  clearMerge: ReturnType<typeof mock.fn<MergeDeps['clearMerge']>>;
  clearTaskMerge: ReturnType<typeof mock.fn<MergeDeps['clearTaskMerge']>>;
  pullTask: ReturnType<typeof mock.fn<MergeDeps['pullTask']>>;
  releaseRefusal: ReturnType<typeof mock.fn<MergeDeps['releaseRefusal']>>;
  catchUp: ReturnType<typeof mock.fn<MergeDeps['catchUp']>>;
  releaseCatchUp: ReturnType<typeof mock.fn<MergeDeps['releaseCatchUp']>>;
  releaseRepush: ReturnType<typeof mock.fn<MergeDeps['releaseRepush']>>;
  /** Each step-away and step-back of the step's host share, in turn, with the catch-ups run before it. */
  shareCalls: string[];
  /** Each enqueue call to GitHub's merge queue (fixture `queue`). */
  enqueued: string[][];
  /** Each text the merge wrote to its step status file, in turn (T3364). */
  statusWrites: string[];
} {
  const gitCalls: string[] = [];
  const statusWrites: string[] = [];
  const shareCalls: string[] = [];
  const answers: Record<string, string> = {
    'remote get-url origin': fixture.remote ?? `git@github.com:${REPO}.git`,
    'rev-parse --abbrev-ref HEAD': fixture.checkedOut ?? BRANCH,
    [`fetch --quiet origin ${BRANCH} main`]: '',
    [`rev-parse refs/heads/${BRANCH}`]: fixture.localSha ?? SHA,
    [`rev-parse refs/remotes/origin/${BRANCH}`]: fixture.pushedSha ?? SHA,
    'status --porcelain': fixture.changes ?? '',
    [`reset --quiet --keep refs/remotes/origin/${BRANCH}`]: '',
    [`log --reverse --format=%s refs/remotes/origin/main..${SHA}`]: fixture.subjects ?? 'cli: a\ndocs: b',
    'fetch --quiet origin main': '',
    'rev-parse refs/remotes/origin/main': fixture.mainTip ?? BASE,
    [`merge-base ${SHA} ${BASE}`]: BASE,
    [`merge-base ${REWRITTEN} ${BASE}`]: BASE,
    [`rev-parse ${REWRITTEN}^{tree}`]: 'tree-checked',
    [`merge-base ${SHA} ${MOVED}`]: BASE,
    [`rev-parse ${SHA}^{tree}`]: 'tree-checked',
    'rev-parse main999^{tree}': fixture.mergedTree ?? 'tree-checked',
    [`fetch --quiet origin ${NEXT} main`]: '',
    [`rev-parse refs/heads/${NEXT}`]: REBASED,
    [`rev-parse refs/remotes/origin/${NEXT}`]: REBASED,
    [`log --reverse --format=%s refs/remotes/origin/main..${REBASED}`]: fixture.subjects ?? 'cli: a\ndocs: b',
    [`merge-base ${REBASED} ${MOVED}`]: fixture.rebasedBehind === true ? BASE : MOVED,
    // A held release head pushed again is rebased onto main's tip BASE (T5915).
    [`merge-base ${REBASED} ${BASE}`]: BASE,
    [`rev-parse ${REBASED}^{tree}`]: 'tree-checked',
    'rev-parse --verify --quiet abc1234^{commit}': SHA,
    [`rev-parse --verify --quiet ${SHA}^{commit}`]: SHA,
    [`fetch --quiet origin ${RELEASE} main`]: '',
    [`log --reverse --format=%s refs/remotes/origin/main..${REWRITTEN}`]: 'chore(main): release 1.2.0',
    [`merge-base ${BASE} ${QUEUED}`]: QUEUED,
    ...(fixture.changedPaths === undefined ? {} : { [CHANGED_PATHS_READ]: fixture.changedPaths.join('\n') }),
  };
  const out: string[] = [];
  const err: string[] = [];
  // Main at MOVED reaches GitHub only through a caught-up head: NEXT at REBASED is the pull request's and the run's.
  const caughtUpHead = fixture.mainTip === MOVED;
  // A main that moves during the wait sees the first head's pull request opened, then the caught-up one's.
  const heads: readonly PushedHead[] | undefined = fixture.movesDuringWait === true ? [{ sha: SHA, branch: BRANCH }, { sha: REBASED, branch: NEXT }] : undefined;
  // The release tool opened the release pull request at SHA, and CI ran on its branch.
  // A held head the merge pushed again is the pull request's at REBASED, as a caught-up one is.
  const repushedHead = fixture.heldAt?.includes(fixture.releaseAt ?? SHA) === true;
  const releasePull = fixture.release === undefined ? {} : { openPullSha: fixture.release.open === false ? null : caughtUpHead || repushedHead ? REBASED : (fixture.releaseAt ?? SHA), branch: RELEASE };
  const { gh, writes } = fakeGitHub({ rounds: fixture.rounds ?? [green], openedSha: caughtUpHead ? REBASED : SHA, branch: caughtUpHead ? NEXT : BRANCH, ...(heads === undefined ? {} : { heads }), ...(fixture.openPullSha === undefined ? {} : { openPullSha: fixture.openPullSha }), ...releasePull, ...(fixture.repoLabels === undefined ? {} : { repoLabels: fixture.repoLabels }) });
  let mainReads = 0;
  let mainFetches = 0;
  let raced = fixture.racedFetches ?? 0;
  const local = fakeGate(fixture.local ?? {}, line => out.push(line));
  const enqueued: string[][] = [];
  const held = withHeldRuns(gh, fixture.heldAt ?? []);
  const github = fixture.queue === true || fixture.release?.queue === true ? withMergeQueue(held, enqueued, () => releaseSha) : held;
  const ghFor = mock.fn((_token: string): Gh => github);
  const renamedCallers = mock.fn((_base: string, _tip: string, _repo: string): string | null => fixture.renamedCallers ?? null);
  const sweep = mock.fn<MergeDeps['sweep']>(() => undefined);
  const clearMerge = mock.fn<MergeDeps['clearMerge']>(() => Promise.resolve(fixture.clearance ?? { kind: 'approved', by: 'lead' }));
  const clearTaskMerge = mock.fn<MergeDeps['clearTaskMerge']>(() => Promise.resolve(fixture.clearance ?? { kind: 'approved', by: 'lead' }));
  const pullTask = mock.fn<MergeDeps['pullTask']>(() => Promise.resolve(fixture.task === null ? undefined : (fixture.task ?? TASK)));
  const releaseRefusal = mock.fn<MergeDeps['releaseRefusal']>(() => fixture.release?.refusal ?? null);
  const releaseQueued = fixture.release?.queue === true || fixture.releaseQueued === true;
  const releaseProfile = fixture.release === undefined && !releaseQueued ? '' : `,"release":{"head":"${RELEASE}","changelog":"CHANGELOG.md"${releaseQueued ? ',"queue":true' : ''}}`;
  const answersOfCatchUp = fixture.catchUp ?? [CAUGHT_UP_REFUSED];
  let caughtUp = 0;
  // Main as the last catch-up left it: at the tip it says main moved to, until the next one goes through.
  let movedTo: string | null = null;
  const noteMove = (answer: CatchUp): CatchUp => {
    movedTo = answer.kind === 'moved' ? answer.tip : null;
    return answer;
  };
  const catchUp = mock.fn<MergeDeps['catchUp']>(() => noteMove(answersOfCatchUp[Math.min(caughtUp++, answersOfCatchUp.length - 1)] ?? CAUGHT_UP_REFUSED));
  // The release branch as origin has it: the release tool's SHA (or the head it wrote again), until a catch-up pushes it.
  let releaseSha = fixture.releaseAt ?? SHA;
  const answersOfReleaseCatchUp = fixture.releaseCatchUp ?? [RELEASE_REFUSED];
  let releaseCaughtUp = 0;
  const releaseCatchUp = mock.fn<MergeDeps['releaseCatchUp']>(() => {
    const answer = answersOfReleaseCatchUp[Math.min(releaseCaughtUp++, answersOfReleaseCatchUp.length - 1)] ?? RELEASE_REFUSED;
    if (answer.kind === 'rebased') releaseSha = fixture.releaseRewritten ?? answer.sha;
    return noteMove(answer);
  });
  const answersOfReleaseRepush = fixture.releaseRepush ?? [RELEASE_REPUSHED];
  let releaseRepushed = 0;
  const releaseRepush = mock.fn<MergeDeps['releaseRepush']>(() => {
    const answer = answersOfReleaseRepush[Math.min(releaseRepushed++, answersOfReleaseRepush.length - 1)] ?? RELEASE_REPUSHED;
    if (answer.kind === 'rebased') releaseSha = answer.sha;
    return noteMove(answer);
  });
  const deps: MergeDeps = {
    git: (...args) => {
      const key = args.join(' ');
      gitCalls.push(key);
      if (movedTo !== null && key === 'rev-parse refs/remotes/origin/main') return movedTo;
      if (fixture.movesDuringWait === true && key === 'rev-parse refs/remotes/origin/main') return mainReads++ === 0 ? BASE : MOVED;
      if (key === `rev-parse refs/remotes/origin/${RELEASE}`) return releaseSha;
      if (key === 'fetch --quiet origin main' && ++mainFetches >= 3 && raced > 0) {
        raced -= 1;
        throw new Error(REF_RACE);
      }
      const answer = answers[key];
      if (answer === undefined) throw new Error(`unexpected git ${key}`);
      return answer;
    },
    profiles: parseProfiles(`{"${REPO}":{"main":"main","gate":"${fixture.local === undefined ? 'ci' : 'local'}","checks":["gates","test"],"regenerated":["out/"],${LOCAL_PROFILE}${releaseProfile}${fixture.queue === true ? ',"queue":true' : ''}${fixture.shortPush === true ? ',"mergeChecks":"changed"' : ''}}}`),
    credential: () => fixture.credential ?? { kind: 'found', secret: GH_SECRET },
    ghFor,
    waiter: fakeWaiter(),
    gate: local.gate,
    renamedCallers,
    sweep,
    clearMerge,
    clearTaskMerge,
    pullTask,
    releaseRefusal,
    catchUp,
    releaseCatchUp,
    releaseRepush,
    workOf: (rev) => (fixture.work ?? { [SHA]: APPROVED_WORK, [REBASED]: REBASED_WORK })[rev] ?? [],
    landedOf: (rev) => fixture.landed?.[rev] ?? [],
    share: {
      away: () => {
        gitCalls.push('share away');
        shareCalls.push(`away after ${catchUp.mock.callCount()} catch-up(s)`);
        return Promise.resolve(fixture.away ?? true);
      },
      back: small => {
        gitCalls.push('share back');
        shareCalls.push(`${small === true ? 'small ' : ''}back after ${catchUp.mock.callCount()} catch-up(s)`);
        return Promise.resolve(fixture.lostShare ?? null);
      },
    },
    // The turn's wait goes into the git calls, as the share's calls do, so a spec sees where each falls among the reads.
    turn: {
      proving: () => {
        gitCalls.push('turn proving');
      },
      wait: () => {
        gitCalls.push('turn wait');
        return Promise.resolve();
      },
      held: () => true,
      stepAside: () => undefined,
      stepIn: () => undefined,
      beat: () => undefined,
      end: () => undefined,
    },
    scrubRules: () => Promise.resolve(fixture.scrubRules ?? GENERIC_RULES),
    stepStatus: (repo, head) => stepStatus(repo, head, () => Date.parse('2026-10-15T10:00:00Z'), text => statusWrites.push(text)),
    out: line => out.push(line),
    err: line => err.push(line),
  };
  return { deps, gitCalls, out, err, ghFor, ghWrites: writes, local, renamedCallers, sweep, clearMerge, clearTaskMerge, pullTask, releaseRefusal, catchUp, releaseCatchUp, releaseRepush, shareCalls, enqueued, statusWrites };
}

const ARGS: MergeArgs = { dir: 'C:/repo', head: BRANCH, timeoutMin: 10, intervalS: 60, noteFile: null, approved: null, release: null, preflight: false };
/** What `ship.ts merge` says once the lead's approval cleared the head (T2788). */
const APPROVED_LINE = `merge of ${BRANCH} abc1234de: approved by lead`;

test('clears the pushed head on the approval --approved names, saying who approved it (T2788)', async () => {
  const { deps, out, clearMerge } = runFixture();
  assert.equal(await runMerge({ ...ARGS, approved: 'abc1234' }, deps), 0);
  assert.deepEqual(clearMerge.mock.calls.map(call => call.arguments), [[BRANCH, SHA, 'abc1234']]);
  assert.equal(out[0], APPROVED_LINE);
});

test("a root team's lead clears its own merge and says so", async () => {
  const { deps, out } = runFixture({ clearance: { kind: 'self' } });
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.equal(out[0], `merge of ${BRANCH} abc1234de: the caller's own, a root team's lead`);
});

test('a merge without the approval of its head is refused before the token is read or any GitHub call', async () => {
  let tokenReads = 0;
  const { deps, out, err, ghFor, renamedCallers } = runFixture({ clearance: { kind: 'refused', reason: 'T9 has no approval of abc1234de by lead' } });
  const counted: MergeDeps = {
    ...deps,
    credential: () => {
      tokenReads += 1;
      return deps.credential();
    },
  };
  assert.equal(await runMerge(ARGS, counted), 1);
  assert.deepEqual([out, err], [[], ['REFUSED T9 has no approval of abc1234de by lead']]);
  assert.equal(tokenReads, 0);
  assert.equal(renamedCallers.mock.callCount(), 0);
  assert.equal(ghFor.mock.callCount(), 0);
});

test("a ship's own merge asks no clearance: the ship cleared its head before it pushed", async () => {
  const { deps, out, clearMerge } = runFixture({ clearance: { kind: 'refused', reason: 'never asked' } });
  assert.deepEqual(await mergeBranch(['C:/repo', '--head', BRANCH], () => deps), { kind: 'done', code: 0 });
  assert.equal(clearMerge.mock.callCount(), 0);
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
});

test('a ci merge writes its pull request, then each read of its checks with its verdict, to its step status (T3364)', async () => {
  const { deps, statusWrites } = runFixture({ rounds: [[['gates', 'completed', 'success'], ['test', 'in_progress', null]], green] });
  assert.equal(await runMerge(ARGS, deps), 0);
  const merges = statusWrites.map((text): unknown => JSON.parse(text));
  const block = { pr: 3, url: `https://github.com/${REPO}/pull/3`, repo: REPO, head: SHA };
  const check = (name: string, status: string, conclusion: string | null): object => ({ name, status, conclusion, startedAt: null, completedAt: null, url: null });
  const passed = [check('gates', 'completed', 'success'), check('test', 'completed', 'success')];
  assert.deepEqual(merges, [
    { merge: { ...block, checkedAt: null, checks: [], verdict: null } },
    { merge: { ...block, checkedAt: '2026-10-15T10:00:00.000Z', checks: [check('gates', 'completed', 'success'), check('test', 'in_progress', null)], verdict: 'waiting' } },
    { merge: { ...block, checkedAt: '2026-10-15T10:00:00.000Z', checks: passed, verdict: 'passed' } },
  ]);
});

test('a merge on the local gate writes only its pull request to its step status: it reads no GitHub checks', async () => {
  const { deps, statusWrites } = runFixture({ local: {} });
  await runMerge(ARGS, deps);
  assert.deepEqual(statusWrites.map((text): unknown => JSON.parse(text)), [{ merge: { pr: 3, url: `https://github.com/${REPO}/pull/3`, repo: REPO, head: SHA, checkedAt: null, checks: [], verdict: null } }]);
});

test('merges the pushed head of a repo found from its origin remote, with the token from the keychain', async () => {
  const { deps, gitCalls, out, err, ghFor } = runFixture();
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(err, []);
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
  assert.equal(ghFor.mock.calls[0]?.arguments[0], GH_SECRET);
  assert.equal(gitCalls[1], `fetch --quiet origin ${BRANCH} main`);
  assert.ok(!gitCalls.includes('rev-parse --abbrev-ref HEAD'), 'an explicit --head is not second-guessed');
});

test("on a merge queue repo, a head whose checks passed is enqueued at its sha with no landing turn and no merge call, and lands at the queue's commit (T3386)", async () => {
  const { deps, gitCalls, out, err, ghWrites, enqueued, sweep } = runFixture({ queue: true });
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(err, []);
  assert.equal(enqueued.length, 1);
  assert.ok(enqueued[0]?.includes(`head=${SHA}`), 'the queue takes the checked head only');
  assert.ok(!gitCalls.includes('turn wait'), 'the queue orders the landings, so no landing turn is waited for');
  assert.deepEqual(ghWrites.filter(write => write.some(arg => arg.endsWith('/merge'))), []);
  assert.ok(out.includes(`enqueued #3 at ${SHA.slice(0, 7)} in the merge queue`));
  assert.equal(out.at(-1), `MERGED #3 into main, now at ${QUEUED.slice(0, 7)}`);
  assert.equal(sweep.mock.callCount(), 1);
});

test('without the merge queue, a head whose checks passed waits for its landing turn and merges through the merge call', async () => {
  const { deps, gitCalls, ghWrites, enqueued } = runFixture();
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.ok(gitCalls.includes('turn wait'));
  assert.deepEqual(enqueued, []);
  assert.equal(ghWrites.filter(write => write.some(arg => arg.endsWith('/merge'))).length, 1);
});

test('without --head it merges the branch checked out in the repo dir', async () => {
  const { deps, gitCalls, out } = runFixture();
  assert.equal(await runMerge({ ...ARGS, head: null }, deps), 0);
  assert.deepEqual(gitCalls.slice(1, 3), ['rev-parse --abbrev-ref HEAD', `fetch --quiet origin ${BRANCH} main`]);
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
});

test('refuses a head that is not pushed, an empty range or a repo with no profile, before any GitHub call', async () => {
  for (const [fixture, message] of [
    [{ pushedSha: 'other' }, new RegExp(`${BRANCH} abc1234 is not pushed: push it first`)],
    [{ subjects: '' }, new RegExp(`${BRANCH} has nothing that main lacks`)],
    [{ remote: 'git@github.com:Owner/unknown.git' }, /no check list for Owner\/unknown/],
  ] as const) {
    const { deps, ghFor } = runFixture(fixture);
    await assert.rejects(runMerge(ARGS, deps), message);
    assert.equal(ghFor.mock.callCount(), 0);
  }
});

/** A local head a killed merge left: the pushed SHA's two work commits replayed under new shas, never pushed (T7044). */
const REPLAY = 'replay0aaa';
const REPLAY_WORK = { [SHA]: APPROVED_WORK, [REPLAY]: REBASED_WORK };
const RESET = `reset --quiet --keep refs/remotes/origin/${BRANCH}`;

test('a local head that only replays the pushed head patch for patch is reset to it and merged (T7044)', async () => {
  const { deps, gitCalls, out, err } = runFixture({ localSha: REPLAY, work: REPLAY_WORK });
  assert.equal(await runMerge({ ...ARGS, approved: 'abc1234' }, deps), 0);
  assert.deepEqual(err, []);
  assert.ok(gitCalls.includes(RESET));
  assert.ok(out.includes(`resumed ${BRANCH} at the pushed abc1234: the local replay0 replayed its 2 work commit(s) unpushed`));
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
});

test('a local head that differs from the pushed one in work, is not checked out or has changes is refused and never reset (T7044)', async () => {
  const notPushed = `${BRANCH} replay0 is not pushed: push it first`;
  const replay = 'it replays the pushed abc1234 patch for patch';
  for (const [fixture, message] of [
    [{ localSha: REPLAY, work: { [SHA]: APPROVED_WORK, [REPLAY]: [...REBASED_WORK, { sha: 'eeee5555eeee', subject: 'cli: c', merge: false, patch: 'patch-c' }] } }, notPushed],
    [{ localSha: REPLAY, work: { [SHA]: APPROVED_WORK, [REPLAY]: [] } }, notPushed],
    [{ localSha: REPLAY, work: REPLAY_WORK, checkedOut: 'other-branch' }, `${notPushed} (${replay}, but is not checked out in the repo dir)`],
    [{ localSha: REPLAY, work: REPLAY_WORK, changes: ' M src/a.ts' }, `${notPushed} (${replay}, but the repo dir has changes)`],
  ] as const) {
    const { deps, gitCalls, ghFor } = runFixture(fixture);
    await assert.rejects(runMerge(ARGS, deps), { message });
    assert.ok(!gitCalls.includes(RESET));
    assert.equal(ghFor.mock.callCount(), 0);
  }
});

test('refuses main itself or a detached HEAD as the head, before any fetch or GitHub call', async () => {
  for (const [args, fixture, message] of [
    [{ ...ARGS, head: 'main' }, {}, /main is the branch merged into: ship a change branch/],
    [{ ...ARGS, head: null }, { checkedOut: 'main' }, /main is the branch merged into: ship a change branch/],
    [{ ...ARGS, head: null }, { checkedOut: 'HEAD' }, /detached HEAD: pass --head <branch>/],
  ] as const) {
    const { deps, gitCalls, ghFor } = runFixture(fixture);
    await assert.rejects(runMerge(args, deps), message);
    assert.ok(!gitCalls.some(call => call.startsWith('fetch')));
    assert.equal(ghFor.mock.callCount(), 0);
  }
});

test('asks the renamed-callers gate about main as fetched and the pushed head of the repo merged', async () => {
  const { deps, renamedCallers } = runFixture();
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(
    renamedCallers.mock.calls.map(call => call.arguments),
    [['refs/remotes/origin/main', SHA, REPO]],
  );
});

test('a renamed command a consumer still calls is refused before the token is read or any GitHub call', async () => {
  const refusal = 'this change renames teamrig heavy to queue while 1 consumer file(s) still call only the old name: move them (or name both) and merge again\n  C:/api/.husky/run-checks.sh:4 teamrig heavy -> queue';
  let tokenReads = 0;
  const { deps, out, err, ghFor } = runFixture({ renamedCallers: refusal });
  const counted: MergeDeps = {
    ...deps,
    credential: () => {
      tokenReads += 1;
      return deps.credential();
    },
  };
  assert.equal(await runMerge(ARGS, counted), 1);
  assert.deepEqual(err, [`REFUSED ${refusal}`]);
  assert.deepEqual(out, [APPROVED_LINE]);
  assert.equal(tokenReads, 0);
  assert.equal(ghFor.mock.callCount(), 0);
});

test('without a stored token it says how to store one and makes no GitHub call', async () => {
  const { deps, err, ghFor } = runFixture({ credential: { kind: 'missing' } });
  assert.equal(await runMerge(ARGS, deps), 1);
  assert.match(err[0] ?? '', /teamrig-ship-gh: not stored/);
  assert.equal(ghFor.mock.callCount(), 0);
});

test('a refused merge exits 1 with the reason', async () => {
  const { deps, err } = runFixture({ rounds: [[['gates', 'completed', 'cancelled'], ['test', 'completed', 'success']]] });
  assert.equal(await runMerge(ARGS, deps), 1);
  assert.deepEqual(err, ['REFUSED failed: gates (cancelled)']);
});

test('a branch main moved past that cannot catch up is refused before any pull request; a merge onto a moved main exits 1 after MERGED', async () => {
  const stale = runFixture({ mainTip: MOVED });
  assert.equal(await runMerge(ARGS, stale.deps), 1);
  assert.deepEqual(stale.err, [`REFUSED ${CAUGHT_UP_REFUSED.kind === 'refused' ? CAUGHT_UP_REFUSED.reason : ''}`]);
  assert.deepEqual(stale.out, [APPROVED_LINE]);
  assert.equal(stale.ghWrites.length, 0);

  const drifted = runFixture({ mergedTree: 'tree-other' });
  assert.equal(await runMerge(ARGS, drifted.deps), 1);
  assert.equal(drifted.out.at(-1), 'MERGED #3 into main, now at main999');
  assert.match(drifted.err[0] ?? '', /^DRIFTED main moved just before the merge: main999 is not the tree the checks passed on abc1234/);
});

test('a drift check whose fetch lost a race keeps the merge a success: retried once it compares, else it says it could not run (#1452)', async () => {
  const once = runFixture({ racedFetches: 1 });
  assert.equal(await runMerge(ARGS, once.deps), 0);
  assert.equal(once.out.at(-1), 'MERGED #3 into main, now at main999');
  assert.deepEqual(once.err, []);

  const twice = runFixture({ racedFetches: 2 });
  assert.equal(await runMerge(ARGS, twice.deps), 0);
  assert.equal(twice.out.at(-1), 'MERGED #3 into main, now at main999');
  assert.deepEqual(twice.err, [
    `UNCHECKED the drift check could not run: could not compare main999 with the checked abc1234: ${REF_RACE}; check by hand that main999 holds the tree the checks passed on`,
  ]);
  assert.equal(twice.sweep.mock.callCount(), 1, 'a landed merge sweeps its head as usual');
});

test('a head main moved past while the merge waited is caught up and the head catch-up names merges (T2809)', async () => {
  const { deps, out, err, catchUp, sweep, gitCalls } = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(err, []);
  assert.deepEqual(
    catchUp.mock.calls.map(call => call.arguments[0]),
    [{ head: BRANCH, tip: MOVED, main: 'main', regenerated: ['out/'] }],
  );
  assert.ok(gitCalls.includes(`fetch --quiet origin ${NEXT} main`), 'the second run reads the new head as pushed');
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
  assert.deepEqual(sweep.mock.calls.map(call => call.arguments[0]), [{ repo: REPO, head: NEXT, sha: REBASED }]);
});

test('a caught-up head merges on the approval of the head it was caught up from, asking no clearance of its own (T2809)', async () => {
  const { deps, out, err, clearMerge } = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge({ ...ARGS, approved: 'abc1234' }, deps), 0);
  assert.deepEqual(err, []);
  assert.deepEqual(clearMerge.mock.calls.map(call => call.arguments), [[BRANCH, SHA, 'abc1234']]);
  assert.deepEqual(out.slice(0, 2), [APPROVED_LINE, `merge of ${NEXT} rebased0c: caught up from ${BRANCH} abc1234de, approved by lead`]);
});

test('a commit added to the branch while the merge waited is refused at its catch-up, not merged on the old approval (T4710)', async () => {
  const extra: WorkCommit = { sha: 'eeee5555eeee', subject: 'cli: c', merge: false, patch: 'patch-c' };
  const { deps, out, err, clearMerge, ghFor } = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP], work: { [SHA]: APPROVED_WORK, [REBASED]: [...REBASED_WORK, extra] } });
  assert.equal(await runMerge({ ...ARGS, approved: 'abc1234' }, deps), 1);
  assert.deepEqual(err, ['REFUSED the head rebased0c is not the approved abc1234de rebased: added eeee5555e "cli: c". Ask for approval of the new head, naming it']);
  assert.deepEqual(out, [APPROVED_LINE]);
  assert.deepEqual(clearMerge.mock.calls.map(call => call.arguments), [[BRANCH, SHA, 'abc1234']]);
  assert.equal(ghFor.mock.callCount(), 1, 'only the first head reaches GitHub');
});

test('a merge run again on the head its catch-up pushed, after GitHub failed the merge call, clears on the approval of the head it was caught up from (#1450)', async () => {
  const { deps, out, err, clearMerge, catchUp } = runFixture({ mainTip: MOVED });
  assert.equal(await runMerge({ ...ARGS, head: NEXT, approved: 'abc1234' }, deps), 0, err.join('\n'));
  assert.deepEqual(clearMerge.mock.calls.map(call => call.arguments), [[NEXT, SHA, 'abc1234']]);
  assert.equal(out[0], `merge of ${NEXT} rebased0c: carries the approved abc1234de's 2 work commit(s), patch for patch, approved by lead`);
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
  assert.equal(catchUp.mock.callCount(), 0);
});

test("a head stacked on a parent that merged first, caught up past the parent's work, clears on the approval of the stacked head (T3343)", async () => {
  const parent: WorkCommit = { sha: 'ffff6666ffff', subject: 'core: parent', merge: false, patch: 'patch-p' };
  const { deps, out, err, clearMerge } = runFixture({ mainTip: MOVED, work: { [SHA]: [parent, ...APPROVED_WORK], [REBASED]: REBASED_WORK }, landed: { [SHA]: [parent] } });
  assert.equal(await runMerge({ ...ARGS, head: NEXT, approved: 'abc1234' }, deps), 0, err.join('\n'));
  assert.deepEqual(clearMerge.mock.calls.map(call => call.arguments), [[NEXT, SHA, 'abc1234']]);
  assert.equal(out[0], `merge of ${NEXT} rebased0c: carries the approved abc1234de's 2 work commit(s), patch for patch, approved by lead`);
});

test("a stacked head's parent commit that main does not hold still counts, so a head without it is refused (T3343)", async () => {
  const parent: WorkCommit = { sha: 'ffff6666ffff', subject: 'core: parent', merge: false, patch: 'patch-p' };
  const { deps, err, clearMerge } = runFixture({ mainTip: MOVED, work: { [SHA]: [parent, ...APPROVED_WORK], [REBASED]: REBASED_WORK } });
  assert.equal(await runMerge({ ...ARGS, head: NEXT, approved: 'abc1234' }, deps), 1);
  assert.deepEqual(err, ['REFUSED the head rebased0c is not the approved abc1234de rebased: dropped ffff6666f "core: parent". Ask for approval of the new head, naming it']);
  assert.equal(clearMerge.mock.callCount(), 0);
});

test('a commit added on top of the head a catch-up pushed is refused before any clearance or GitHub call (#1450)', async () => {
  const extra: WorkCommit = { sha: 'eeee5555eeee', subject: 'cli: c', merge: false, patch: 'patch-c' };
  const { deps, err, clearMerge, ghFor } = runFixture({ mainTip: MOVED, work: { [SHA]: APPROVED_WORK, [REBASED]: [...REBASED_WORK, extra] } });
  assert.equal(await runMerge({ ...ARGS, head: NEXT, approved: 'abc1234' }, deps), 1);
  assert.deepEqual(err, ['REFUSED the head rebased0c is not the approved abc1234de rebased: added eeee5555e "cli: c". Ask for approval of the new head, naming it']);
  assert.equal(clearMerge.mock.callCount(), 0);
  assert.equal(ghFor.mock.callCount(), 0);
});

test('a head refused clearance is never caught up, even when main moved past it', async () => {
  const { deps, err, catchUp, ghFor } = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP], clearance: { kind: 'refused', reason: 'T9 has no approval of abc1234de by lead' } });
  assert.equal(await runMerge(ARGS, deps), 1);
  assert.deepEqual(err, ['REFUSED T9 has no approval of abc1234de by lead']);
  assert.equal(catchUp.mock.callCount(), 0);
  assert.equal(ghFor.mock.callCount(), 0);
});

test('without --head the caught-up head is the branch checked out; a ship merge gets the move back and catches nothing up', async () => {
  const checkedOut = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge({ ...ARGS, head: null }, checkedOut.deps), 0);
  assert.deepEqual(checkedOut.catchUp.mock.calls[0]?.arguments[0], { head: BRANCH, tip: MOVED, main: 'main', regenerated: ['out/'] });

  const shipped = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
  assert.equal((await mergeBranch(['C:/repo', '--head', BRANCH], () => shipped.deps)).kind, 'moved');
  assert.equal(shipped.catchUp.mock.callCount(), 0);
});

const HOUR = 60 * MINUTE;

/** The fixture's deps on a clock an hour on for each catch-up run so far, so each move reads the merge an hour older. */
function hourPerCatchUp(fixture: ReturnType<typeof runFixture>): MergeDeps {
  return { ...fixture.deps, waiter: { now: () => fixture.catchUp.mock.callCount() * HOUR, sleep: () => Promise.resolve() } };
}

/** hourPerCatchUp's deps, each take-back of the host share waiting the whole bound in line first. */
function waitingInLine(fixture: ReturnType<typeof runFixture>): MergeDeps {
  const { share } = fixture.deps;
  let lineMs = 0;
  return {
    ...fixture.deps,
    waiter: { now: () => fixture.catchUp.mock.callCount() * HOUR + lineMs, sleep: () => Promise.resolve() },
    share: {
      away: () => share.away(),
      back: () => {
        lineMs += MERGE_MOVING_MS;
        return share.back();
      },
    },
  };
}

test(`main moving past each caught-up head goes on catching it up, until a move at ${MERGE_MOVING_MS / HOUR} h of the merge's own time is refused (T5134)`, async () => {
  const fixture = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP], rebasedBehind: true });
  assert.equal(await runMerge(ARGS, hourPerCatchUp(fixture)), 1);
  assert.deepEqual(
    fixture.catchUp.mock.calls.map(call => call.arguments[0].head),
    [BRANCH, NEXT, NEXT],
  );
  assert.deepEqual(fixture.err, [`REFUSED main moved to moved00, which ${NEXT} rebased does not contain: rebase ${NEXT} onto origin/main, push it and run merge again (main moved 4 times in 180 min of this merge's own time, past its 180 min bound: run merge again)`]);
  assert.equal(fixture.sweep.mock.callCount(), 0);
});

test('the wait in the host line for the share is left out of the bound, so a merge that waited past it still lands (T8152)', async () => {
  const fixture = runFixture({ mainTip: MOVED, catchUp: [MOVED_AGAIN, MOVED_AGAIN, CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, waitingInLine(fixture)), 0, fixture.err.join('\n'));
  assert.equal(fixture.catchUp.mock.callCount(), 3);
  assert.equal(fixture.out.at(-1), 'MERGED #3 into main, now at main999');
});

/** The fixture's deps on a clock only the waits for the landing turn move, each by the whole bound. */
function waitingForTurn(fixture: ReturnType<typeof runFixture>): MergeDeps {
  const { turn } = fixture.deps;
  let turnMs = 0;
  return {
    ...fixture.deps,
    waiter: { now: () => turnMs, sleep: () => Promise.resolve() },
    turn: {
      ...turn,
      wait: (log, ask) => {
        turnMs += MERGE_MOVING_MS;
        return turn.wait(log, ask);
      },
    },
  };
}

test('the wait for the landing turn behind older merges is left out of the bound, so a merge that waited past it still lands (T8230)', async () => {
  const fixture = runFixture({ movesDuringWait: true, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, waitingForTurn(fixture)), 0, fixture.err.join('\n'));
  assert.equal(fixture.catchUp.mock.callCount(), 1);
  assert.equal(fixture.out.at(-1), 'MERGED #3 into main, now at main999');
});

/** Checks whose macOS-like `test` job reads `status` once, three hours before the next read finds them green. */
const slowTest = (status: string): readonly (readonly JobState[])[] => [[['gates', 'completed', 'success'], ['test', status, null]], green];
/** Polls once in the whole bound. */
const SLOW_POLL: MergeArgs = { ...ARGS, timeoutMin: 2 * (MERGE_MOVING_MS / MINUTE), intervalS: MERGE_MOVING_MS / 1000 };

test('the wait for a runner while the unfinished checks are only queued is left out of the bound (T8230)', async () => {
  const fixture = runFixture({ rounds: slowTest('queued'), movesDuringWait: true, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge(SLOW_POLL, fixture.deps), 0, fixture.err.join('\n'));
  assert.equal(fixture.deps.waiter.now(), MERGE_MOVING_MS);
  assert.equal(fixture.out.at(-1), 'MERGED #3 into main, now at main999');
});

test("a running check's time is the merge's own, so a move past the bound is refused (T8230)", async () => {
  const fixture = runFixture({ rounds: slowTest('in_progress'), movesDuringWait: true, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge(SLOW_POLL, fixture.deps), 1);
  assert.equal(fixture.catchUp.mock.callCount(), 0);
  assert.match(fixture.err.join('\n'), /main moved 1 times in 180 min of this merge's own time, past its 180 min bound/);
});

test('a merge that waits in the host line, for its turn and for a runner is still refused once its own time reaches the bound (T8230)', async () => {
  const fixture = runFixture({ rounds: slowTest('queued'), movesDuringWait: true, catchUp: [MOVED_AGAIN] });
  const { share, turn } = fixture.deps;
  let othersMs = 0;
  const wait = (ms: number): void => {
    othersMs += ms;
  };
  const deps: MergeDeps = {
    ...fixture.deps,
    waiter: { now: () => fixture.catchUp.mock.callCount() * HOUR + othersMs, sleep: async ms => { wait(ms); } },
    share: {
      away: () => share.away(),
      back: () => {
        wait(MERGE_MOVING_MS);
        return share.back();
      },
    },
    turn: {
      ...turn,
      wait: (log, ask) => {
        wait(MERGE_MOVING_MS);
        return turn.wait(log, ask);
      },
    },
  };
  assert.equal(await runMerge(SLOW_POLL, deps), 1);
  assert.equal(fixture.catchUp.mock.callCount(), MERGE_MOVING_MS / HOUR);
  assert.match(fixture.err.join('\n'), /main moved 4 times in 180 min of this merge's own time, past its 180 min bound/);
});

test('a merge that waits in the host line is still refused once its own time reaches the bound (T8152)', async () => {
  const fixture = runFixture({ mainTip: MOVED, catchUp: [MOVED_AGAIN] });
  assert.equal(await runMerge(ARGS, waitingInLine(fixture)), 1);
  assert.equal(fixture.catchUp.mock.callCount(), MERGE_MOVING_MS / HOUR);
  assert.match(fixture.err.join('\n'), /main moved 4 times in 180 min of this merge's own time, past its 180 min bound/);
});

test('a merge main moves past five times lands, each clean catch-up going on with no count of moves (T5134)', async () => {
  const { deps, out, err, catchUp, sweep } = runFixture({ mainTip: MOVED, catchUp: [MOVED_AGAIN, MOVED_AGAIN, MOVED_AGAIN, MOVED_AGAIN, CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, deps), 0, err.join('\n'));
  assert.equal(catchUp.mock.callCount(), 5);
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
  assert.deepEqual(sweep.mock.calls.map(call => call.arguments[0]), [{ repo: REPO, head: NEXT, sha: REBASED }]);
});

test('a catch-up after clean moves that finds the patches changed is refused at once with its reason (T5134)', async () => {
  const changed: CatchUp = { kind: 'refused', reason: `main moved to again00, which ${BRANCH} abc1234 does not contain, and its rebase onto that tip changed the patch of aaaa1111a "cli: a"` };
  const { deps, err, catchUp, ghWrites } = runFixture({ mainTip: MOVED, catchUp: [MOVED_AGAIN, MOVED_AGAIN, changed] });
  assert.equal(await runMerge(ARGS, deps), 1);
  assert.equal(catchUp.mock.callCount(), 3);
  assert.deepEqual(err, [`REFUSED ${changed.reason}`]);
  assert.equal(ghWrites.length, 0);
});

/** `ship.ts merge --release` on the release task T7, approved at SHA (T4645). */
const RELEASE_ARGS: MergeArgs = { ...ARGS, head: null, release: 'T7', approved: 'abc1234' };

test('--release names the release task, and takes neither --head nor --note-file (T4645)', () => {
  assert.equal(parseArgs(['C:/repo', '--release', 'T7']).release, 'T7');
  assert.throws(() => parseArgs(['C:/repo', '--release', 'seven']), /usage: ship\.ts merge/);
  assert.throws(() => parseArgs(['C:/repo', '--release', 'T7', '--head', RELEASE]), /--release merges the branch repos\.json names for the release pull request, so it takes no --head/);
  assert.throws(() => parseArgs(['C:/repo', '--note-file', 'C:/pr.md', '--release', 'T7']), /--release opens no pull request, so it takes no --note-file/);
});

test("the release pull request merges on its release task's approval, its head read from origin alone (T4645)", async () => {
  const { deps, gitCalls, out, err, clearMerge, clearTaskMerge, releaseRefusal, ghWrites, sweep } = runFixture({ release: {} });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 0, err.join('\n'));
  assert.deepEqual(clearTaskMerge.mock.calls.map(call => call.arguments), [['T7', SHA, 'abc1234']]);
  assert.equal(clearMerge.mock.callCount(), 0, 'the release branch names no task to clear on');
  assert.deepEqual(releaseRefusal.mock.calls.map(call => call.arguments.slice(1)), [[{ head: RELEASE, changelog: 'CHANGELOG.md', queue: false }, SHA]]);
  assert.equal(out[0], `merge of the release pull request ${RELEASE} abc1234de: approved by lead on T7`);
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
  assert.ok(!gitCalls.some(call => call === 'rev-parse --abbrev-ref HEAD' || call.startsWith('rev-parse refs/heads/')), 'no local branch is read');
  assert.ok(!ghWrites.some(args => args[1] === `repos/${REPO}/pulls`), 'it opens no pull request');
  assert.deepEqual(sweep.mock.calls.map(call => call.arguments[0]), [{ repo: REPO, head: RELEASE, sha: SHA }]);
});

test("a release pull request repos.json lands through the merge queue is enqueued at its sha with no landing turn and no merge call (T5853)", async () => {
  const { deps, gitCalls, out, err, ghWrites, enqueued } = runFixture({ release: { queue: true } });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 0, err.join('\n'));
  assert.equal(enqueued.length, 1);
  assert.ok(enqueued[0]?.includes(`head=${SHA}`), 'the queue takes the approved head only');
  assert.ok(!gitCalls.includes('turn wait'), 'the queue orders the landings, so no landing turn is waited for');
  assert.deepEqual(ghWrites.filter(write => write.some(arg => arg.endsWith('/merge'))), []);
  assert.equal(out.at(-1), `MERGED #3 into main, now at ${QUEUED.slice(0, 7)}`);
});

test("the release pull request's queue leaves the repo's own pull requests on the direct merge (T5853)", async () => {
  const { deps, err, gitCalls, ghWrites, enqueued } = runFixture({ releaseQueued: true });
  assert.equal(await runMerge(ARGS, deps), 0, err.join('\n'));
  assert.ok(gitCalls.includes('turn wait'));
  assert.deepEqual(enqueued, []);
  assert.equal(ghWrites.filter(write => write.some(arg => arg.endsWith('/merge'))).length, 1);
});

test('a release pull request that is not open is refused, never opened by the merge (T4645)', async () => {
  const { deps, err, ghWrites } = runFixture({ release: { open: false } });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 1);
  assert.deepEqual(err, [`REFUSED no open pull request from ${RELEASE} into main: the release tool opens it, never a merge`]);
  assert.deepEqual(ghWrites, []);
});

test('a release head holding more than a release, or refused clearance, stops before the token is read or any GitHub call (T4645)', async () => {
  const notRelease = 'src/cli/main.ts is not a version file nor the changelog: the release pull request holds only a release';
  const changed = runFixture({ release: { refusal: notRelease } });
  assert.equal(await runMerge(RELEASE_ARGS, changed.deps), 1);
  assert.deepEqual(changed.err, [`REFUSED ${notRelease}`]);
  assert.equal(changed.clearTaskMerge.mock.callCount(), 0);
  assert.equal(changed.ghFor.mock.callCount(), 0);

  const unapproved = runFixture({ release: {}, clearance: { kind: 'refused', reason: 'T7 has no approval of abc1234de by lead' } });
  assert.equal(await runMerge(RELEASE_ARGS, unapproved.deps), 1);
  assert.deepEqual(unapproved.err, ['REFUSED T7 has no approval of abc1234de by lead']);
  assert.equal(unapproved.ghFor.mock.callCount(), 0);
});

test('a release head main moved past only by hidden commits is caught up on the same branch and merges on its approval (T5055)', async () => {
  const { deps, out, err, catchUp, releaseCatchUp, clearTaskMerge, sweep } = runFixture({ release: {}, mainTip: MOVED, releaseCatchUp: [RELEASE_CAUGHT_UP] });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 0);
  assert.deepEqual(err, []);
  assert.deepEqual(releaseCatchUp.mock.calls.map(call => call.arguments[0]), [{ head: RELEASE, sha: SHA, tip: MOVED, main: 'main' }]);
  assert.equal(catchUp.mock.callCount(), 0, 'a release head is never caught up as a change branch');
  assert.deepEqual(clearTaskMerge.mock.calls.map(call => call.arguments[1]), [SHA], "the caught-up head merges on the first head's approval");
  assert.ok(out.includes(`merge of the release pull request ${RELEASE} rebased0c: caught up from abc1234de, approved by lead on T7`), out.join('\n'));
  assert.deepEqual(sweep.mock.calls.map(call => call.arguments[0]), [{ repo: REPO, head: RELEASE, sha: REBASED }]);
});

test("a release head main moved past by a commit its changelog shows is refused with the catch-up's reason (T5055)", async () => {
  const { deps, err, sweep } = runFixture({ release: {}, mainTip: MOVED });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 1);
  assert.deepEqual(err, [`REFUSED ${RELEASE_REFUSAL}`]);
  assert.equal(sweep.mock.callCount(), 0);
});

test('a release head the release tool rewrote during a catch-up is cleared again on the approved head, never carried as caught up (T5055, T5117)', async () => {
  const { deps, err, clearTaskMerge, releaseRefusal } = runFixture({ release: {}, mainTip: MOVED, releaseCatchUp: [RELEASE_CAUGHT_UP], releaseRewritten: REWRITTEN });
  const approvedHoldsMore = 'src/cli/main.ts is not a version file nor the changelog';
  // The approved head holds more than a release once read again, so its approval carries to no rewritten head.
  releaseRefusal.mock.mockImplementation((_profile, _release, sha) => (sha === SHA && releaseRefusal.mock.callCount() > 1 ? approvedHoldsMore : null));
  assert.equal(await runMerge(RELEASE_ARGS, deps), 1);
  assert.deepEqual(clearTaskMerge.mock.calls.map(call => call.arguments[1]), [SHA]);
  assert.deepEqual(err, [`REFUSED the approved abc1234de holds more than a release, so its approval carries to no other head: ${approvedHoldsMore}`]);
});

test('a release head the release tool wrote again merges on the approved release head, both heads printed (T5117)', async () => {
  const { deps, out, err, clearTaskMerge, releaseRefusal } = runFixture({ release: {}, releaseAt: REWRITTEN });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 0, err.join('\n'));
  assert.deepEqual(err, []);
  assert.deepEqual(releaseRefusal.mock.calls.map(call => call.arguments[2]), [REWRITTEN, SHA], 'both heads are held to the release check');
  assert.deepEqual(clearTaskMerge.mock.calls.map(call => call.arguments), [['T7', SHA, 'abc1234']], 'the approval is read on the head it names');
  assert.ok(out.includes(`merge of the release pull request ${RELEASE} rewritten: carries the approved abc1234de, both heads only a release, approved by lead on T7`), out.join('\n'));
});

test('an approval carries to a rewritten release head only from an approved head that holds only a release and can be read (T5117)', async () => {
  const holdsMore = runFixture({ release: {}, releaseAt: REWRITTEN });
  holdsMore.releaseRefusal.mock.mockImplementation((_profile, _release, sha) => (sha === SHA ? 'docs/a.md is not a version file nor the changelog' : null));
  assert.equal(await runMerge(RELEASE_ARGS, holdsMore.deps), 1);
  assert.deepEqual(holdsMore.err, ['REFUSED the approved abc1234de holds more than a release, so its approval carries to no other head: docs/a.md is not a version file nor the changelog']);
  assert.equal(holdsMore.clearTaskMerge.mock.callCount(), 0);
  assert.equal(holdsMore.ghFor.mock.callCount(), 0);

  const unknown = runFixture({ release: {}, releaseAt: REWRITTEN });
  assert.equal(await runMerge({ ...RELEASE_ARGS, approved: 'fedcba9' }, unknown.deps), 1);
  assert.deepEqual(unknown.err, ['REFUSED --approved fedcba9 is not the release head, nor a commit here or on origin to carry its approval from: give the approved head\'s full sha']);
  assert.ok(!unknown.gitCalls.some(call => call.startsWith('fetch --quiet origin fedcba9')), 'an abbreviated sha is never fetched');

  const gone = 'f'.repeat(40);
  const fetched = runFixture({ release: {}, releaseAt: REWRITTEN });
  assert.equal(await runMerge({ ...RELEASE_ARGS, approved: gone }, fetched.deps), 1);
  assert.ok(fetched.gitCalls.includes(`fetch --quiet origin ${gone}`), 'a full sha missing here is fetched from origin');
  assert.equal(fetched.clearTaskMerge.mock.callCount(), 0);
});

test('a release head whose runs GitHub holds is pushed again once, rebased onto main, and merges on its approval (T5915)', async () => {
  const { deps, out, err, clearTaskMerge, releaseRepush, releaseCatchUp, sweep } = runFixture({ release: {}, heldAt: [SHA] });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 0, err.join('\n'));
  assert.deepEqual(releaseRepush.mock.calls.map(call => call.arguments[0]), [{ head: RELEASE, sha: SHA, tip: BASE, main: 'main', held: [HELD_RUN] }]);
  assert.equal(releaseCatchUp.mock.callCount(), 0, 'main never moved');
  assert.deepEqual(clearTaskMerge.mock.calls.map(call => call.arguments[1]), [SHA], "the pushed head merges on the first head's approval");
  assert.ok(out.includes(`merge of the release pull request ${RELEASE} rebased0c: caught up from abc1234de, approved by lead on T7`), out.join('\n'));
  assert.deepEqual(sweep.mock.calls.map(call => call.arguments[0]), [{ repo: REPO, head: RELEASE, sha: REBASED }]);
});

test('a release head with no held run is never pushed again (T5915)', async () => {
  const { deps, err, releaseRepush } = runFixture({ release: {} });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 0, err.join('\n'));
  assert.equal(releaseRepush.mock.callCount(), 0);
});

test('a release head the merge pushed whose runs are still held is refused with their links, never pushed twice (T5915)', async () => {
  const { deps, err, releaseRepush, sweep } = runFixture({ release: {}, heldAt: [SHA, REBASED] });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 1);
  assert.equal(releaseRepush.mock.callCount(), 1);
  assert.deepEqual(err, [`REFUSED the release pull request's head rebased, which this merge pushed, still has runs waiting for a maintainer's approval: ${HELD_RUN}`]);
  assert.equal(sweep.mock.callCount(), 0);
});

test("a held release head the push refuses stops with the push's reason (T5915)", async () => {
  const { deps, err, sweep } = runFixture({ release: {}, heldAt: [SHA], releaseRepush: [RELEASE_REFUSED] });
  assert.equal(await runMerge(RELEASE_ARGS, deps), 1);
  assert.deepEqual(err, [`REFUSED ${RELEASE_REFUSAL}`]);
  assert.equal(sweep.mock.callCount(), 0);
});

test("a ship's merge run that finds held runs is refused with their links, never pushed (T5915)", async () => {
  const { deps, err, releaseRepush } = runFixture({ release: {}, heldAt: [SHA] });
  assert.deepEqual(await mergeBranch(['C:/repo', '--release', 'T7', '--approved', 'abc1234'], () => deps), { kind: 'done', code: 1 });
  assert.deepEqual(err, [`REFUSED abc1234's runs wait for a maintainer's approval: ${HELD_RUN}`]);
  assert.equal(releaseRepush.mock.callCount(), 0);
});

test('--release on a repo whose repos.json lists no release pull request is refused before any GitHub call (T4645)', async () => {
  const { deps, gitCalls, ghFor } = runFixture();
  await assert.rejects(runMerge(RELEASE_ARGS, deps), /Owner\/repo lists no release pull request in repos\.json/);
  assert.ok(!gitCalls.some(call => call.startsWith('fetch')));
  assert.equal(ghFor.mock.callCount(), 0);
});

/** A catch-up whose push failed as main moved again, to AGAIN (T4131). */
const AGAIN = 'again00ddd';
const MOVED_AGAIN: CatchUp = { kind: 'moved', tip: AGAIN, reason: `${BRANCH} abc1234 was caught up, and main moved again to again00 while it was pushed rebased as ${NEXT}, and that push failed: pre-push: version taken` };

test('a head whose catch-up push lost to a merge landing meanwhile is caught up again on the new tip and merges (T4131)', async () => {
  const { deps, out, err, catchUp, sweep } = runFixture({ mainTip: MOVED, catchUp: [MOVED_AGAIN, CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(err, []);
  assert.deepEqual(
    catchUp.mock.calls.map(call => call.arguments[0]),
    [
      { head: BRANCH, tip: MOVED, main: 'main', regenerated: ['out/'] },
      { head: BRANCH, tip: AGAIN, main: 'main', regenerated: ['out/'] },
    ],
  );
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
  assert.deepEqual(sweep.mock.calls.map(call => call.arguments[0]), [{ repo: REPO, head: NEXT, sha: REBASED }]);
});

test(`each move during a catch-up's push is caught up again, until one at ${MERGE_MOVING_MS / HOUR} h of the merge's own time is refused (T4131, T5134)`, async () => {
  const fixture = runFixture({ mainTip: MOVED, catchUp: [MOVED_AGAIN] });
  assert.equal(await runMerge(ARGS, hourPerCatchUp(fixture)), 1);
  assert.equal(fixture.catchUp.mock.callCount(), MERGE_MOVING_MS / HOUR);
  assert.deepEqual(fixture.err, [`REFUSED ${MOVED_AGAIN.kind === 'moved' ? MOVED_AGAIN.reason : ''} (main moved 4 times in 180 min of this merge's own time, past its 180 min bound: run merge again)`]);
  assert.equal(fixture.ghWrites.length, 0);
});

test('a merge main moved past during its first checks lands after clean catch-ups (T4280, T5134)', async () => {
  const fixture = runFixture({ movesDuringWait: true, catchUp: [MOVED_AGAIN, MOVED_AGAIN, CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, fixture.deps), 0, fixture.err.join('\n'));
  assert.equal(fixture.catchUp.mock.callCount(), 3);
  assert.equal(fixture.out.at(-1), 'MERGED #3 into main, now at main999');
});

test("on the ci gate the step's host share is set aside for the checks' wait and the merge call, never taken back once merged (T3336)", async () => {
  const merged = runFixture();
  assert.equal(await runMerge(ARGS, merged.deps), 0);
  assert.deepEqual(merged.shareCalls, ['away after 0 catch-up(s)']);
  assert.ok(!merged.ghWrites.some(args => args.some(arg => arg.endsWith('/reviews'))), 'a ready head lands on its approval as given: no review is written (T7350)');
  const failed = runFixture({ rounds: [[['gates', 'completed', 'failure'], ['test', 'completed', 'success']]] });
  assert.equal(await runMerge(ARGS, failed.deps), 1);
  assert.deepEqual(failed.shareCalls, ['away after 0 catch-up(s)'], 'a refused merge ends its step: nothing to take back');
});

test('a main that moved during the wait takes the share back before the catch-up, and sets it aside again for the next head (T3336)', async () => {
  const { deps, shareCalls } = runFixture({ movesDuringWait: true, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(shareCalls, ['away after 0 catch-up(s)', 'back after 0 catch-up(s)', 'away after 1 catch-up(s)']);
});

describe("a catch-up's host share (T8501)", () => {
  /** What the share was asked back as for the one catch-up of a head already behind main. */
  const askedBack = async (given: RunFixture): Promise<{ readonly asked: string | undefined; readonly run: ReturnType<typeof runFixture> }> => {
    const run = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP], ...given });
    assert.equal(await runMerge(ARGS, run.deps), 0, run.err.join('\n'));
    return { asked: run.shareCalls[0], run };
  };

  it('is a small one when its push runs the short checks only', async () => {
    const { asked } = await askedBack({ shortPush: true, changedPaths: ['src/cli/run.ts', 'docs/commands.md'] });
    assert.equal(asked, 'small back after 0 catch-up(s)');
  });

  it('is the whole host when the diff changes a path of the gate', async () => {
    const { asked } = await askedBack({ shortPush: true, changedPaths: ['src/cli/run.ts', 'tools/ship/merge.ts'] });
    assert.equal(asked, 'back after 0 catch-up(s)');
  });

  it('is the whole host when the diff cannot be read, and says so', async () => {
    const { asked, run } = await askedBack({ shortPush: true });
    assert.equal(asked, 'back after 0 catch-up(s)');
    assert.ok(run.out.includes(`could not read what ${BRANCH} changes, so its catch-up takes the whole host: unexpected git ${CHANGED_PATHS_READ}`), run.out.join('\n'));
  });

  it('is the whole host where the push runs every check, with no diff read', async () => {
    const { asked, run } = await askedBack({ changedPaths: ['src/cli/run.ts'] });
    assert.equal(asked, 'back after 0 catch-up(s)');
    assert.ok(!run.gitCalls.includes(CHANGED_PATHS_READ));
  });

  it('is the whole host for a release, with no diff read', async () => {
    const run = runFixture({ release: {}, mainTip: MOVED, releaseCatchUp: [RELEASE_REFUSED], shortPush: true, changedPaths: ['src/cli/run.ts'] });
    assert.equal(await runMerge(RELEASE_ARGS, run.deps), 1);
    assert.deepEqual(run.shareCalls, ['back after 0 catch-up(s)']);
    assert.ok(!run.gitCalls.includes(CHANGED_PATHS_READ));
  });

  it("is a small one for a ship's own merge too, before it ships again from its plan", async () => {
    const run = runFixture({ mainTip: MOVED, shortPush: true, changedPaths: ['src/cli/run.ts'] });
    assert.equal((await mergeBranch(['C:/repo', '--head', BRANCH], () => run.deps)).kind, 'moved');
    assert.deepEqual(run.shareCalls, ['small back after 0 catch-up(s)']);
  });
});

/** A main that moved during the wait, with the turn's steps aside and in listed around each take-back of the share. */
function turnAroundShare(lostShare: string | null): { readonly deps: MergeDeps; readonly steps: string[] } {
  const { deps } = runFixture({ movesDuringWait: true, catchUp: [CAUGHT_UP] });
  const steps: string[] = [];
  const turn = { ...deps.turn, stepAside: () => void steps.push('aside'), stepIn: () => void steps.push('in') };
  const back = (): Promise<string | null> => {
    steps.push('back');
    return Promise.resolve(lostShare);
  };
  return { deps: { ...deps, turn, share: { away: () => deps.share.away(), back } }, steps };
}

test('a merge holds no landing turn while it waits in the host line for its share, a ship\'s own merge and a lost share included (T8230)', async () => {
  const caught = turnAroundShare(null);
  assert.equal(await runMerge(ARGS, caught.deps), 0);
  assert.deepEqual(caught.steps, ['aside', 'back', 'in']);

  const lost = turnAroundShare('teamrig step-back exited 1');
  assert.equal(await runMerge(ARGS, lost.deps), 1);
  assert.deepEqual(lost.steps, ['aside', 'back', 'in']);

  const shipped = turnAroundShare(null);
  assert.equal((await mergeBranch(['C:/repo', '--head', BRANCH], () => shipped.deps)).kind, 'moved');
  assert.deepEqual(shipped.steps, ['aside', 'back', 'in']);
});

/** A main at MOVED that a merge finds as `read` answers once its share is back. */
function mainAfterShare(fixture: ReturnType<typeof runFixture>, read: () => string): MergeDeps {
  const { git, share } = fixture.deps;
  let shareBack = false;
  return {
    ...fixture.deps,
    git: (...args) => (shareBack && fixture.catchUp.mock.callCount() === 0 && args.join(' ') === 'rev-parse refs/remotes/origin/main' ? read() : git(...args)),
    share: {
      away: () => share.away(),
      back: () => {
        shareBack = true;
        return share.back();
      },
    },
  };
}

test('a catch-up goes onto main as it is once the share is back, not as it was before that wait (T8230)', async () => {
  const change = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, mainAfterShare(change, () => AGAIN)), 0, change.err.join('\n'));
  assert.deepEqual(change.catchUp.mock.calls.map(call => call.arguments[0].tip), [AGAIN]);

  const release = runFixture({ release: {}, mainTip: MOVED, releaseCatchUp: [RELEASE_REFUSED] });
  assert.equal(await runMerge(RELEASE_ARGS, mainAfterShare(release, () => AGAIN)), 1);
  assert.deepEqual(release.releaseCatchUp.mock.calls.map(call => call.arguments[0].tip), [AGAIN]);
});

test('a main that cannot be read once the share is back leaves the catch-up on the tip in hand, and says so (T8230)', async () => {
  const fixture = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
  const deps = mainAfterShare(fixture, () => {
    throw new Error('no route to host');
  });
  assert.equal(await runMerge(ARGS, deps), 0, fixture.err.join('\n'));
  assert.deepEqual(fixture.catchUp.mock.calls.map(call => call.arguments[0].tip), [MOVED]);
  assert.ok(fixture.out.includes(`could not read main again before the catch-up, which goes onto ${MOVED.slice(0, 7)}: no route to host`), fixture.out.join('\n'));
});

test('a head already behind main takes its share back before the catch-up, as a --light step starts away; a share not taken back refuses the catch-up (T3336, T7350)', async () => {
  const stale = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
  assert.equal(await runMerge(ARGS, stale.deps), 0);
  assert.deepEqual(stale.shareCalls, ['back after 0 catch-up(s)', 'away after 1 catch-up(s)']);

  const lost = runFixture({ movesDuringWait: true, catchUp: [CAUGHT_UP], lostShare: 'teamrig step-back exited 1' });
  assert.equal(await runMerge(ARGS, lost.deps), 1);
  assert.equal(lost.catchUp.mock.callCount(), 0);
  assert.match(lost.err.at(-1) ?? '', /^REFUSED .+, and its host share was not taken back for the catch-up: teamrig step-back exited 1$/);
});

test('every catch-up asks its share back, kept or not (step-back answers a kept one at once); the local gate takes it back before its checks and never sets it aside (T3336, T7350)', async () => {
  const kept = runFixture({ movesDuringWait: true, catchUp: [CAUGHT_UP], away: false });
  assert.equal(await runMerge(ARGS, kept.deps), 0);
  assert.deepEqual(kept.shareCalls, ['away after 0 catch-up(s)', 'back after 0 catch-up(s)', 'away after 1 catch-up(s)']);
  const local = runFixture({ local: {} });
  assert.equal(await runMerge(ARGS, local.deps), 0);
  assert.deepEqual(local.shareCalls, ['back after 0 catch-up(s)']);
  const lost = runFixture({ local: {}, lostShare: 'teamrig step-back exited 1' });
  assert.equal(await runMerge(ARGS, lost.deps), 1);
  assert.deepEqual(lost.err, ["REFUSED its host share was not taken back for the local gate's checks: teamrig step-back exited 1"]);
});

describe("the host share once a catch-up's push ended (T8187)", () => {
  const MAIN_READ = 'rev-parse refs/remotes/origin/main';
  /** The calls after the share was last taken back: the catch-up's end and the run of the head it pushed. */
  const sinceLastBack = (gitCalls: readonly string[]): readonly string[] => gitCalls.slice(gitCalls.lastIndexOf('share back') + 1);

  it('is set aside before the pushed head is read again, main read once after the push to see that the head holds it', async () => {
    const { deps, gitCalls } = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] });
    assert.equal(await runMerge(ARGS, deps), 0);
    const calls = sinceLastBack(gitCalls);
    const away = calls.indexOf('share away');
    assert.ok(away >= 0 && away < calls.indexOf(`fetch --quiet origin ${NEXT} main`), calls.join('\n'));
    // The first read is the catch-up's own, of main as it is once the share is back (T8230).
    assert.equal(calls.slice(0, away).filter(call => call === MAIN_READ).length, 2);
  });

  it('is kept when main moved past the pushed head meanwhile, and the next catch-up runs at once', async () => {
    const fixture = runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP], rebasedBehind: true });
    assert.equal(await runMerge(ARGS, hourPerCatchUp(fixture)), 1);
    assert.equal(fixture.catchUp.mock.callCount(), 3);
    assert.ok(!fixture.gitCalls.includes('share away'), 'never set aside between the catch-ups');
    assert.ok(!fixture.gitCalls.includes(`fetch --quiet origin ${NEXT} main`), 'no run of a head already behind main');
  });

  it('is set aside with no read of main under the merge queue, which takes a head behind main', async () => {
    const { deps, gitCalls, err } = runFixture({ release: { queue: true }, heldAt: [SHA] });
    assert.equal(await runMerge(RELEASE_ARGS, deps), 0, err.join('\n'));
    const calls = sinceLastBack(gitCalls);
    assert.ok(calls.indexOf('share away') >= 0 && calls.indexOf('share away') < calls.indexOf(`fetch --quiet origin ${RELEASE} main`), calls.join('\n'));
    assert.ok(!calls.slice(0, calls.indexOf('share away')).includes('fetch --quiet origin main'), calls.join('\n'));
  });

  it('is set aside before a release head pushed again, or caught up, is read again', async () => {
    const pushedAgain = runFixture({ release: {}, heldAt: [SHA] });
    assert.equal(await runMerge(RELEASE_ARGS, pushedAgain.deps), 0, pushedAgain.err.join('\n'));
    const caughtUp = runFixture({ release: {}, mainTip: MOVED, releaseCatchUp: [{ kind: 'rebased', head: RELEASE, sha: REBASED }] });
    assert.equal(await runMerge(RELEASE_ARGS, caughtUp.deps), 0, caughtUp.err.join('\n'));
    for (const { gitCalls } of [pushedAgain, caughtUp]) {
      const calls = sinceLastBack(gitCalls);
      assert.ok(calls.indexOf('share away') >= 0 && calls.indexOf('share away') < calls.indexOf(`fetch --quiet origin ${RELEASE} main`), calls.join('\n'));
    }
  });

  it('is kept for a release head main moved past again, which the next run clears before its catch-up leases on it', async () => {
    const fixture = runFixture({ release: {}, mainTip: MOVED, rebasedBehind: true, releaseCatchUp: [{ kind: 'rebased', head: RELEASE, sha: REBASED }, RELEASE_REFUSED] });
    assert.equal(await runMerge(RELEASE_ARGS, fixture.deps), 1);
    assert.deepEqual(fixture.releaseCatchUp.mock.calls.map(call => call.arguments[0].sha), [SHA, REBASED]);
    assert.ok(!fixture.gitCalls.includes('share away'), fixture.gitCalls.join('\n'));
  });
});

test('on the ci gate a head whose checks passed waits its turn behind older merges before main is read for a move (T4196)', async () => {
  const MAIN_READ = 'rev-parse refs/remotes/origin/main';
  const merged = runFixture();
  assert.equal(await runMerge(ARGS, merged.deps), 0);
  assert.equal(merged.gitCalls.filter(call => call === 'turn wait').length, 1);
  const waited = merged.gitCalls.indexOf('turn wait');
  assert.ok(merged.gitCalls.slice(0, waited).includes(MAIN_READ), 'after the check that the head is not behind main');
  assert.ok(merged.gitCalls.slice(waited).includes(MAIN_READ), 'before main is read again for a move during the wait');
  assert.deepEqual(merged.gitCalls.filter(call => call.startsWith('turn ')), ['turn proving', 'turn wait'], 'its proof of the head is marked as it starts (T5056)');

  const failed = runFixture({ rounds: [[['gates', 'completed', 'failure'], ['test', 'completed', 'success']]] });
  assert.equal(await runMerge(ARGS, failed.deps), 1);
  assert.equal(failed.gitCalls.includes('turn wait'), false, 'a head whose checks failed lands nothing, so it waits on no one');
});

/**
 * `fixture`'s deps without the turn until a wait takes it, and losing it `losses` times to another merge while it waits
 * in the host line. `steps` lists the turn's, the share's and the catch-up's calls, each wait with its first `current` answer;
 * `asked` the task each wait named.
 */
function turnToTake(fixture: ReturnType<typeof runFixture>, losses = 0): { readonly deps: MergeDeps; readonly steps: string[]; readonly asked: (string | null)[] } {
  const { turn, share, catchUp } = fixture.deps;
  const steps: string[] = [];
  const asked: (string | null)[] = [];
  let holds = false;
  let left = losses;
  return {
    steps,
    asked,
    deps: {
      ...fixture.deps,
      catchUp: request => {
        steps.push('catch up');
        return catchUp(request);
      },
      turn: {
        ...turn,
        held: () => holds,
        wait: (_log, ask) => {
          asked.push(ask.task);
          steps.push(`wait, current ${String(ask.current())}`);
          holds = true;
          return Promise.resolve();
        },
        stepIn: () => {
          if (left > 0) holds = false;
          left -= 1;
        },
      },
      share: {
        away: () => {
          steps.push('away');
          return share.away();
        },
        back: () => {
          steps.push('back');
          return share.back();
        },
      },
    },
  };
}

describe('the landing turn before a catch-up (T8332)', () => {
  it('is waited for by a head behind main from its start, its host share set aside, a ship\'s own merge too', async () => {
    const own = turnToTake(runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] }));
    assert.equal(await runMerge(ARGS, own.deps), 0);
    assert.deepEqual(own.steps.slice(0, 4), ['away', 'wait, current false', 'back', 'catch up']);

    const shipped = turnToTake(runFixture({ mainTip: MOVED }));
    assert.equal((await mergeBranch(['C:/repo', '--head', BRANCH], () => shipped.deps)).kind, 'moved');
    assert.deepEqual(shipped.steps, ['away', 'wait, current false', 'back']);
  });

  it('is waited for again when another merge took it while this one waited in the host line', async () => {
    const { deps, steps } = turnToTake(runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] }), 1);
    assert.equal(await runMerge(ARGS, deps), 0);
    assert.deepEqual(steps.slice(0, 7), ['away', 'wait, current false', 'back', 'away', 'wait, current false', 'back', 'catch up']);
  });

  it('is taken past a holder that is aside by a merge that keeps the host, which that one may wait for', async () => {
    const stale = turnToTake(runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP], away: false }));
    assert.equal(await runMerge(ARGS, stale.deps), 0);
    assert.deepEqual(stale.steps.slice(0, 2), ['away', 'wait, current true']);

    const passed = turnToTake(runFixture({ movesDuringWait: true, catchUp: [CAUGHT_UP], away: false }));
    assert.equal(await runMerge(ARGS, passed.deps), 0);
    assert.deepEqual(passed.steps.slice(0, 2), ['away', 'wait, current true']);
  });

  it('is asked for in the name of the task the branch names, before a catch-up and after the checks, by which the front orders it', async () => {
    const stale = turnToTake(runFixture({ mainTip: MOVED, catchUp: [CAUGHT_UP] }));
    assert.equal(await runMerge(ARGS, stale.deps), 0);
    const task = taskOfBranch(BRANCH);
    assert.notEqual(task, null);
    assert.deepEqual([...new Set(stale.asked)], [task]);
    assert.equal(stale.asked.length, 2);
  });

  it('is not taken on the local gate', async () => {
    const { deps, steps } = turnToTake(runFixture({ local: {}, mainTip: MOVED }));
    assert.equal(await runMerge(ARGS, deps), 1);
    assert.ok(steps.includes('catch up'), steps.join('\n'));
    assert.ok(!steps.some(step => step.startsWith('wait')), steps.join('\n'));
  });
});

/** A merge whose wait for the turn asks twice whether its head is current with main, `git` answering meanwhile. */
function askedInTurn(fixture: ReturnType<typeof runFixture>, git: MergeDeps['git']): { readonly deps: MergeDeps; readonly answers: boolean[] } {
  const { git: own, turn } = fixture.deps;
  const answers: boolean[] = [];
  let waiting = false;
  return {
    answers,
    deps: {
      ...fixture.deps,
      git: (...args) => (waiting ? git(...args) : own(...args)),
      turn: {
        ...turn,
        wait: async (log, ask) => {
          waiting = true;
          answers.push(ask.current(), ask.current());
          waiting = false;
          await turn.wait(log, ask);
        },
      },
    },
  };
}

test('a head in line for the turn is current while it holds main as origin has it, and a main it cannot read only keeps it in line (T8332)', async () => {
  const fresh = runFixture();
  const holds = askedInTurn(fresh, fresh.deps.git);
  assert.equal(await runMerge(ARGS, holds.deps), 0, fresh.err.join('\n'));
  assert.deepEqual(holds.answers, [true, true]);

  const offline = runFixture();
  const unread = askedInTurn(offline, () => {
    throw new Error('could not resolve host');
  });
  assert.equal(await runMerge(ARGS, unread.deps), 0, offline.err.join('\n'));
  assert.deepEqual(unread.answers, [false, false]);
  assert.equal(offline.out.filter(line => /could not read whether .* holds main, .*could not resolve host/.test(line)).length, 1, 'told once');
});

test("the step's share runs teamrig step-away and step-back only inside a queued step, failing closed on a nonzero exit (T3336)", async () => {
  const runs: string[] = [];
  const codes = [0, 0, 1, 1];
  const runCli = (args: readonly string[]): Promise<number> => {
    runs.push(args.join(' '));
    return Promise.resolve(codes[runs.length - 1] ?? 1);
  };
  const queued = stepShareOf({ TEAMRIG_HOST_LOCK: 'm1' }, runCli);
  assert.deepEqual([await queued.away(), await queued.back(), await queued.away(), await queued.back()], [true, null, false, 'teamrig step-back exited 1']);
  assert.deepEqual(runs, ['step-away', 'step-back', 'step-away', 'step-back']);
  const outside = stepShareOf({ TEAMRIG_HOST_LOCK: ' ' }, runCli);
  assert.equal(await outside.away(), false);
  assert.equal(await outside.back(), null, 'outside a queued step the whole host is already its own');
  assert.equal(runs.length, 4, 'nothing runs outside a queued step');
  const light = stepShareOf({ TEAMRIG_HOST_LOCK: 'm1' }, args => {
    runs.push(args.join(' '));
    return Promise.resolve(0);
  });
  assert.equal(await light.back(true), null);
  assert.equal(runs.at(-1), 'step-back --small', 'a light catch-up asks for a small share (T8501)');
});

describe('the priority of a merge that holds the host (T8187)', () => {
  const PID = 41;
  const NORMAL = constants.priority.PRIORITY_NORMAL;
  /** A share answering `away` and `lost`, under a merge that starts at a queued step's priority. */
  const heldBy = (away: boolean, lost: string | null): { readonly share: ReturnType<typeof promptWhileHeld>; readonly priorities: FakePriorities } => {
    const priorities = new FakePriorities(new Map([[PID, STEP_PRIORITY]]));
    return { priorities, share: promptWhileHeld({ away: () => Promise.resolve(away), back: () => Promise.resolve(lost) }, priorities, PID) };
  };

  it('is normal from the share taken back until it is set aside again', async () => {
    const { share, priorities } = heldBy(true, null);
    assert.equal(await share.back(), null);
    assert.equal(priorities.of(PID), NORMAL);
    assert.equal(await share.away(), true);
    assert.equal(priorities.of(PID), STEP_PRIORITY);
  });

  it('stays normal when the share is kept, as its local work still holds the host', async () => {
    const { share, priorities } = heldBy(false, null);
    await share.back();
    assert.equal(await share.away(), false);
    assert.equal(priorities.of(PID), NORMAL);
  });

  it('stays the step\'s when the share was not taken back', async () => {
    const { share, priorities } = heldBy(true, 'teamrig step-back exited 1');
    assert.equal(await share.back(), 'teamrig step-back exited 1');
    assert.deepEqual(priorities.sets, []);
  });

  it('is left as it is where the system raises no process, as POSIX without privilege', async () => {
    const { share, priorities } = heldBy(true, null);
    priorities.failing = 'set';
    assert.equal(await share.back(), null);
    assert.equal(priorities.of(PID), STEP_PRIORITY);
  });
});

test('each step line of a merge ends in the time it was printed, its start kept for the readers of a log (T8187)', () => {
  const lines: string[] = [];
  let nowMs = Date.UTC(2026, 0, 5, 9, 30, 7);
  const out = timedLines(line => lines.push(line), () => nowMs, TimeZone.UTC);
  out('PREFLIGHT OK t1-change 0123456');
  nowMs += 65_000;
  out('MERGED #7 into main, now at 89abcde');
  assert.deepEqual(lines, ['PREFLIGHT OK t1-change 0123456 [2026-01-05 09:30:07 UTC]', 'MERGED #7 into main, now at 89abcde [2026-01-05 09:31:12 UTC]']);
});

test('a landed merge, drifted or not, leaves the landing line before it sweeps, so the next one does not wait for the sweep (T8347)', async () => {
  for (const fixture of [runFixture(), runFixture({ mergedTree: 'tree-other' })]) {
    const steps: string[] = [];
    const deps: MergeDeps = {
      ...fixture.deps,
      turn: { ...fixture.deps.turn, end: () => void steps.push('turn end') },
      sweep: () => void steps.push('sweep'),
      out: line => void (line.startsWith('MERGED') && steps.push('merged')),
    };
    await runMerge(ARGS, deps);
    assert.deepEqual(steps, ['merged', 'turn end', 'sweep']);
  }
});

test("once merged, drifted or not, it sweeps the merged head's leftovers; a refusal sweeps nothing", async () => {
  const merged = runFixture();
  assert.equal(await runMerge(ARGS, merged.deps), 0);
  assert.deepEqual(
    merged.sweep.mock.calls.map(call => [call.arguments[0], call.arguments[1].main, call.arguments[2] === merged.ghFor.mock.calls[0]?.result]),
    [[{ repo: REPO, head: BRANCH, sha: SHA }, 'main', true]],
  );
  const drifted = runFixture({ mergedTree: 'tree-other' });
  assert.equal(await runMerge(ARGS, drifted.deps), 1);
  assert.equal(drifted.sweep.mock.callCount(), 1);
  for (const fixture of [{ mainTip: MOVED }, { rounds: [[['gates', 'completed', 'failure'], ['test', 'completed', 'success']]] }] as const) {
    const refused = runFixture(fixture);
    assert.equal(await runMerge(ARGS, refused.deps), 1);
    assert.equal(refused.sweep.mock.callCount(), 0);
  }
});

test('the command turns a usage or git error into one line and exit 1', async t => {
  const consoleError = t.mock.method(console, 'error', () => undefined);
  assert.equal(await mergeCommand([]), 1);
  assert.match(String(consoleError.mock.calls[0]?.arguments[0]), /^usage: ship\.ts merge <repo dir>/);
  consoleError.mock.restore();

  const { deps, err } = runFixture({ pushedSha: 'other' });
  assert.equal(await mergeCommand(['C:/repo'], dir => (dir === 'C:/repo' ? deps : runFixture().deps)), 1);
  assert.deepEqual(err, [`${BRANCH} abc1234 is not pushed: push it first`]);
  const merged = runFixture();
  assert.equal(await mergeCommand(['C:/repo', '--timeout-min', '5'], () => merged.deps), 0);
  assert.equal(merged.out.at(-1), 'MERGED #3 into main, now at main999');
});

test("a ship's merge gets a move of main back unsaid, with main's tip; every other end is said and has its code (T2696)", async () => {
  const stale = runFixture({ mainTip: MOVED });
  assert.deepEqual(await mergeBranch(['C:/repo', '--head', BRANCH], () => stale.deps), {
    kind: 'moved',
    tip: MOVED,
    reason: `main moved to moved00, which ${BRANCH} abc1234 does not contain: rebase ${BRANCH} onto origin/main, push it and run merge again`,
  });
  assert.deepEqual([stale.out, stale.err], [[], []]);
  assert.equal(stale.sweep.mock.callCount(), 0);

  const merged = runFixture();
  assert.deepEqual(await mergeBranch(['C:/repo', '--head', BRANCH], () => merged.deps), { kind: 'done', code: 0 });
  assert.equal(merged.out.at(-1), 'MERGED #3 into main, now at main999');
  const refused = runFixture({ rounds: [[['gates', 'completed', 'failure'], ['test', 'completed', 'success']]] });
  assert.deepEqual(await mergeRun(ARGS, refused.deps, () => Promise.resolve(null)), { kind: 'done', code: 1 });
  assert.deepEqual(refused.err, ['REFUSED failed: gates (failure)']);
  const broken = runFixture({ pushedSha: 'other' });
  assert.deepEqual(await mergeBranch(['C:/repo', '--head', BRANCH], () => broken.deps), { kind: 'done', code: 1 });
  assert.deepEqual(broken.err, [`${BRANCH} abc1234 is not pushed: push it first`]);
});

test('the body lists the shipped commits, caps a long list, and ends with the attribution line', () => {
  assert.equal(pullBody(['cli: a', 'docs: b']), '- cli: a\n- docs: b\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)');
  const long = pullBody(['1', '2', '3'], null, 2).split('\n');
  assert.deepEqual(long.slice(0, 3), ['- 1', '- 2', '- … and 1 more']);
});

test('a merge GitHub refuses for a rule set on the repo says that changing the rule is not the change\'s call', async () => {
  const merge = new Error('gh api repos/Owner/repo/pulls/3/merge: HTTP 405: Required status check "gates" is expected.');
  const refused = await mergeOnCi(fakeGitHub({ rounds: [green], merge }).gh, fakeMain(), () => undefined);
  assert.match(refused.kind === 'refused' ? refused.reason : '', /is expected\. \(a rule set on the repo, not the change: changing it is the repo owner's call, so report it and stop\)$/);
});

test('on the local gate it runs the repo runner on the checked-out head, records the pass, then merges', async () => {
  const { deps, out, err, local } = runFixture({ local: {} });
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(err, []);
  assert.deepEqual(local.runs, [RUNNER]);
  assert.ok(out.includes(`pass: ${RUNNER} (2s)`));
  assert.ok(!out.some(line => line.startsWith('check ')), 'no GitHub check is read');
  assert.equal(local.written.length, 1);
  const [record] = local.written;
  assert.equal(record?.slice(0, RECORD_PATH.length + 1), `${RECORD_PATH} `);
  assert.match(record?.slice(RECORD_PATH.length + 1) ?? '', /^\{\n {2}"tree": "tree-checked",\n {2}"commit": "abc1234def",\n {2}"checks": \[\n {4}"runner tools\/ci\/local\.ts"\n {2}\],\n {2}"passedAt": "2026-10-15T10:00:00\.000Z"/);
  assert.equal(out.at(-1), 'MERGED #3 into main, now at main999');
});

test('on the local gate a pass record for the tree skips the checks', async () => {
  const record = JSON.stringify({ tree: 'tree-checked', commit: 'abc1234def', checks: ['lint'], passedAt: '2026-10-15T09:00:00.000Z', node: 'v22.19.0' });
  const { deps, out, local } = runFixture({ local: { record } });
  assert.equal(await runMerge(ARGS, deps), 0);
  assert.deepEqual(local.runs, []);
  assert.deepEqual(local.written, []);
  assert.ok(out.some(line => line.startsWith('local checks: passed earlier on tree tree-ch (commit abc1234, 2026-10-15T09:00:00.000Z, 1 check(s))')));
});

test('on the local gate it refuses another checked-out commit or uncommitted changes before any pull request', async () => {
  for (const [fixture, message] of [
    [{ checkedOut: 'fff0000aaa' }, 'REFUSED C:/repo has fff0000 checked out, not abc1234: the local checks prove the checked-out tree, so check out the branch to merge'],
    [{ status: ' M src/a.ts' }, 'REFUSED C:/repo has uncommitted changes: commit or stash them, the local checks prove only a committed tree'],
  ] as const) {
    const { deps, err, out, ghWrites, local } = runFixture({ local: fixture });
    assert.equal(await runMerge(ARGS, deps), 1);
    assert.deepEqual(err, [message]);
    assert.deepEqual(out, [APPROVED_LINE]);
    assert.deepEqual(ghWrites, [], 'no pull request opened');
    assert.deepEqual(local.runs, []);
  }
});

test('on the local gate a failed runner refuses the merge with its output and records nothing', async () => {
  const { deps, out, err, local, ghWrites } = runFixture({ local: { exit: 1 } });
  assert.equal(await runMerge(ARGS, deps), 1);
  assert.deepEqual(err, [`REFUSED ${RUNNER} failed on tree tree-ch`]);
  assert.ok(out.includes(`FAIL: ${RUNNER} (exit 1, 2s)`));
  assert.ok(out.includes('lint: 1 problem'));
  assert.deepEqual(local.written, []);
  assert.ok(!ghWrites.some(args => args[1]?.endsWith('/merge')));
});

test('--note-file opens the body of the pull request it opens, and a missing note file stops the merge first', async () => {
  assert.deepEqual(parseArgs(['C:/repo', '--note-file', 'C:/notes/gap.md']).noteFile, 'C:/notes/gap.md');
  assert.throws(() => parseArgs(['C:/repo', '--note-file', '--head']), /usage: ship\.ts merge/);
  assert.equal(pullBody(['cli: a'], '## Gap\nmacOS unchecked\n'), '## Gap\nmacOS unchecked\n\n## Commits\n- cli: a\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)');
  assert.equal(pullBody(['cli: a'], ' \n'), pullBody(['cli: a']));

  const { deps, ghWrites } = runFixture();
  const gate: GateDeps = { ...deps.gate, readText: path => (path === 'C:/notes/gap.md' ? '## Gap\nmacOS unchecked\n' : null) };
  assert.equal(await runMerge({ ...ARGS, noteFile: 'C:/notes/gap.md' }, { ...deps, gate }), 0);
  const opened = ghWrites.find(args => args[1] === `repos/${REPO}/pulls`);
  assert.ok(opened?.includes('body=## Gap\nmacOS unchecked\n\nCloses #9\n\n## Commits\n- cli: a\n- docs: b\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)'));

  const missing = runFixture();
  await assert.rejects(runMerge({ ...ARGS, noteFile: 'C:/notes/none.md' }, missing.deps), /--note-file C:\/notes\/none\.md: no such file/);
  assert.equal(missing.ghFor.mock.callCount(), 0);
});

test('private data in the note or the commit subjects a merge posts is refused before the approval, the token or any GitHub call (T3442)', async () => {
  const denylist = [...GENERIC_RULES, ...parseDenylist('acme-internal\n')];
  const NOTE_PATH = 'C:/notes/pr.md';
  const cases: readonly { fixture: RunFixture; note?: string; refusal: RegExp }[] = [
    {
      fixture: { scrubRules: denylist },
      note: '## What\nThe acme-internal feed.\n',
      refusal: /^REFUSED the pull request text fails the private-data scrub, 1 finding\(s\): C:\/notes\/pr\.md:2:5 denylist:1: private denylist term "acme-internal"; take each out/,
    },
    { fixture: { subjects: 'cli: a\nfix: the Acme-Internal feed', scrubRules: denylist }, refusal: /^REFUSED the pull request text fails the private-data scrub, 1 finding\(s\): the commit subjects:2:10 denylist:1: / },
    { fixture: { scrubRules: 'cannot read the private denylist (gone); refusing to scan without it' }, refusal: /^REFUSED the pull request text was not scrubbed for private data: cannot read the private denylist \(gone\)/ },
  ];
  for (const { fixture, note, refusal } of cases) {
    const { deps, gitCalls, out, err, ghFor, clearMerge, catchUp } = runFixture(fixture);
    const gate: GateDeps = { ...deps.gate, readText: path => (path === NOTE_PATH ? (note ?? null) : null) };
    const args: MergeArgs = note === undefined ? ARGS : { ...ARGS, noteFile: NOTE_PATH };
    assert.equal(await runMerge(args, { ...deps, gate }), 1);
    assert.deepEqual(out, []);
    assert.equal(err.length, 1, err.join('\n'));
    assert.match(err[0] ?? '', refusal);
    assert.equal(clearMerge.mock.callCount(), 0);
    assert.equal(catchUp.mock.callCount(), 0);
    assert.deepEqual(gitCalls.filter(call => call.startsWith('push')), []);
    assert.equal(ghFor.mock.callCount(), 0);
  }
});

test('the release pull request, which a merge opens with no text of its own, is not held by the pull request scrub (T3442)', async () => {
  const release = runFixture({ release: {}, scrubRules: 'cannot read the private denylist (gone); refusing to scan without it' });
  assert.equal(await runMerge(RELEASE_ARGS, release.deps), 0, release.err.join('\n'));
});

test("a repo asking for ## Reach opens no pull request for a dev-only tooling change naming no carrier, reading the head's files (T3417)", async () => {
  const run = async (note: string): Promise<{ code: number; err: string[]; opened: boolean; diffs: string[] }> => {
    const { deps, ghWrites, err } = runFixture();
    const diffs: string[] = [];
    const git: MergeDeps['git'] = (...args) => {
      if (args[0] !== 'diff') return deps.git(...args);
      diffs.push(args.join(' '));
      return 'tools/ship/merge.ts\ndocs/a.md\n';
    };
    const profiles = parseProfiles(`{"${REPO}":{"main":"main","gate":"ci","checks":["gates","test"],"regenerated":["out/"],"pullSections":["Reach"]}}`);
    const gate: GateDeps = { ...deps.gate, readText: path => (path === 'C:/notes/pr.md' ? note : null) };
    const code = await runMerge({ ...ARGS, noteFile: 'C:/notes/pr.md' }, { ...deps, git, profiles, gate });
    return { code, err, opened: ghWrites.some(args => args[1] === `repos/${REPO}/pulls`), diffs };
  };
  const refused = await run('## Reach\ndev-only (the ship tool)\n');
  assert.equal(refused.code, 1);
  assert.match(refused.err.join('\n'), /^REFUSED the pull request note is dev-only and the change touches tools\/ship\/merge\.ts, but it names no plugin carrier/m);
  assert.equal(refused.opened, false);
  assert.deepEqual(refused.diffs, [`diff --name-only refs/remotes/origin/main...${SHA}`]);
  const carried = await run('## Reach\ndev-only (the ship tool)\nPlugin carrier: none: only maintainers ship\n');
  assert.equal(carried.code, 0, carried.err.join('\n'));
  assert.equal(carried.opened, true);
});

test("a ship's pull request takes its issue's title, a Closes line and the repo's labels of its task; the release one is never dressed (T4796)", async () => {
  const { deps, ghWrites, err, pullTask } = runFixture({ repoLabels: ['P1', 'task', 'area:cli', 'bug'] });
  assert.equal(await runMerge(ARGS, deps), 0, err.join('\n'));
  assert.deepEqual(pullTask.mock.calls.map(call => call.arguments), [[BRANCH]]);
  const opened = ghWrites.find(args => args[1] === `repos/${REPO}/pulls`);
  assert.ok(opened?.includes('title=T1: Ship titles'), opened?.join(' '));
  assert.ok(opened?.some(arg => arg.startsWith('body=Closes #9\n\n## Commits\n')), opened?.join(' '));
  // The issue's p3 is the task's p1 now; bug is not this task's type.
  assert.deepEqual(ghWrites.find(args => args[1] === `repos/${REPO}/issues/3/labels`)?.slice(4), ['-f', 'labels[]=P1', '-f', 'labels[]=task', '-f', 'labels[]=area:cli']);

  const release = runFixture({ release: {}, repoLabels: ['P1'] });
  assert.equal(await runMerge(RELEASE_ARGS, release.deps), 0, release.err.join('\n'));
  assert.equal(release.pullTask.mock.callCount(), 0);
  assert.ok(!release.ghWrites.some(args => (args[1] ?? '').endsWith('/labels')));
});

test('a branch whose task links no issue opens no pull request and says how to link one (T4796)', async () => {
  const { deps, err, ghWrites } = runFixture({ task: { ...TASK, ref: null } });
  assert.equal(await runMerge(ARGS, deps), 1);
  assert.equal(err.length, 1);
  assert.match(err[0] ?? '', /^REFUSED T1 links no GitHub issue, so its pull request would close none: open its issue, then teamrig update T1 --ref gh:/);
  assert.deepEqual(ghWrites, []);
});

test('parseArgs takes --preflight wherever it stands, and every other flag keeps its value (T6679)', () => {
  const merge = { dir: 'C:/repo', head: 'feature/x', timeoutMin: 45, intervalS: 60, noteFile: 'C:/n.md', approved: 'abc1234', release: null, preflight: true };
  assert.deepEqual(parseArgs(['C:/repo', '--preflight', '--head', 'feature/x', '--approved', 'abc1234', '--note-file', 'C:/n.md']), merge);
  assert.deepEqual(parseArgs(['C:/repo', '--head', 'feature/x', '--approved', 'abc1234', '--note-file', 'C:/n.md', '--preflight']), merge);
  assert.equal(parseArgs(['C:/repo', '--head', 'feature/x']).preflight, false);
});

describe('ship.ts merge --preflight judges the merge before the host and writes nothing (T6679)', () => {
  const NOTE_PATH = 'C:/notes/pr.md';
  const REACH_PROFILE = parseProfiles(`{"${REPO}":{"main":"main","gate":"ci","checks":["gates","test"],"regenerated":["out/"],"pullSections":["Reach"]}}`);
  const PREFLIGHT: MergeArgs = { ...ARGS, approved: 'abc1234', noteFile: NOTE_PATH, preflight: true };

  /** A preflight on `fixture` with `note` as the note file, under a repo asking for ## Reach, of a head changing `files`. */
  const preflight = async (note: string, fixture: RunFixture = {}, files = 'src/cli/a.ts\n'): Promise<{ code: number } & ReturnType<typeof runFixture>> => {
    const run = runFixture(fixture);
    const git: MergeDeps['git'] = (...args) => (args[0] === 'diff' ? files : run.deps.git(...args));
    const gate: GateDeps = { ...run.deps.gate, readText: path => (path === NOTE_PATH ? note : null) };
    const code = await runMerge(PREFLIGHT, { ...run.deps, git, profiles: REACH_PROFILE, gate });
    return { code, ...run };
  };

  /** Nothing a merge does past its judging: no GitHub write, push, catch-up, landing turn or host share step. */
  const assertNothingRan = (run: ReturnType<typeof runFixture>): void => {
    assert.deepEqual(run.ghWrites, []);
    assert.deepEqual(run.gitCalls.filter(call => call.startsWith('push') || call === 'turn wait'), []);
    assert.equal(run.catchUp.mock.callCount(), 0);
    assert.deepEqual(run.shareCalls, []);
    assert.equal(run.sweep.mock.callCount(), 0);
  };

  it('passes an approved head whose note holds every section, opening, labelling and merging nothing', async () => {
    const run = await preflight('## Reach\nplugin: every team\n');
    assert.equal(run.code, 0, run.err.join('\n'));
    assert.equal(run.out.at(-1), `PREFLIGHT OK ${BRANCH} ${SHA.slice(0, 7)}`);
    assertNothingRan(run);
  });

  it('refuses a note lacking a section the template asks for, as the merge would before it opens the pull request', async () => {
    const run = await preflight('## What\nno reach here\n');
    assert.equal(run.code, 1);
    assert.deepEqual(run.err, [`REFUSED ${lackingSections('## Reach')}`]);
    assertNothingRan(run);
  });

  it('passes that note when its pull request is already open, where the merge only warns', async () => {
    const run = await preflight('## What\nno reach here\n', { openPullSha: SHA });
    assert.equal(run.code, 0, run.err.join('\n'));
    assertNothingRan(run);
  });

  it('refuses a dev-only note naming no carrier on a tooling change', async () => {
    const run = await preflight('## Reach\ndev-only (the ship tool)\n', {}, 'tools/ship/merge.ts\n');
    assert.equal(run.code, 1);
    assert.match(run.err.join('\n'), /^REFUSED the pull request note is dev-only and the change touches tools\/ship\/merge\.ts, but it names no plugin carrier/);
    assertNothingRan(run);
  });

  it('refuses a scrub word or an unapproved head before the token is read', async () => {
    const denylist: readonly ScrubRule[] = [...GENERIC_RULES, ...parseDenylist('acme-internal\n')];
    const scrubbed = await preflight('## Reach\nplugin: the acme-internal feed\n', { scrubRules: denylist });
    assert.equal(scrubbed.code, 1);
    assert.match(scrubbed.err.join('\n'), /^REFUSED the pull request text fails the private-data scrub/);
    assert.equal(scrubbed.ghFor.mock.callCount(), 0);

    const unapproved = await preflight('## Reach\nplugin: every team\n', { clearance: { kind: 'refused', reason: 'T9 has no approval of abc1234de by lead' } });
    assert.equal(unapproved.code, 1);
    assert.deepEqual(unapproved.err, ['REFUSED T9 has no approval of abc1234de by lead']);
    assert.equal(unapproved.ghFor.mock.callCount(), 0);
    assertNothingRan(unapproved);
  });

  it('refuses a branch whose task links no issue, as its pull request would close none', async () => {
    const run = await preflight('## Reach\nplugin: every team\n', { task: { ...TASK, ref: null } });
    assert.equal(run.code, 1);
    assert.match(run.err.join('\n'), /^REFUSED T1 links no GitHub issue/);
    assertNothingRan(run);
  });
});

const FLAKY: RequiredChecks = { names: ['gates', 'test'], summary: null, flaky: ['test'], conditional: [], checkMinutes: 30 };
const testFails: readonly JobState[] = [
  ['gates', 'completed', 'success'],
  ['test', 'completed', 'failure'],
];

test('a flaky check failing in the first attempt is re-run once on the same sha and passes; failing again fails (T2988)', async () => {
  const recovers = fakeGitHub({ rounds: [testFails, green] });
  const log: string[] = [];
  const passed = await waitForChecks(recovers.gh, REPO, SHA, HEAD, FLAKY, fakeWaiter(), POLLING, line => log.push(line));
  assert.equal(passed.verdict, 'passed');
  assert.deepEqual(passed.passedOnRerun, ['test']);
  assert.equal(recovers.writes.filter(args => args[1] === RERUN_PATH).length, 1);
  assert.deepEqual(log, ['re-ran run 1: test failed on a check listed as flaky (repos.json), so the same sha goes once more; waiting on its attempt 2']);

  const again = fakeGitHub({ rounds: [testFails] });
  const failed = await waitForChecks(again.gh, REPO, SHA, HEAD, FLAKY, fakeWaiter(), POLLING);
  assert.equal(failed.verdict, 'failed');
  assert.equal(again.writes.filter(args => args[1] === RERUN_PATH).length, 1, 'one re-run only');

  const notFlaky = fakeGitHub({ rounds: [testFails, green] });
  assert.equal((await waitForChecks(notFlaky.gh, REPO, SHA, HEAD, CHECKS, fakeWaiter(), POLLING)).verdict, 'failed');
  assert.equal(notFlaky.writes.length, 0, 'a check not listed as flaky is never re-run');
});

test('a merge proven only after a flaky check was re-run names that check in its log and on the pull request (T2998)', async () => {
  const flakyMerge = (gh: Gh, log: (line: string) => void): Promise<MergeResult> => {
    const main = fakeMain();
    return mergeThroughPull(request(), gh, main, ciProof(gh, REPO, HEAD, FLAKY, fakeWaiter(), POLLING), log, () => undefined, directLanding(gh, main, { waiter: fakeWaiter(), polling: MERGE_SETTLE }), { waiter: fakeWaiter(), polling: PULL_HEAD_SETTLE });
  };
  const recovers = fakeGitHub({ rounds: [testFails, green] });
  const log: string[] = [];
  assert.equal((await flakyMerge(recovers.gh, line => log.push(line))).kind, 'merged');
  assert.ok(log.includes('passed only on a re-run: test; each is a flake to fix, not to re-run for good'), log.join('\n'));
  assert.deepEqual(recovers.writes.filter(args => args[1] === COMMENT_PATH), [
    ['api', COMMENT_PATH, '-X', 'POST', '-f', 'body=Proven after a re-run: `test` failed on the first attempt and passed on the second. Each is a flaky check to fix.'],
  ]);
  const order = recovers.writes.map(args => args[1]);
  assert.ok(order.indexOf(COMMENT_PATH) < order.indexOf(`repos/${REPO}/pulls/3/merge`), 'the note is posted once proven, before the merge');

  const passing = fakeGitHub({ rounds: [green] });
  assert.equal((await flakyMerge(passing.gh, () => undefined)).kind, 'merged');
  assert.ok(!passing.writes.some(args => args[1] === COMMENT_PATH), 'a first-attempt pass gets no flake note');

  const unwritable = fakeGitHub({ rounds: [testFails, green], comment: new Error('gh api comments: HTTP 403: Resource not accessible') });
  const unwritten: string[] = [];
  assert.equal((await flakyMerge(unwritable.gh, line => unwritten.push(line))).kind, 'merged', 'a comment that fails never stops a proven merge');
  assert.ok(unwritten.includes('could not comment on #3: gh api comments: HTTP 403: Resource not accessible'), unwritten.join('\n'));
});

test('a check read GitHub gives no answer to is read again at each poll up to CHECK_READ_TRIES in a row; that many, or a 4xx, end the wait (T2988, #1234)', async () => {
  const failingReads = (failures: readonly (string | undefined)[], rounds: readonly (readonly JobState[])[] = [green]): { gh: Gh; reads: () => number } => {
    const { gh } = fakeGitHub({ rounds });
    let reads = 0;
    return {
      gh: args => {
        if (args[1]?.includes('/actions/runs?head_sha=') === true) {
          const failure = failures[reads];
          reads += 1;
          if (failure !== undefined) throw new Error(`gh api ${args[1]}: ${failure}`);
        }
        return gh(args);
      },
      reads: () => reads,
    };
  };
  // Two in a row (a connect timeout, then a reset), then an answer: the wait goes on to the checks' verdict.
  const twice = failingReads(['connect ETIMEDOUT', 'read ECONNRESET']);
  const waiter = fakeWaiter();
  const log: string[] = [];
  assert.equal((await waitForChecks(twice.gh, REPO, SHA, HEAD, CHECKS, waiter, POLLING, line => log.push(line))).verdict, 'passed');
  assert.deepEqual(waiter.slept, [MINUTE, MINUTE]);
  assert.equal(twice.reads(), 3);
  assert.match(log[0] ?? '', new RegExp(`^reading the checks got no answer from GitHub \\(gh api repos/Owner/repo/actions/runs\\?head_sha=abc1234def&per_page=100: connect ETIMEDOUT\\): no answer 1 of ${CHECK_READ_TRIES} in a row, reading them again at the next poll$`));
  assert.match(log[1] ?? '', new RegExp(`\\(gh api .*: read ECONNRESET\\): no answer 2 of ${CHECK_READ_TRIES} in a row, reading them again at the next poll$`));

  // Every read with no answer: the wait ends at the last try, with that try's error.
  const never = failingReads(Array.from({ length: CHECK_READ_TRIES }, (_, index) => `connect ETIMEDOUT try ${index + 1}`));
  await assert.rejects(waitForChecks(never.gh, REPO, SHA, HEAD, CHECKS, fakeWaiter(), POLLING), new RegExp(`connect ETIMEDOUT try ${CHECK_READ_TRIES}$`));
  assert.equal(never.reads(), CHECK_READ_TRIES);

  const refused = failingReads(['HTTP 404: Not Found']);
  await assert.rejects(waitForChecks(refused.gh, REPO, SHA, HEAD, CHECKS, fakeWaiter(), POLLING), /HTTP 404/);
  assert.equal(refused.reads(), 1);

  // Bad reads with a good one between start the count again: only CHECK_READ_TRIES in a row end the wait.
  const apart = failingReads(['HTTP 503', undefined, 'HTTP 503'], [[['gates', 'queued', null]], green]);
  assert.equal((await waitForChecks(apart.gh, REPO, SHA, HEAD, CHECKS, fakeWaiter(), POLLING)).verdict, 'passed');
  assert.equal(apart.reads(), 4);
});

test("realMergeDeps reads a head's work by the shipped repos.json, whose release manifest the ship sets again (T4298)", () => {
  // A merge given the version files without the manifest threw on the profile's regenerated paths for every head.
  const repo = new TempRepo('merge-deps').init();
  try {
    repo.write('a.txt', 'a\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'a');
    repo.git('update-ref', 'refs/remotes/origin/main', repo.git('rev-parse', 'HEAD').trim());
    repo.git('remote', 'add', 'origin', 'https://github.com/teamrig/teamrig.git');
    repo.write('b.txt', 'b\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'core: b');
    assert.deepEqual(realMergeDeps(repo.dir).workOf('HEAD').map(commit => [commit.subject, commit.merge]), [['core: b', false]]);
  } finally {
    repo.remove();
  }
});
