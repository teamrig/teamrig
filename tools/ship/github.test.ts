import assert from 'node:assert/strict';
import { type Mock, mock, test } from 'node:test';
import { type CheckOutcome, type Gh, type GhSpawn, type Job, type JobsMemo, type Run, JOBS_REREAD_MS, evaluate, GH_LIMITS, GITHUB_REFUSAL, ghLimitsOn, ghWithToken, heldRunsOf, spawnBounded, newestRuns, parseCheckSuites, parseJobs, parseRun, parseRuns, parseStatuses, plannedOut, readChecks, rerunFailedJobs, runIdsOfCheckRuns, settleJobs, UNSTARTED_LAST_RERUN_ATTEMPT, verdictOf } from './github.ts';

const TOKEN = ['github', '_pat_', 'secret_value'].join('');
const REPO = 'Owner/repo';
const SHA = 'abc1234';
/** The time a check read runs at, for reads whose jobs carry no times, so the limit cuts none of them. */
const NOW = Date.parse('2026-11-16T10:00:00Z');

test('gh gets the token in its own environment only', () => {
  const spawn = mock.fn<GhSpawn>(() => ({ status: 0, stdout: '{}', stderr: '' }));
  const gh = ghWithToken(TOKEN, spawn);
  assert.equal(gh(['api', 'user']), '{}');
  const call = spawn.mock.calls[0];
  assert.deepEqual(call?.arguments[0], ['api', 'user']);
  assert.equal(call?.arguments[1]['GH_TOKEN'], TOKEN);
  assert.equal(call?.arguments[1]['GH_PROMPT_DISABLED'], '1');
  assert.notEqual(process.env['GH_TOKEN'], TOKEN);
});

test('a failed gh call throws its first error line and never the token', () => {
  const gh = ghWithToken(TOKEN, () => ({ status: 1, stdout: '', stderr: '\nHTTP 403: Resource not accessible by personal access token\n' }));
  assert.throws(() => gh(['api', 'repos/x/y/check-runs']), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'gh api repos/x/y/check-runs: HTTP 403: Resource not accessible by personal access token');
    assert.doesNotMatch(error.message, /secret_value/);
    return true;
  });
  assert.throws(() => ghWithToken(TOKEN, () => ({ status: null, stdout: '', stderr: '' }))(['pr', 'list']), /gh pr list: exit by a signal/);
});

test('a gh call stopped at a limit throws why, before its exit status', () => {
  const gh = ghWithToken(TOKEN, () => ({ status: null, stdout: '', stderr: '', error: 'no answer in 120 s, stopped' }));
  assert.throws(() => gh(['api', 'repos/x/y/pulls']), { message: 'gh api repos/x/y/pulls: no answer in 120 s, stopped' });
});

test('gh runs bounded: 2 minutes and a buffer far past any real answer', () => {
  assert.deepEqual(GH_LIMITS, { timeoutMs: 120_000, maxBuffer: 64 * 1024 * 1024 });
});

test('a bounded child that never answers is killed at its time limit and named so', () => {
  const started = Date.now();
  const result = spawnBounded(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], process.env, { timeoutMs: 300, maxBuffer: 1024 });
  assert.ok(Date.now() - started < 10_000, 'stopped well before the child would end');
  assert.equal(result.error, 'no answer in 0.3 s, stopped');
  assert.equal(result.outOfTime, true);
});

test('a bounded child printing past its buffer is killed and named so', () => {
  const result = spawnBounded(process.execPath, ['-e', 'process.stdout.write("x".repeat(10240))'], process.env, { timeoutMs: 10_000, maxBuffer: 1024 });
  assert.equal(result.error, 'answer over 1024 bytes, stopped');
  assert.equal(result.outOfTime, undefined);
});

test('a bounded child within its limits answers as spawned', () => {
  const result = spawnBounded(process.execPath, ['-e', 'process.stdout.write("ok")'], process.env, { timeoutMs: 10_000, maxBuffer: 1024 });
  assert.deepEqual(result, { status: 0, stdout: 'ok', stderr: '' });
});

test('the host time scale stretches the time a gh call gets, never its buffer', () => {
  assert.deepEqual(ghLimitsOn({}), GH_LIMITS);
  assert.deepEqual(ghLimitsOn({ TEAMRIG_TIME_SCALE: '4' }), { ...GH_LIMITS, timeoutMs: 4 * GH_LIMITS.timeoutMs });
});

/** A gh whose every call is stopped at its time limit, and the calls it got. */
const slowGh = (): Mock<GhSpawn> => mock.fn<GhSpawn>(() => ({ status: null, stdout: '', stderr: '', error: 'no answer in 120 s, stopped', outOfTime: true }));

test('a gh read stopped at its time limit is run once more, and its answer then counts', () => {
  const spawn = slowGh();
  spawn.mock.mockImplementationOnce(() => ({ status: 0, stdout: '[]', stderr: '' }), 1);
  assert.equal(ghWithToken(TOKEN, spawn)(['api', 'repos/x/y/pulls?state=open']), '[]');
  assert.equal(spawn.mock.callCount(), 2);
});

test('a gh read stopped at its time limit twice says so', () => {
  for (const args of [['api', 'repos/x/y/pulls'], ['api', 'repos/x/y/pulls', '--jq', '.[]'], ['api', 'search/issues', '-X', 'GET', '-f', 'q=x'], ['pr', 'checks', '7'], ['api', 'graphql', '-f', 'query=query($n: Int!) { x }']]) {
    const spawn = slowGh();
    assert.throws(() => ghWithToken(TOKEN, spawn)(args), /no answer in 120 s, stopped; tried twice$/, args.join(' '));
    assert.equal(spawn.mock.callCount(), 2, args.join(' '));
  }
});

test('a gh write stopped at its time limit is never run again, and its message is no refusal by GitHub', () => {
  const writes = [
    ['api', 'repos/x/y/pulls/7/merge', '-X', 'PUT', '-f', 'sha=abc'],
    ['api', 'repos/x/y/pulls', '-X', 'POST'],
    ['api', 'repos/x/y/pulls/7', '-X', 'PATCH', '-f', 'state=closed'],
    ['api', 'repos/x/y/issues/7/comments', '-f', 'body=x'],
    ['api', 'graphql', '-f', 'query=mutation($id: ID!) { x }'],
  ];
  for (const args of writes) {
    const spawn = slowGh();
    assert.throws(() => ghWithToken(TOKEN, spawn)(args), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /whether GitHub did it is unknown/);
      assert.doesNotMatch(error.message, GITHUB_REFUSAL);
      return true;
    }, args.join(' '));
    assert.equal(spawn.mock.callCount(), 1, args.join(' '));
  }
});

test('a gh read stopped for any other reason is not run again', () => {
  const spawn = mock.fn<GhSpawn>(() => ({ status: null, stdout: '', stderr: '', error: 'answer over 67108864 bytes, stopped' }));
  assert.throws(() => ghWithToken(TOKEN, spawn)(['api', 'user']), { message: 'gh api user: answer over 67108864 bytes, stopped' });
  assert.equal(spawn.mock.callCount(), 1);
});

test('parses runs, jobs and statuses, and refuses a body of the wrong shape', () => {
  assert.deepEqual(parseRuns('{"workflow_runs":[{"id":7,"workflow_id":1,"event":"push","run_number":3,"run_attempt":2,"head_branch":"t9-x"},{"id":8,"workflow_id":1,"event":"push","run_number":4,"run_attempt":1,"head_branch":null}]}'), [
    { id: 7, workflowId: 1, event: 'push', runNumber: 3, runAttempt: 2, branch: 't9-x', status: null },
    { id: 8, workflowId: 1, event: 'push', runNumber: 4, runAttempt: 1, branch: null, status: null },
  ]);
  assert.deepEqual(parseJobs('{"jobs":[{"name":"a","status":"completed","conclusion":"success","steps":[{"name":"x"}]},{"name":"b","status":"queued","conclusion":null}]}', { id: 9, runAttempt: 2 }), [
    { name: 'a', status: 'completed', conclusion: 'success', runId: 9, runAttempt: 2, started: true },
    { name: 'b', status: 'queued', conclusion: null, runId: 9, runAttempt: 2, started: false },
  ]);
  assert.deepEqual(parseStatuses('{"state":"success","statuses":[{"context":"ext/ci","state":"success"}]}'), [{ context: 'ext/ci', state: 'success' }]);
  assert.throws(() => parseRuns('{"message":"Not Found"}'), /actions runs: expected a "workflow_runs" list/);
  assert.throws(() => parseRuns('{"workflow_runs":[{"id":"7"}]}'), /run: "id" is not a number/);
  assert.throws(() => parseJobs('{"jobs":[{"status":"completed"}]}', { id: 9, runAttempt: 1 }), /job: "name" is not a string/);
});

test('keeps the newest run of each workflow and event, so an older cancelled run does not count', () => {
  const run = (id: number, workflowId: number, event: string, runNumber: number, runAttempt = 1): Run => ({ id, workflowId, event, runNumber, runAttempt, branch: 'dev', status: 'completed' });
  const kept = newestRuns([run(1, 1, 'push', 4), run(2, 1, 'push', 5), run(3, 1, 'pull_request', 6), run(4, 1, 'pull_request', 6, 2), run(5, 2, 'push', 1)]);
  assert.deepEqual(kept.map(({ id }) => id).sort(), [2, 4, 5]);
});

const job = (name: string, conclusion: string | null, status = 'completed'): Job => ({ name, status, conclusion, runId: 1, runAttempt: 1, started: true });
/** A job GitHub cancelled while it waited for a runner: no step ran (PR 937's macOS job). */
const unstarted = (name: string, runId: number, runAttempt = 1): Job => ({ name, status: 'completed', conclusion: 'cancelled', runId, runAttempt, started: false });

test('a check passes only when every run of it succeeded', () => {
  const outcomes = evaluate(
    ['gates', 'test (ubuntu-latest, node 22)', 'test (macos-latest, node 24)', 'lint', 'ext/ci', 'skipped one', 'absent'],
    [job('gates', 'success'), job('test (ubuntu-latest, node 22)', 'success'), job('test (ubuntu-latest, node 22)', 'failure'), job('test (macos-latest, node 24)', null, 'in_progress'), job('lint', 'success'), job('skipped one', 'skipped')],
    [{ context: 'ext/ci', state: 'pending' }],
  );
  assert.deepEqual(
    outcomes.map(({ name, state }) => `${name}: ${state}`),
    ['gates: passed', 'test (ubuntu-latest, node 22): failed', 'test (macos-latest, node 24): pending', 'lint: passed', 'ext/ci: pending', 'skipped one: failed', 'absent: missing'],
  );
  assert.equal(outcomes[1]?.detail, 'success, failure');
});

test('the verdict fails on any failure, passes only when all passed, and waits otherwise', () => {
  assert.equal(verdictOf(evaluate(['a'], [job('a', 'success')], [])), 'passed');
  assert.equal(verdictOf(evaluate(['a', 'b'], [job('a', 'success')], [])), 'waiting');
  assert.equal(verdictOf(evaluate(['a', 'b'], [job('a', 'timed_out'), job('b', null, 'queued')], [])), 'failed');
  assert.equal(verdictOf(evaluate(['a'], [], [{ context: 'a', state: 'success' }])), 'passed');
  assert.equal(verdictOf(evaluate(['a'], [], [{ context: 'a', state: 'error' }])), 'failed');
});

test('a check short only by jobs cancelled before any step ran, in a first attempt, is unstarted and names its runs', () => {
  const [outcome] = evaluate(['mac'], [unstarted('mac', 7), unstarted('mac', 7), job('mac', 'success'), unstarted('mac', 8)], []);
  assert.deepEqual(outcome, { name: 'mac', state: 'unstarted', detail: 'cancelled before any step ran, cancelled before any step ran, success, cancelled before any step ran', reruns: [{ runId: 7, attempt: 1 }, { runId: 8, attempt: 1 }] });
  assert.equal(verdictOf(evaluate(['a', 'mac'], [job('a', 'success'), unstarted('mac', 7)], [])), 'rerun');
});

test('an unstarted cancel on the second attempt still waits on a re-run: hosted macOS capacity can starve a leg twice (T6492)', () => {
  const [again] = evaluate(['mac'], [unstarted('mac', 7, UNSTARTED_LAST_RERUN_ATTEMPT)], []);
  assert.deepEqual(again, { name: 'mac', state: 'unstarted', detail: 'cancelled before any step ran, again on attempt 2', reruns: [{ runId: 7, attempt: 2 }] });
});

test('an unstarted cancel fails once it comes back past the re-run cap, or when any other run of the check failed', () => {
  const [again] = evaluate(['mac'], [unstarted('mac', 7, UNSTARTED_LAST_RERUN_ATTEMPT + 1)], []);
  assert.deepEqual(again, { name: 'mac', state: 'failed', detail: 'cancelled before any step ran, again on attempt 3', reruns: [] });
  assert.equal(evaluate(['mac'], [unstarted('mac', 7), job('mac', 'failure')], [])[0]?.state, 'failed');
  assert.equal(evaluate(['mac'], [unstarted('mac', 7)], [{ context: 'mac', state: 'error' }])[0]?.state, 'failed');
  assert.equal(evaluate(['mac'], [{ ...unstarted('mac', 7), started: true }], [])[0]?.state, 'failed', 'a job cancelled after a step began is a fail');
});

test('the verdict fails over a rerun, and waits over one while any check runs or is missing', () => {
  assert.equal(verdictOf(evaluate(['a', 'mac'], [job('a', 'failure'), unstarted('mac', 7)], [])), 'failed');
  assert.equal(verdictOf(evaluate(['a', 'mac'], [job('a', null, 'in_progress'), unstarted('mac', 7)], [])), 'waiting');
  assert.equal(verdictOf(evaluate(['absent', 'mac'], [unstarted('mac', 7)], [])), 'waiting');
});

test('the summary job failing only beside unstarted legs of its run is their echo, re-run with them', () => {
  const legs = [job('a', 'success'), unstarted('mac', 1)];
  const [, mac, all] = evaluate(['a', 'mac', 'all'], [...legs, job('all', 'failure')], [], 'all');
  assert.deepEqual(all, { name: 'all', state: 'unstarted', detail: 'failure, an echo of legs cancelled before any step ran', reruns: [{ runId: 1, attempt: 1 }] });
  assert.equal(mac?.state, 'unstarted');
});

test('the summary job fails when any other leg of its run failed, past the re-run cap, alone, in another run, or with no summary named', () => {
  const stateOfAll = (jobs: readonly Job[], summary: string | null = 'all'): string | undefined => evaluate(['all'], jobs, [], summary)[0]?.state;
  assert.equal(stateOfAll([unstarted('mac', 1), job('lint', 'failure'), job('all', 'failure')]), 'failed', 'a leg the merge does not wait for still fails it');
  assert.equal(stateOfAll([unstarted('mac', 1), job('lint', 'skipped'), job('all', 'failure')]), 'failed', 'a skipped leg is no echo');
  const capped = UNSTARTED_LAST_RERUN_ATTEMPT + 1;
  assert.equal(stateOfAll([unstarted('mac', 1, capped), { ...job('all', 'failure'), runAttempt: capped }]), 'failed');
  assert.equal(stateOfAll([unstarted('mac', 1, 2), { ...job('all', 'failure'), runAttempt: 2 }]), 'unstarted', 'a second starve still echoes (T6492)');
  assert.equal(stateOfAll([job('all', 'failure')]), 'failed');
  assert.equal(stateOfAll([unstarted('mac', 2), job('all', 'failure')]), 'failed');
  assert.equal(stateOfAll([unstarted('mac', 1), job('all', 'failure')], null), 'failed');
  assert.equal(stateOfAll([unstarted('mac', 1), job('all', 'cancelled')]), 'failed', 'only a summary failure echoes');
});

test('a re-run posts rerun-failed-jobs for the run', () => {
  const gh = mock.fn<Gh>(() => '');
  rerunFailedJobs(gh, REPO, 7);
  assert.deepEqual(gh.mock.calls[0]?.arguments[0], ['api', `repos/${REPO}/actions/runs/7/rerun-failed-jobs`, '-X', 'POST']);
});

test('lists the links of the sha\'s pull_request runs held for approval, and no other run (T5915)', () => {
  const gh = mock.fn<Gh>(() =>
    JSON.stringify({
      workflow_runs: [
        { id: 30, conclusion: 'action_required' },
        { id: 31, conclusion: 'success' },
        { id: 32, conclusion: null },
        { id: 33, conclusion: 'action_required' },
      ],
    }),
  );
  assert.deepEqual(heldRunsOf(gh, REPO, SHA), [`https://github.com/${REPO}/actions/runs/30`, `https://github.com/${REPO}/actions/runs/33`]);
  assert.deepEqual(gh.mock.calls[0]?.arguments[0], ['api', `repos/${REPO}/actions/runs?head_sha=${SHA}&event=pull_request&per_page=100`]);
  assert.deepEqual(heldRunsOf(() => '{"workflow_runs":[]}', REPO, SHA), [], 'no run held: nothing to push again');
});

test('reads the newest runs\' latest jobs and the commit statuses of the sha', () => {
  const gh = mock.fn<Gh>(args => {
    const path = args[1] ?? '';
    if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=${SHA}`)) {
      return JSON.stringify({ workflow_runs: [{ id: 10, workflow_id: 1, event: 'push', run_number: 1, run_attempt: 1, head_branch: 'dev' }, { id: 11, workflow_id: 1, event: 'push', run_number: 2, run_attempt: 1, head_branch: 'dev' }] });
    }
    if (path === `repos/${REPO}/actions/runs/11/jobs?filter=latest&per_page=100`) return JSON.stringify({ jobs: [{ name: 'gates', status: 'completed', conclusion: 'success' }] });
    if (path === `repos/${REPO}/commits/${SHA}/status`) return JSON.stringify({ statuses: [{ context: 'ext/ci', state: 'success' }] });
    throw new Error(`unexpected ${path}`);
  });
  assert.deepEqual(readChecks(gh, REPO, SHA, 'dev', { names: ['gates', 'ext/ci'], summary: null, flaky: [], conditional: [], scans: [], checkMinutes: 30 }, NOW).outcomes.map(({ state }) => state), ['passed', 'passed']);
  assert.equal(gh.mock.callCount(), 3);
});

test('a read awaits a runner only while the unfinished required jobs are all queued and no required status is pending (T8230)', () => {
  const read = (jobs: readonly (readonly [name: string, status: string])[], statuses: readonly (readonly [context: string, state: string])[] = []): boolean => {
    const gh: Gh = args => {
      const path = args[1] ?? '';
      if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=${SHA}`)) return JSON.stringify({ workflow_runs: [{ id: 11, workflow_id: 1, event: 'push', run_number: 2, run_attempt: 1, head_branch: 'dev' }] });
      if (path.startsWith(`repos/${REPO}/actions/runs/11/jobs`)) return JSON.stringify({ jobs: jobs.map(([name, status]) => ({ name, status, conclusion: status === 'completed' ? 'success' : null })) });
      if (path === `repos/${REPO}/commits/${SHA}/status`) return JSON.stringify({ statuses: statuses.map(([context, state]) => ({ context, state })) });
      throw new Error(`unexpected ${path}`);
    };
    return readChecks(gh, REPO, SHA, 'dev', { names: ['gates', 'macos', 'ext/ci'], summary: null, flaky: [], conditional: [], scans: [], checkMinutes: 30 }, NOW).awaitsRunner;
  };
  assert.equal(read([['gates', 'completed'], ['macos', 'queued']]), true);
  assert.equal(read([['gates', 'queued'], ['macos', 'queued']], [['ext/ci', 'success']]), true);
  assert.equal(read([['gates', 'in_progress'], ['macos', 'queued']]), false, 'a check still runs');
  assert.equal(read([['gates', 'completed'], ['macos', 'queued']], [['ext/ci', 'pending']]), false, 'a required status is under way');
  assert.equal(read([['gates', 'completed'], ['macos', 'completed']]), false, 'nothing is unfinished');
  assert.equal(read([['gates', 'completed'], ['macos', 'completed'], ['optional', 'queued']]), false, 'a job no merge requires holds nothing');
  assert.equal(read([['macos', 'queued'], ['optional', 'in_progress']]), true, 'a job no merge requires runs unseen');
});

test('a jobs memo spares the jobs call of a run GitHub has not changed, and reads again once it changes or grows old (T6376)', () => {
  let runFields: Record<string, unknown> = { run_attempt: 1, status: 'in_progress', updated_at: '2026-12-02T16:00:00Z' };
  const gh = mock.fn<Gh>(args => {
    const path = args[1] ?? '';
    if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=${SHA}`)) return JSON.stringify({ workflow_runs: [{ id: 11, workflow_id: 1, event: 'push', run_number: 2, head_branch: 'dev', ...runFields }] });
    if (path === `repos/${REPO}/actions/runs/11/jobs?filter=latest&per_page=100`) return JSON.stringify({ jobs: [{ name: 'gates', status: 'in_progress', conclusion: null }] });
    if (path === `repos/${REPO}/commits/${SHA}/status`) return '{"statuses":[]}';
    throw new Error(`unexpected ${path}`);
  });
  const required = { names: ['gates'], summary: null, flaky: [], conditional: [], scans: [], checkMinutes: 30 };
  const jobReads = (): number => gh.mock.calls.filter(call => (call.arguments[0][1] ?? '').includes('/jobs?')).length;
  const memo: JobsMemo = new Map();
  readChecks(gh, REPO, SHA, 'dev', required, NOW, memo);
  readChecks(gh, REPO, SHA, 'dev', required, NOW + 60_000, memo);
  assert.equal(jobReads(), 1, 'an unchanged run reuses its jobs');
  assert.equal(gh.mock.callCount(), 5, 'the second poll is the runs list and the status only');
  assert.deepEqual(readChecks(gh, REPO, SHA, 'dev', required, NOW + 60_000, memo).outcomes.map(({ state }) => state), ['pending'], 'the reused jobs keep their verdict');
  runFields = { ...runFields, updated_at: '2026-12-02T16:01:00Z' };
  readChecks(gh, REPO, SHA, 'dev', required, NOW + 60_000, memo);
  assert.equal(jobReads(), 2, 'a new change time reads again');
  runFields = { ...runFields, run_attempt: 2 };
  readChecks(gh, REPO, SHA, 'dev', required, NOW + 60_000, memo);
  assert.equal(jobReads(), 3, 'a re-run attempt reads again');
  runFields = { ...runFields, status: 'completed' };
  readChecks(gh, REPO, SHA, 'dev', required, NOW + 60_000, memo);
  assert.equal(jobReads(), 4, 'a new run status reads again');
  readChecks(gh, REPO, SHA, 'dev', required, NOW + 60_000 + JOBS_REREAD_MS, memo);
  assert.equal(jobReads(), 5, 'jobs as old as JOBS_REREAD_MS are read again');
  readChecks(gh, REPO, SHA, 'dev', required, NOW + 60_000 + JOBS_REREAD_MS);
  assert.equal(jobReads(), 6, 'with no memo every read reads the jobs');
  runFields = { run_attempt: 2, status: 'completed' };
  readChecks(gh, REPO, SHA, 'dev', required, NOW, memo);
  readChecks(gh, REPO, SHA, 'dev', required, NOW, memo);
  assert.equal(jobReads(), 8, 'a run with no change time is always read');
});

test('reads only the runs of the merged branch, so a cancelled run of the same sha on an earlier branch waits, not fails (T2749)', () => {
  // T2657: the sha re-pushed as t2657-b after t2657's Windows job was cancelled; the first merge read came before
  // t2657-b's run existed, so the only run was t2657's cancelled one, and the merge was refused at once.
  const runsOf = (withNew: boolean): string =>
    JSON.stringify({
      workflow_runs: [
        { id: 620, workflow_id: 1, event: 'pull_request', run_number: 620, run_attempt: 1, head_branch: 't2657' },
        ...(withNew ? [{ id: 621, workflow_id: 1, event: 'pull_request', run_number: 621, run_attempt: 1, head_branch: 't2657-b' }] : []),
      ],
    });
  const jobsOf: Readonly<Record<string, string>> = {
    [`repos/${REPO}/actions/runs/620/jobs?filter=latest&per_page=100`]: JSON.stringify({ jobs: [{ name: 'windows', status: 'completed', conclusion: 'cancelled', steps: [{ name: 'test' }] }] }),
    [`repos/${REPO}/actions/runs/621/jobs?filter=latest&per_page=100`]: JSON.stringify({ jobs: [{ name: 'windows', status: 'in_progress', conclusion: null, steps: [{ name: 'test' }] }] }),
  };
  const ghFor = (withNew: boolean): Gh => args => {
    const path = args[1] ?? '';
    if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=${SHA}`)) return runsOf(withNew);
    if (path === `repos/${REPO}/commits/${SHA}/status`) return '{"statuses":[]}';
    // Only the earlier branch's suite: the new branch's checks read a second way find none either.
    if (path.startsWith(`repos/${REPO}/commits/${SHA}/check-suites`)) return JSON.stringify({ check_suites: [{ id: 7, head_branch: 't2657' }] });
    const jobs = jobsOf[path];
    if (jobs === undefined) throw new Error(`unexpected ${path}`);
    return jobs;
  };
  const required = { names: ['windows'], summary: null, flaky: [], conditional: [], scans: [], checkMinutes: 30 };
  const before = readChecks(ghFor(false), REPO, SHA, 't2657-b', required, NOW);
  assert.equal(before.ciStarted, false, 'no run, suite or status of the new branch yet');
  assert.deepEqual(before.outcomes.map(({ state }) => state), ['missing']);
  assert.equal(verdictOf(before.outcomes), 'waiting');
  assert.deepEqual(readChecks(ghFor(true), REPO, SHA, 't2657-b', required, NOW).outcomes.map(({ state, detail }) => `${state}: ${detail}`), ['pending: in_progress']);
  assert.deepEqual(readChecks(ghFor(true), REPO, SHA, 't2657', required, NOW).outcomes.map(({ state }) => state), ['failed'], 'the earlier branch keeps its own verdict');
});

/**
 * GitHub's run list for a head whose run exists, as in the 12-02 'Webhooks and Actions' incident (#2967: the run list
 * of 1988b60 showed no run while its check runs had all passed): `suites` answers the check-suites read, and run 46
 * of branch `dev` has the jobs `jobs`.
 */
function emptyRunList(suites: string | Error, jobs: readonly { name: string; conclusion: string }[]): Mock<Gh> {
  return mock.fn<Gh>(args => {
    const path = args[1] ?? '';
    if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=${SHA}`)) return '{"workflow_runs":[]}';
    if (path === `repos/${REPO}/commits/${SHA}/check-suites?per_page=100`) {
      if (suites instanceof Error) throw suites;
      return suites;
    }
    if (path === `repos/${REPO}/commits/${SHA}/check-runs?per_page=100`) {
      return JSON.stringify({
        check_runs: [
          { name: 'gates', check_suite: { id: 5 }, details_url: `https://github.com/${REPO}/actions/runs/46/job/900` },
          { name: 'test', check_suite: { id: 5 }, details_url: `https://github.com/${REPO}/actions/runs/46/job/901` },
          { name: 'CodeQL', check_suite: { id: 6 }, details_url: `https://github.com/${REPO}/runs/902` },
          { name: 'gates', check_suite: { id: 8 }, details_url: `https://github.com/${REPO}/actions/runs/47/job/903` },
        ],
      });
    }
    if (path === `repos/${REPO}/actions/runs/46`) return JSON.stringify({ id: 46, workflow_id: 1, event: 'pull_request', run_number: 46, run_attempt: 1, head_branch: 'dev', status: 'completed' });
    if (path === `repos/${REPO}/actions/runs/46/jobs?filter=latest&per_page=100`) return JSON.stringify({ jobs: jobs.map(job => ({ ...job, status: 'completed', steps: [{ name: 'test' }] })) });
    if (path === `repos/${REPO}/commits/${SHA}/status`) return '{"statuses":[]}';
    throw new Error(`unexpected ${path}`);
  });
}

const SUITES = JSON.stringify({ check_suites: [{ id: 5, head_branch: 'dev' }, { id: 6, head_branch: 'dev' }, { id: 8, head_branch: 'old' }] });
const GATES_AND_TEST = { names: ['gates', 'test'], summary: null, flaky: [], conditional: [], scans: [], checkMinutes: 30 };

test('a run list that shows no run of the branch reads the runs from the check suites of that branch (T6400)', () => {
  const gh = emptyRunList(SUITES, [{ name: 'gates', conclusion: 'success' }, { name: 'test', conclusion: 'success' }]);
  const read = readChecks(gh, REPO, SHA, 'dev', GATES_AND_TEST, NOW);
  assert.deepEqual(read.outcomes.map(({ state }) => state), ['passed', 'passed']);
  assert.equal(read.ciStarted, true);
  const paths = gh.mock.calls.map(call => call.arguments[0][1]);
  assert.ok(paths.includes(`repos/${REPO}/actions/runs/46`), 'the run is read by the id its check runs link');
  assert.ok(!paths.includes(`repos/${REPO}/actions/runs/47`), "another branch's suite and a check run linking no run are left out");
  const failing = emptyRunList(SUITES, [{ name: 'gates', conclusion: 'success' }, { name: 'test', conclusion: 'failure' }]);
  assert.deepEqual(readChecks(failing, REPO, SHA, 'dev', GATES_AND_TEST, NOW).outcomes.map(({ state }) => state), ['passed', 'failed'], 'a run read this way keeps its own verdict');
});

test('the check suites are not read while the run list shows a run of the branch (T6400)', () => {
  const gh = mock.fn<Gh>(args => {
    const path = args[1] ?? '';
    if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=`)) return JSON.stringify({ workflow_runs: [{ id: 46, workflow_id: 1, event: 'pull_request', run_number: 46, run_attempt: 1, head_branch: 'dev' }] });
    if (path.startsWith(`repos/${REPO}/actions/runs/46/jobs`)) return JSON.stringify({ jobs: [{ name: 'gates', status: 'completed', conclusion: 'success', steps: [] }] });
    if (path.endsWith('/status')) return '{"statuses":[]}';
    throw new Error(`unexpected ${path}`);
  });
  readChecks(gh, REPO, SHA, 'dev', GATES_AND_TEST, NOW);
  assert.equal(gh.mock.callCount(), 3);
});

test("GitHub refusing the check suites leaves the checks as the run list gave them; a read with no answer still throws (T6400)", () => {
  const refused = emptyRunList(new Error('gh api repos/Owner/repo/commits/abc1234/check-suites?per_page=100: HTTP 403: Resource not accessible by personal access token'), []);
  const unknown = readChecks(refused, REPO, SHA, 'dev', GATES_AND_TEST, NOW);
  assert.deepEqual(unknown.outcomes.map(({ state }) => state), ['missing', 'missing']);
  assert.equal(unknown.ciStarted, true, 'a refused read says nothing about whether CI started');
  const unanswered = emptyRunList(new Error('gh api repos/Owner/repo/commits/abc1234/check-suites?per_page=100: HTTP 502: Bad Gateway'), []);
  assert.throws(() => readChecks(unanswered, REPO, SHA, 'dev', GATES_AND_TEST, NOW), /HTTP 502/);
});

test('parseCheckSuites and runIdsOfCheckRuns read the branch of each suite and the run each check run links', () => {
  assert.deepEqual(parseCheckSuites(JSON.stringify({ check_suites: [{ id: 5, head_branch: 'dev' }, { id: 6, head_branch: null }] })), [{ id: 5, branch: 'dev' }, { id: 6, branch: null }]);
  const runs = JSON.stringify({ check_runs: [{ check_suite: { id: 5 }, details_url: 'https://github.com/o/r/actions/runs/46/job/1' }, { check_suite: { id: 5 }, details_url: 'https://github.com/o/r/actions/runs/46/job/2' }, { check_suite: { id: 5 } }, { details_url: 'https://github.com/o/r/actions/runs/48/job/3' }] });
  assert.deepEqual(runIdsOfCheckRuns(runs, new Set([5])), [46], 'one id per run; a check run with no link or suite is left out');
  assert.equal(parseRun(JSON.stringify({ id: 46, workflow_id: 1, event: 'push', run_number: 3, run_attempt: 2, head_branch: 'dev' })).runAttempt, 2);
});

test('a flaky check that failed in its run\'s first attempt waits on a re-run; failing again on attempt 2 fails (T2988)', () => {
  const [first] = evaluate(['test'], [job('test', 'failure')], [], null, ['test']);
  assert.deepEqual(first, { name: 'test', state: 'flaky', detail: 'failure', reruns: [{ runId: 1, attempt: 1 }] });
  assert.equal(verdictOf(evaluate(['gates', 'test'], [job('gates', 'success'), job('test', 'failure')], [], null, ['test'])), 'rerun');
  assert.equal(evaluate(['test'], [{ ...job('test', 'failure'), runAttempt: 2 }], [], null, ['test'])[0]?.state, 'failed', 'a second failure is the change');
  assert.equal(evaluate(['test'], [job('test', 'failure')], [])[0]?.state, 'failed', 'a check not listed as flaky fails at once');
  assert.equal(evaluate(['test'], [job('test', 'cancelled')], [], null, ['test'])[0]?.state, 'failed', 'only a failure is re-run as flaky');
  assert.equal(evaluate(['test'], [job('test', 'failure')], [{ context: 'test', state: 'error' }], null, ['test'])[0]?.state, 'failed', 'a failed status is no flake');
});

test('a flaky failure beside any other failure fails at once; the summary echoing only a flaky leg waits on its re-run (T2988)', () => {
  assert.equal(verdictOf(evaluate(['gates', 'test'], [job('gates', 'failure'), job('test', 'failure')], [], null, ['test'])), 'failed');
  const [, , all] = evaluate(['gates', 'test', 'all'], [job('gates', 'success'), job('test', 'failure'), job('all', 'failure')], [], 'all', ['test']);
  assert.deepEqual(all, { name: 'all', state: 'flaky', detail: "failure, an echo of a flaky leg's failure", reruns: [{ runId: 1, attempt: 1 }] });
  const [, , beside] = evaluate(['gates', 'test', 'all'], [job('gates', 'failure'), job('test', 'failure'), job('all', 'failure')], [], 'all', ['test']);
  assert.equal(beside?.state, 'failed');
  const [mac, , unstartedAll] = evaluate(['mac', 'gates', 'all'], [unstarted('mac', 1), job('gates', 'success'), job('all', 'failure')], [], 'all', ['test']);
  assert.deepEqual([mac?.state, unstartedAll?.state], ['unstarted', 'unstarted'], 'a runner that never came stays unstarted');
});

test('a conditional check its run left out passes once the summary passed; before that, or unlisted, it still waits (T4617)', () => {
  const names = ['gates', 'mac', 'all'];
  const settled = (jobs: readonly Job[], conditional: readonly string[] = ['mac']): CheckOutcome[] => plannedOut(evaluate(names, jobs, [], 'all'), 'all', conditional);
  const docsRun = settled([job('gates', 'success'), job('all', 'success')]);
  assert.deepEqual(docsRun.map(({ name, state }) => `${name}: ${state}`), ['gates: passed', 'mac: passed', 'all: passed']);
  assert.equal(docsRun[1]?.detail, 'not made by its run, whose summary passed: a check this change does not need');
  assert.equal(verdictOf(docsRun), 'passed');
  assert.equal(verdictOf(settled([job('gates', 'success'), job('all', null, 'in_progress')])), 'waiting', 'the summary has not passed yet');
  assert.equal(verdictOf(settled([job('gates', 'success')])), 'waiting', 'no summary yet');
  assert.equal(verdictOf(settled([job('gates', 'success'), job('all', 'success')], [])), 'waiting', 'a check not listed as conditional waits');
  assert.equal(verdictOf(settled([job('gates', 'success'), job('mac', 'failure'), job('all', 'success')])), 'failed', 'a conditional check that ran keeps its verdict');
  assert.equal(verdictOf(plannedOut(evaluate(['mac'], [], []), null, ['mac'])), 'waiting', 'no summary named');
});

const T0 = Date.parse('2026-11-16T10:00:00Z');
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const run = (status: string | null): Run => ({ id: 1, workflowId: 1, event: 'push', runNumber: 1, runAttempt: 1, branch: 'dev', status });

test('reads each job\'s queue, start and completion times', () => {
  const [job1, job2] = parseJobs(`{"jobs":[{"name":"a","status":"in_progress","conclusion":null,"created_at":"${at(0)}","started_at":"${at(1)}","completed_at":null},{"name":"b","status":"queued","conclusion":null}]}`, { id: 9, runAttempt: 1 });
  assert.deepEqual([job1?.createdAt, job1?.startedAt, job1?.completedAt], [at(0), at(1), undefined]);
  assert.deepEqual([job2?.createdAt, job2?.startedAt], [undefined, undefined]);
});

test('a job listed running after its run completed is read as done: its conclusion, else failed (#1341)', () => {
  const [settled] = settleJobs([job('test', 'success', 'in_progress')], [run('completed')], undefined, 30);
  assert.ok(settled);
  assert.equal(evaluate(['test'], [settled], [])[0]?.state, 'passed', 'a success GitHub already gave passes at once');
  const [none] = settleJobs([job('test', null, 'in_progress')], [run('completed')], undefined, 30);
  assert.ok(none);
  const [outcome] = evaluate(['test'], [none], []);
  assert.deepEqual([outcome?.state, outcome?.detail], ['failed', 'failure, listed in_progress after its run completed, with no conclusion']);
  const [stamped] = settleJobs([{ ...job('test', null, 'in_progress'), completedAt: at(5) }], [run('in_progress')], undefined, 30);
  assert.equal(stamped?.note, 'listed in_progress after its completion time was set, with no conclusion');
});

test('a run read as completed settles only its own attempt\'s jobs, so a re-run\'s queued jobs still wait (#1341)', () => {
  const rerunJob = { ...job('test', null, 'queued'), jobAttempt: 2 };
  assert.equal(settleJobs([rerunJob], [run('completed')], undefined, 30)[0]?.status, 'queued');
  assert.equal(settleJobs([{ ...rerunJob, jobAttempt: 1 }], [run('completed')], undefined, 30)[0]?.status, 'completed');
  const [parsed] = parseJobs('{"jobs":[{"name":"a","status":"queued","conclusion":null,"run_attempt":2}]}', { id: 9, runAttempt: 1 });
  assert.equal(parsed?.jobAttempt, 2);
});

test('a job running for checkMinutes or more fails, naming its minutes and the limit (#1341)', () => {
  const running = { ...job('test', null, 'in_progress'), createdAt: at(0), startedAt: at(10) };
  assert.equal(settleJobs([running], [run('in_progress')], T0 + 31 * 60_000, 30)[0]?.status, 'in_progress', 'a running job counts from its start');
  const [late] = settleJobs([running], [run('in_progress')], T0 + 40 * 60_000, 30);
  assert.deepEqual([late?.status, late?.conclusion, late?.note, late?.limited], ['completed', 'failure', 'in_progress 30 min, past the 30 min limit (checkMinutes)', true]);
  assert.ok(late);
  assert.equal(evaluate(['test'], [late], [])[0]?.detail, 'failure, in_progress 30 min, past the 30 min limit (checkMinutes)');
  assert.equal(settleJobs([running], [run('in_progress')], T0 + 15 * 60_000, 5)[0]?.limited, true, 'the limit is the repository\'s');
  assert.equal(settleJobs([running], [run('in_progress')], undefined, 30)[0], running, 'with no time now the job stays as listed');
  assert.equal(settleJobs([job('test', null, 'in_progress')], [run('in_progress')], T0 + 99 * 60_000, 30)[0]?.status, 'in_progress', 'with no time to count from it stays too');
});

test('a job no runner has taken stays as listed past checkMinutes, though GitHub dates its start from the queue (T8231)', () => {
  for (const status of ['queued', 'waiting', 'pending']) {
    const unstarted = { ...job('test', null, status), createdAt: at(0), startedAt: at(0) };
    assert.equal(settleJobs([unstarted], [run('in_progress')], T0 + 99 * 60_000, 30)[0], unstarted, status);
  }
});

test('a check failed by the time limit is never re-run as flaky (#1341)', () => {
  const [late] = settleJobs([{ ...job('test', null, 'in_progress'), startedAt: at(0) }], [run('in_progress')], T0 + 30 * 60_000, 30);
  assert.ok(late);
  assert.equal(evaluate(['test'], [late], [], null, ['test'])[0]?.state, 'failed');
});

test('readChecks settles the jobs it reads at the time given (#1341)', () => {
  const gh = mock.fn<Gh>(args => {
    const path = args[1] ?? '';
    if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=${SHA}`)) {
      return JSON.stringify({ workflow_runs: [{ id: 10, workflow_id: 1, event: 'push', run_number: 1, run_attempt: 1, head_branch: 'dev', status: 'completed' }] });
    }
    if (path.startsWith(`repos/${REPO}/actions/runs/10/jobs`)) return JSON.stringify({ jobs: [{ name: 'gates', status: 'in_progress', conclusion: 'success' }, { name: 'test', status: 'in_progress', conclusion: null }] });
    if (path === `repos/${REPO}/commits/${SHA}/status`) return '{"statuses":[]}';
    throw new Error(`unexpected ${path}`);
  });
  assert.deepEqual(readChecks(gh, REPO, SHA, 'dev', { names: ['gates', 'test'], summary: null, flaky: [], conditional: [], scans: [], checkMinutes: 30 }, T0).outcomes.map(({ state }) => state), ['passed', 'failed']);
});

/** A code scan as teamrig's repos.json names it, and the gates check beside it. */
const SCAN = { job: 'scan (js)', result: 'CodeQL', app: 'code-scanner' };
const WITH_SCAN = { names: ['gates'], summary: null, flaky: [], conditional: [], scans: [SCAN], checkMinutes: 30 };
const CHECK_RUNS = `repos/${REPO}/commits/${SHA}/check-runs?check_name=CodeQL&per_page=100`;

interface FakeCheckRun {
  id: number;
  status: string;
  conclusion: string | null;
  title?: string;
  app?: string;
}

/** A head whose run has `jobs` (name to conclusion, null while it is queued), and the check runs named as the scan's result. */
function scannedHead(jobs: Readonly<Record<string, string | null>>, results: readonly FakeCheckRun[] | Error): Mock<Gh> {
  return mock.fn<Gh>(args => {
    const path = args[1] ?? '';
    if (path.startsWith(`repos/${REPO}/actions/runs?head_sha=${SHA}`)) return JSON.stringify({ workflow_runs: [{ id: 11, workflow_id: 1, event: 'pull_request', run_number: 1, run_attempt: 1, head_branch: 'dev' }] });
    if (path.startsWith(`repos/${REPO}/actions/runs/11/jobs`)) {
      return JSON.stringify({ jobs: Object.entries(jobs).map(([name, conclusion]) => ({ name, conclusion, status: conclusion === null ? 'queued' : 'completed', steps: conclusion === null ? [] : [{ name: 'run' }] })) });
    }
    if (path === `repos/${REPO}/commits/${SHA}/status`) return '{"statuses":[]}';
    if (path === CHECK_RUNS) {
      if (results instanceof Error) throw results;
      return JSON.stringify({ check_runs: results.map(({ id, status, conclusion, title, app }) => ({ id, status, conclusion, html_url: `https://github.com/${REPO}/runs/${id}`, output: { title: title ?? null }, app: { slug: app ?? SCAN.app } })) });
    }
    throw new Error(`unexpected ${path}`);
  });
}

const SCANNED = { gates: 'success', [SCAN.job]: 'success' };
const scanStates = (gh: Gh): string[] => readChecks(gh, REPO, SHA, 'dev', WITH_SCAN, NOW).outcomes.map(({ name, state }) => `${name}: ${state}`);
const readsResult = (gh: Mock<Gh>): boolean => gh.mock.calls.some(call => call.arguments[0][1] === CHECK_RUNS);

test('a scan whose job passed fails the head when its app reports a new finding, naming it (T6553)', () => {
  // PR 2883: the scan's job passed, as the scan ran, while the app's own check failed on a new alert.
  const gh = scannedHead(SCANNED, [{ id: 7, status: 'completed', conclusion: 'failure', title: '1 new alert' }]);
  const { outcomes } = readChecks(gh, REPO, SHA, 'dev', WITH_SCAN, NOW);
  assert.equal(verdictOf(outcomes), 'failed');
  assert.deepEqual(outcomes[2], { name: 'CodeQL', state: 'failed', detail: `failure, 1 new alert, https://github.com/${REPO}/runs/7`, reruns: [] });
});

test('a scan passes on its app\'s success alone: a neutral result fails, one not there or not done yet waits (T6553)', () => {
  const resultOf = (...results: readonly FakeCheckRun[]): string | undefined => scanStates(scannedHead(SCANNED, results))[2];
  assert.equal(resultOf({ id: 7, status: 'completed', conclusion: 'success' }), 'CodeQL: passed');
  assert.equal(resultOf({ id: 7, status: 'completed', conclusion: 'neutral' }), 'CodeQL: failed');
  assert.equal(resultOf({ id: 7, status: 'in_progress', conclusion: null }), 'CodeQL: pending');
  assert.equal(resultOf(), 'CodeQL: missing');
  assert.equal(resultOf({ id: 7, status: 'completed', conclusion: 'success', app: 'another-app' }), 'CodeQL: missing', "another app's check of that name says nothing of the scan");
});

test('the newest result of a scan counts, in whatever order GitHub lists them (T6553)', () => {
  const older: FakeCheckRun = { id: 7, status: 'completed', conclusion: 'failure' };
  const newer: FakeCheckRun = { id: 8, status: 'completed', conclusion: 'success' };
  assert.equal(scanStates(scannedHead(SCANNED, [older, newer]))[2], 'CodeQL: passed');
  assert.equal(scanStates(scannedHead(SCANNED, [newer, older]))[2], 'CodeQL: passed');
});

test('a scan\'s result is read only once its job and every check passed, and never for a change it skips (T6553)', () => {
  const cases: readonly (readonly [jobs: Readonly<Record<string, string | null>>, states: readonly string[]])[] = [
    [{ gates: 'success' }, ['gates: passed']],
    [{ gates: 'success', [SCAN.job]: null }, ['gates: passed', 'scan (js): pending']],
    [{ gates: 'success', [SCAN.job]: 'failure' }, ['gates: passed', 'scan (js): failed']],
    [{ gates: null, [SCAN.job]: 'success' }, ['gates: pending', 'scan (js): passed']],
  ];
  for (const [jobs, states] of cases) {
    const gh = scannedHead(jobs, []);
    assert.deepEqual(scanStates(gh), states);
    assert.equal(readsResult(gh), false, states.join(', '));
  }
});

test('a scan\'s queued job counts as waiting for a runner (T6553)', () => {
  assert.equal(readChecks(scannedHead({ gates: 'success', [SCAN.job]: null }, []), REPO, SHA, 'dev', WITH_SCAN, NOW).awaitsRunner, true);
});

test('with no scan listed, a scan\'s job and result are not looked at (T6553)', () => {
  const gh = scannedHead({ gates: 'success', [SCAN.job]: 'failure' }, []);
  assert.deepEqual(readChecks(gh, REPO, SHA, 'dev', { ...WITH_SCAN, scans: [] }, NOW).outcomes.map(({ name }) => name), ['gates']);
  assert.equal(readsResult(gh), false);
});

test('GitHub refusing the read of a scan\'s result throws: an unread result is no pass (T6553)', () => {
  const refused = scannedHead(SCANNED, new Error(`gh api ${CHECK_RUNS}: HTTP 403: Resource not accessible by personal access token`));
  assert.throws(() => scanStates(refused), GITHUB_REFUSAL);
});
