import { spawnSync } from 'node:child_process';
import { scaledLimitMs } from '../../src/core/time-limit.ts';
import { isRecord, listAt, numberAt, recordOf, stringAt } from './json.ts';
import type { Scan } from './repos.ts';

/**
 * ship's GitHub reads and writes through `gh api`, with the ship token in that child's GH_TOKEN only.
 * The token is fine-grained, and fine-grained tokens get no Checks permission (a GitHub App one), so the
 * proof that a check passed comes from the Actions jobs of the head sha (Actions: read) and its commit
 * statuses (Commit statuses: read). A listed check that neither shows is missing, and missing is a fail. Only when the
 * Actions run list shows no run of the head are the commit's check suites read, to find its runs a second way; on a
 * public repo any token reads them, and a refusal leaves the checks as the run list gave them (`runsFromSuites`). A code
 * scan's result is another app's check run, so it is read from the commit's check runs, on a public repo only
 * (`scanOutcome`).
 * Actions: write lets the merge re-run a job GitHub cancelled before any step ran (`rerunFailedJobs`).
 */

/**
 * Runs `gh` with the given arguments and returns stdout; throws when gh fails, naming the first two
 * arguments, so a write puts its path second (`api repos/o/r/pulls -X POST ...`).
 */
export type Gh = (args: readonly string[]) => string;

export interface GhSpawned {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Why the child was stopped or never ran (out of time, answer too large), when it was. */
  error?: string;
  /** Whether its time limit stopped it, so what it had done by then is unknown. */
  outOfTime?: true;
}

export type GhSpawn = (args: readonly string[], env: NodeJS.ProcessEnv) => GhSpawned;

/** How long a child may run and how much it may print before it is stopped. */
export interface SpawnLimits {
  readonly timeoutMs: number;
  readonly maxBuffer: number;
}

/**
 * A gh call's limits. ship's steps hold the host lock, so a gh read that hangs would hold every other step
 * until the step's own cap (T7531: a merge's sweep held it 17 min); none of ship's reads takes near 2 min.
 * The buffer is well past any answer ship reads, so only a runaway one is stopped, never a large real one.
 */
export const GH_LIMITS: SpawnLimits = { timeoutMs: 120_000, maxBuffer: 64 * 1024 * 1024 };

const codeOf = (error: Error): string | null => ('code' in error && typeof error.code === 'string' ? error.code : null);

function stopReason(error: Error, limits: SpawnLimits): string {
  const code = codeOf(error);
  if (code === 'ETIMEDOUT') return `no answer in ${limits.timeoutMs / 1000} s, stopped`;
  if (code === 'ENOBUFS') return `answer over ${limits.maxBuffer} bytes, stopped`;
  return error.message;
}

/** Runs `file` within `limits`: past either, the child is killed and `error` says which limit it passed. */
export function spawnBounded(file: string, args: readonly string[], env: NodeJS.ProcessEnv, limits: SpawnLimits): GhSpawned {
  const result = spawnSync(file, args, { encoding: 'utf8', env, windowsHide: true, timeout: limits.timeoutMs, maxBuffer: limits.maxBuffer, killSignal: 'SIGKILL' });
  const spawned: GhSpawned = { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  if (result.error === undefined) return spawned;
  const error = stopReason(result.error, limits);
  return codeOf(result.error) === 'ETIMEDOUT' ? { ...spawned, error, outOfTime: true } : { ...spawned, error };
}

/** A gh call's limits on this host: a slow one's time scale stretches the time. */
export function ghLimitsOn(env: NodeJS.ProcessEnv): SpawnLimits {
  return { ...GH_LIMITS, timeoutMs: scaledLimitMs(GH_LIMITS.timeoutMs, env) };
}

const spawnGh: GhSpawn = (args, env) => spawnBounded('gh', args, env, ghLimitsOn(env));

/** gh's field flags: each makes `gh api` a POST unless -X says otherwise. */
const FIELD_FLAGS = new Set(['-f', '-F', '--field', '--raw-field', '--input']);

/** Whether a gh call only reads, so running it again changes nothing; a call that is not plainly a read is a write. */
function isRead(args: readonly string[]): boolean {
  if (args[0] !== 'api') return args[0] === 'pr' && (args[1] === 'list' || args[1] === 'view' || args[1] === 'checks');
  if (args[1] === 'graphql') return args.some(arg => /^query=\s*(query\b|\{)/.test(arg));
  const method = args.findIndex(arg => arg === '-X' || arg === '--method');
  return method === -1 ? !args.some(arg => FIELD_FLAGS.has(arg)) : args[method + 1] === 'GET';
}

/** What a stop at the time limit leaves open: a read was tried twice, a write may have reached GitHub. */
const outOfTimeNote = (read: boolean): string => (read ? '; tried twice' : '; whether GitHub did it is unknown: look there before trying again');

export function ghWithToken(token: string, spawn: GhSpawn = spawnGh): Gh {
  return args => {
    const env = { ...process.env, GH_TOKEN: token, GH_PROMPT_DISABLED: '1' };
    const read = isRead(args);
    const first = spawn(args, env);
    // Only a read stopped at its time limit goes again: a write may have reached GitHub, and any other end would repeat.
    const result = read && first.outOfTime === true ? spawn(args, env) : first;
    if (result.error !== undefined) {
      throw new Error(`gh ${args.slice(0, 2).join(' ')}: ${result.error}${result.outOfTime === true ? outOfTimeNote(read) : ''}`);
    }
    if (result.status !== 0) {
      const firstLine = result.stderr.split(/\r?\n/).find(line => line.trim() !== '') ?? `exit ${result.status ?? 'by a signal'}`;
      throw new Error(`gh ${args.slice(0, 2).join(' ')}: ${firstLine}`);
    }
    return result.stdout;
  };
}

export interface Run {
  id: number;
  workflowId: number;
  event: string;
  runNumber: number;
  runAttempt: number;
  /** The branch the run checked: a pull request's head branch, or the pushed branch; null when GitHub names none. */
  branch: string | null;
  /** `queued`, `in_progress`, `completed`, ...; null when GitHub names none. */
  status: string | null;
  /** When GitHub last changed the run (ISO 8601); absent when it gives none. Keys the jobs memo (`JobsMemo`). */
  updatedAt?: string;
}

export interface Job {
  name: string;
  status: string;
  conclusion: string | null;
  /** The run the job belongs to, and which attempt of it the job is. */
  runId: number;
  runAttempt: number;
  /** Whether any step of the job began: a job GitHub cancelled while it waited for a runner has none. */
  started: boolean;
  /** The attempt GitHub names on the job itself; absent when it names none. A re-run's jobs name the new attempt. */
  jobAttempt?: number;
  /** When the job was queued, began and completed, as GitHub gives them (ISO 8601); absent when it gives none. */
  createdAt?: string;
  startedAt?: string;
  completedAt?: string;
  /** Set by `settleJobs` on a job it read as completed though GitHub lists it running: why, for the check's detail. */
  note?: string;
  /** Set by `settleJobs` on a job failed for running past the check time limit: no re-run proves it (#1341). */
  limited?: true;
}

export interface CommitStatus {
  context: string;
  state: string;
}

/**
 * `unstarted`: every run of the check that did not pass is a job GitHub cancelled before any step ran, within the
 * re-run cap (UNSTARTED_LAST_RERUN_ATTEMPT). `flaky`: the same, but among them a check listed as flaky failed in its
 * run's first attempt (T2988).
 */
export type CheckState = 'passed' | 'failed' | 'pending' | 'missing' | 'unstarted' | 'flaky';

export interface CheckOutcome {
  name: string;
  state: CheckState;
  detail: string;
  /** For an `unstarted` or `flaky` check, the run attempts whose jobs a re-run would start again; empty otherwise. */
  reruns: readonly RunAttempt[];
}

function runOf(run: Record<string, unknown>): Run {
  const branch = run['head_branch'];
  const updatedAt = run['updated_at'];
  return {
    id: numberAt(run, 'id', 'run'),
    workflowId: numberAt(run, 'workflow_id', 'run'),
    event: stringAt(run, 'event', 'run'),
    runNumber: numberAt(run, 'run_number', 'run'),
    runAttempt: numberAt(run, 'run_attempt', 'run'),
    branch: typeof branch === 'string' ? branch : null,
    status: typeof run['status'] === 'string' ? run['status'] : null,
    ...(typeof updatedAt === 'string' ? { updatedAt } : {}),
  };
}

export function parseRuns(json: string): Run[] {
  return listAt(json, 'workflow_runs', 'actions runs').map(runOf);
}

/** One run, as `actions/runs/<id>` gives it. */
export function parseRun(json: string): Run {
  return runOf(recordOf(json, 'actions run'));
}

/** The jobs of `run`'s latest attempt (`jobs?filter=latest`). */
export function parseJobs(json: string, run: Pick<Run, 'id' | 'runAttempt'>): Job[] {
  return listAt(json, 'jobs', 'run jobs').map(job => {
    const conclusion = job['conclusion'];
    const steps = job['steps'];
    return {
      name: stringAt(job, 'name', 'job'),
      status: stringAt(job, 'status', 'job'),
      conclusion: typeof conclusion === 'string' ? conclusion : null,
      runId: run.id,
      runAttempt: run.runAttempt,
      started: Array.isArray(steps) && steps.length > 0,
      ...timesOf(job),
    };
  });
}

/** A job's queue, start and completion times, each only when GitHub gives one as text. */
function timesOf(job: Record<string, unknown>): Pick<Job, 'jobAttempt' | 'createdAt' | 'startedAt' | 'completedAt'> {
  const text = (key: string): string | undefined => {
    const value = job[key];
    return typeof value === 'string' ? value : undefined;
  };
  const created = text('created_at');
  const started = text('started_at');
  const completed = text('completed_at');
  const attempt = job['run_attempt'];
  const times: { jobAttempt?: number; createdAt?: string; startedAt?: string; completedAt?: string } = {};
  if (typeof attempt === 'number') times.jobAttempt = attempt;
  if (created !== undefined) times.createdAt = created;
  if (started !== undefined) times.startedAt = started;
  if (completed !== undefined) times.completedAt = completed;
  return times;
}

/** A GitHub time in ms since the epoch; undefined for none or text that is no time. */
function msOf(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * The jobs as the merge reads them, so no check holds the ship slot to the overall deadline (#1341). A job GitHub
 * still lists queued or in progress after its run completed, or with its completion time set, is completed: its
 * conclusion when GitHub gave one, else failed, its detail saying so. A job running (since its start) for
 * `checkMinutes` or more at `now` is failed, naming its minutes and the limit; no re-run proves it. One no runner has
 * taken yet stays as listed however long it waits: that says nothing about the change, and the merge's own timeout
 * bounds it (T8231). With no `now`, or no time to count from, the job stays as listed too.
 */
export function settleJobs(jobs: readonly Job[], runs: readonly Run[], now: number | undefined, checkMinutes: number): Job[] {
  const doneRuns = new Map(runs.filter(run => run.status === 'completed').map(run => [run.id, run.runAttempt]));
  // A run read as completed speaks only for its jobs of that attempt: a re-run's jobs, read after a stale run status,
  // name a newer attempt and still wait.
  const runDone = (job: Job): boolean => doneRuns.has(job.runId) && (job.jobAttempt === undefined || job.jobAttempt === doneRuns.get(job.runId));
  return jobs.map((job): Job => {
    if (job.status === 'completed') return job;
    if (runDone(job) || job.completedAt !== undefined) {
      const why = runDone(job) ? 'its run completed' : 'its completion time was set';
      return { ...job, status: 'completed', conclusion: job.conclusion ?? 'failure', note: `listed ${job.status} after ${why}${job.conclusion === null ? ', with no conclusion' : ''}` };
    }
    if (job.status !== 'in_progress') return job;
    const since = msOf(job.startedAt ?? job.createdAt);
    if (now === undefined || since === undefined || now - since < checkMinutes * 60_000) return job;
    const minutes = Math.floor((now - since) / 60_000);
    return { ...job, status: 'completed', conclusion: 'failure', note: `${job.status} ${minutes} min, past the ${checkMinutes} min limit (checkMinutes)`, limited: true };
  });
}

/**
 * A job GitHub cancelled before any step ran: it waited for a runner that never came (PR 937's macOS job, 15 min,
 * no runner, no steps). Nothing of the change ran, so it says nothing about the change.
 */
export const cancelledUnstarted = (job: Job): boolean => job.status === 'completed' && job.conclusion === 'cancelled' && !job.started;

const UNSTARTED = 'cancelled before any step ran';

export function parseStatuses(json: string): CommitStatus[] {
  return listAt(json, 'statuses', 'combined status').map(status => ({ context: stringAt(status, 'context', 'status'), state: stringAt(status, 'state', 'status') }));
}

/** The newest run of each workflow per event: an older run of the same sha (cancelled, superseded) does not count. */
export function newestRuns(runs: readonly Run[]): Run[] {
  const newest = new Map<string, Run>();
  for (const run of runs) {
    const key = `${run.workflowId}:${run.event}`;
    const kept = newest.get(key);
    if (kept === undefined || run.runNumber > kept.runNumber || (run.runNumber === kept.runNumber && run.runAttempt > kept.runAttempt)) newest.set(key, run);
  }
  return [...newest.values()];
}

/** The checks a merge waits for, as repos.json lists them (repos.ts). */
export interface RequiredChecks {
  readonly names: readonly string[];
  /** The job that fails whenever any other job of its run did not succeed (`every check passed`), or null. */
  readonly summary: string | null;
  /** Checks a failure of which is re-run once before it fails the merge (repos.ts `flaky`). */
  readonly flaky: readonly string[];
  /** The minutes a check may run before it counts failed (repos.ts `checkMinutes`, which fills in the default). */
  readonly checkMinutes: number;
  /** Checks the summary's run makes only for some changes, not waited for once the summary passed without them (repos.ts `conditional`). */
  readonly conditional: readonly string[];
  /** The code scans whose result must pass too, where the scan ran (repos.ts `scans`). */
  readonly scans: readonly Scan[];
}

const PLANNED_OUT = 'not made by its run, whose summary passed: a check this change does not need';

/**
 * A `conditional` check that is missing counts as passed once the summary passed: the run made every job it planned
 * and each succeeded, so a docs-only run's absent windows and macOS legs (T4617) do not hold the merge until its
 * timeout. Before the summary passed, a missing one still waits; one that shows keeps its own verdict.
 */
export function plannedOut(outcomes: readonly CheckOutcome[], summary: string | null, conditional: readonly string[]): CheckOutcome[] {
  const summaryPassed = summary !== null && outcomes.some(outcome => outcome.name === summary && outcome.state === 'passed');
  return outcomes.map((outcome): CheckOutcome =>
    summaryPassed && outcome.state === 'missing' && conditional.includes(outcome.name) ? { ...outcome, state: 'passed', detail: PLANNED_OUT } : outcome,
  );
}

/**
 * The last attempt of a run whose legs cancelled before any step ran are re-run: GitHub's hosted macOS arm64 runners
 * can stay out of capacity past one re-run (T6492), and a re-run from attempt 2 makes attempt 3, the most `teamrig ci
 * rerun` allows (run-state.ts, T5077), so a runner that never comes still ends the wait.
 */
export const UNSTARTED_LAST_RERUN_ATTEMPT = 2;

const rerunnableUnstarted = (job: Job): boolean => cancelledUnstarted(job) && job.runAttempt <= UNSTARTED_LAST_RERUN_ATTEMPT;

/** One attempt of a run, which a re-run moves on to the next: the wait re-runs each attempt at most once. */
export interface RunAttempt {
  runId: number;
  attempt: number;
}

/**
 * A job of a check listed as flaky that failed in its run's first attempt: a test that fails under load and passes
 * alone (T2532) says nothing sure about the change until it fails again on a re-run of the same sha (T2988).
 */
const firstAttemptFlaky = (flaky: readonly string[]) => (job: Job): boolean =>
  flaky.includes(job.name) && job.status === 'completed' && job.conclusion === 'failure' && job.started && job.runAttempt === 1 && job.limited !== true;

/**
 * The runs whose summary job's failure only echoes legs a re-run may still prove: every other job of the run that
 * did not succeed was cancelled before any step ran within the re-run cap, or is a flaky check's failure in the run's
 * first attempt. A re-run starts the summary again with them.
 */
function echoingRuns(jobs: readonly Job[], summary: string | null, rerunnable: (job: Job) => boolean): ReadonlySet<number> {
  if (summary === null) return new Set();
  const short = new Map<number, Job[]>();
  for (const job of jobs) {
    if (job.name === summary || job.conclusion === 'success') continue;
    short.set(job.runId, [...(short.get(job.runId) ?? []), job]);
  }
  return new Set([...short].filter(([, legs]) => legs.every(rerunnable)).map(([runId]) => runId));
}

const ECHO = 'an echo of legs cancelled before any step ran';
const FLAKY_ECHO = "an echo of a flaky leg's failure";

/**
 * Each listed check must show up and every run of it must pass; skipped or neutral is not a pass. A check whose only
 * runs short of a pass are jobs cancelled before any step ran, up to attempt UNSTARTED_LAST_RERUN_ATTEMPT, is
 * `unstarted`: a re-run may still prove it. The same in a later attempt is a fail, so a runner that never comes ends
 * the wait at the re-run cap. A check in `flaky` whose only runs short of a pass failed in a run's first attempt is
 * `flaky`, re-run once only (T2988): a second failure is the change's.
 * The `summary` job's failure counts as such a job when it only echoes them (`echoingRuns`); any other failure fails.
 */
export function evaluate(required: readonly string[], jobs: readonly Job[], statuses: readonly CommitStatus[], summary: string | null = null, flaky: readonly string[] = []): CheckOutcome[] {
  const flakyFailure = firstAttemptFlaky(flaky);
  const echoing = echoingRuns(jobs, summary, (job) => rerunnableUnstarted(job) || flakyFailure(job));
  const flakyRuns = new Set(jobs.filter(flakyFailure).map((job) => job.runId));
  const echoes = (job: Job): boolean => job.name === summary && job.status === 'completed' && job.conclusion === 'failure' && echoing.has(job.runId);
  const awaitsRerun = (job: Job): boolean => rerunnableUnstarted(job) || flakyFailure(job) || echoes(job);
  const isFlaky = (job: Job): boolean => flakyFailure(job) || (echoes(job) && flakyRuns.has(job.runId));
  const jobResult = (job: Job): string => {
    if (job.status !== 'completed') return job.status;
    if (job.note !== undefined) return `${job.conclusion ?? 'none'}, ${job.note}`;
    if (echoes(job)) return `failure, ${flakyRuns.has(job.runId) ? FLAKY_ECHO : ECHO}`;
    if (!cancelledUnstarted(job)) return job.conclusion ?? 'none';
    return job.runAttempt === 1 ? UNSTARTED : `${UNSTARTED}, again on attempt ${job.runAttempt}`;
  };
  return required.map((name): CheckOutcome => {
    const ownJobs = jobs.filter(job => job.name === name);
    const ownStatuses = statuses.filter(status => status.context === name);
    if (ownJobs.length === 0 && ownStatuses.length === 0) return { name, state: 'missing', detail: 'no job or status of that name', reruns: [] };
    const results = [...ownJobs.map(jobResult), ...ownStatuses.map(status => status.state)];
    const detail = results.join(', ');
    const passed = ownJobs.every(job => job.status === 'completed' && job.conclusion === 'success') && ownStatuses.every(status => status.state === 'success');
    if (passed) return { name, state: 'passed', detail, reruns: [] };
    const running = ownJobs.some(job => job.status !== 'completed') || ownStatuses.some(status => status.state === 'pending');
    if (running) return { name, state: 'pending', detail, reruns: [] };
    const short = ownJobs.filter(job => job.conclusion !== 'success');
    if (short.every(awaitsRerun) && ownStatuses.every(status => status.state === 'success')) {
      const attempts = new Map(short.map(job => [job.runId, job.runAttempt]));
      return { name, state: short.some(isFlaky) ? 'flaky' : 'unstarted', detail, reruns: [...attempts].map(([runId, attempt]) => ({ runId, attempt })) };
    }
    return { name, state: 'failed', detail, reruns: [] };
  });
}

/** `rerun`: nothing failed or runs, and some check waits only on a re-run (jobs cancelled before any step ran, a flaky failure). */
export type Verdict = 'passed' | 'failed' | 'waiting' | 'rerun';

export function verdictOf(outcomes: readonly CheckOutcome[]): Verdict {
  if (outcomes.some(outcome => outcome.state === 'failed')) return 'failed';
  if (outcomes.some(outcome => outcome.state === 'pending' || outcome.state === 'missing')) return 'waiting';
  return outcomes.some(outcome => outcome.state === 'unstarted' || outcome.state === 'flaky') ? 'rerun' : 'passed';
}

/** Starts the failed and cancelled jobs of a completed run again, as a new attempt of it (Actions: write). */
export function rerunFailedJobs(gh: Gh, repo: string, runId: number): void {
  gh(['api', `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`, '-X', 'POST']);
}

/**
 * The links of `sha`'s `pull_request` runs GitHub holds for a maintainer's approval (conclusion `action_required`):
 * a push by a workflow's token, as the release tool's, starts runs that wait there, and their checks never report
 * until someone approves them (T5915). Empty when none is held.
 */
export function heldRunsOf(gh: Gh, repo: string, sha: string): readonly string[] {
  const runs = listAt(gh(['api', `repos/${repo}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`]), 'workflow_runs', 'actions runs');
  return runs.filter(run => run['conclusion'] === 'action_required').map(run => `https://github.com/${repo}/actions/runs/${numberAt(run, 'id', 'run')}`);
}

/** A check suite of a commit: the branch it checked (null when GitHub names none). */
export interface CheckSuite {
  id: number;
  branch: string | null;
}

export function parseCheckSuites(json: string): CheckSuite[] {
  return listAt(json, 'check_suites', 'check suites').map(suite => {
    const branch = suite['head_branch'];
    return { id: numberAt(suite, 'id', 'check suite'), branch: typeof branch === 'string' ? branch : null };
  });
}

const ACTIONS_RUN = /\/actions\/runs\/(\d+)\/job\//;

/**
 * The Actions runs the check runs of `suites` belong to, read from each check run's link
 * (`.../actions/runs/<run>/job/<job>`); a check run of another app (CodeQL's own suite) links no run and is left out.
 */
export function runIdsOfCheckRuns(json: string, suites: ReadonlySet<number>): number[] {
  const ids = listAt(json, 'check_runs', 'check runs').flatMap(checkRun => {
    const suite = checkRun['check_suite'];
    const link = checkRun['details_url'];
    if (!isRecord(suite) || typeof suite['id'] !== 'number' || !suites.has(suite['id']) || typeof link !== 'string') return [];
    const id = ACTIONS_RUN.exec(link)?.[1];
    return id === undefined ? [] : [Number(id)];
  });
  return [...new Set(ids)];
}

/** A gh failure carrying GitHub's own refusal (a 4xx), as against one that left GitHub's answer unknown. */
export const GITHUB_REFUSAL = /\bHTTP 4\d\d\b/;

/**
 * The runs of `sha` on `branch` read a second way, for when the Actions run list shows none: the commit's check suites
 * of that branch, the Actions runs their check runs link, each read by its id. In GitHub's 'Webhooks and Actions'
 * incident of 12-02 the run list showed no run for heads whose checks ran and passed (#2967), so the merge waited out
 * its deadline on checks that had passed (T6400). `suites` is how many suites the branch has, which says whether CI
 * started at all; null when GitHub refused the read (a fine-grained token gets no Checks permission on a private
 * repo), so nothing is known.
 */
function runsFromSuites(gh: Gh, repo: string, sha: string, branch: string): { runs: Run[]; suites: number | null } {
  let suites: CheckSuite[];
  try {
    suites = parseCheckSuites(gh(['api', `repos/${repo}/commits/${sha}/check-suites?per_page=100`])).filter(suite => suite.branch === branch);
  } catch (error) {
    if (error instanceof Error && GITHUB_REFUSAL.test(error.message)) return { runs: [], suites: null };
    throw error;
  }
  if (suites.length === 0) return { runs: [], suites: 0 };
  const ids = runIdsOfCheckRuns(gh(['api', `repos/${repo}/commits/${sha}/check-runs?per_page=100`]), new Set(suites.map(suite => suite.id)));
  return { runs: ids.map(id => parseRun(gh(['api', `repos/${repo}/actions/runs/${id}`]))), suites: suites.length };
}

export interface ChecksRead {
  outcomes: CheckOutcome[];
  /**
   * Whether GitHub shows any CI of the branch for the sha: false only when it surely shows none (no run listed, no
   * check suite of the branch, no commit status).
   */
  ciStarted: boolean;
  /** Whether the required checks wait on nothing but a runner: some of their jobs are unfinished, and each of those is queued. */
  awaitsRunner: boolean;
}

/** `ChecksRead.awaitsRunner` of the settled `jobs`; a required status still pending is work under way elsewhere. */
function awaitsRunner(required: readonly string[], jobs: readonly Job[], statuses: readonly CommitStatus[]): boolean {
  const unfinished = jobs.filter(job => required.includes(job.name) && job.status !== 'completed');
  const pending = statuses.some(status => required.includes(status.context) && status.state === 'pending');
  return unfinished.length > 0 && unfinished.every(job => job.status === 'queued') && !pending;
}

/**
 * The jobs last read per run id, with the run's stamp (`stampOf`) and when they were read. One merge's wait keeps one,
 * so a poll of a run GitHub has not changed spends no jobs call: each waiting merge read every run's jobs every poll,
 * and eight merges held by the macOS backlog spent the team key's 5000 calls in an hour (T6376).
 */
export type JobsMemo = Map<number, { stamp: string; readAt: number; jobs: Job[] }>;

/** A run's memoised jobs are read again at least this often, even while its stamp holds still. */
export const JOBS_REREAD_MS = 5 * 60_000;

/** What must stay the same for a run's jobs to be reused; null when GitHub gives no change time, so always read. */
const stampOf = (run: Run): string | null => (run.updatedAt === undefined ? null : `${run.runAttempt}|${run.status ?? ''}|${run.updatedAt}`);

/** `run`'s latest jobs: from `memo` while its stamp holds and they are younger than JOBS_REREAD_MS, else read from GitHub. */
function jobsOf(gh: Gh, repo: string, run: Run, now: number, memo: JobsMemo | undefined): Job[] {
  const stamp = stampOf(run);
  const kept = memo?.get(run.id);
  if (stamp !== null && kept !== undefined && kept.stamp === stamp && now - kept.readAt < JOBS_REREAD_MS) return kept.jobs;
  const jobs = parseJobs(gh(['api', `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`]), run);
  if (memo !== undefined && stamp !== null) memo.set(run.id, { stamp, readAt: now, jobs });
  return jobs;
}

/**
 * What `scan`'s app reports for `sha`: its newest check run of that name, which fails on a new finding while the job
 * that ran the scan passed (T6553). Anything but a success is a fail, `neutral` too: there the app could not compare
 * the scan with main, so it vouches for nothing. None yet is missing, and waits. The result of any branch counts, as
 * GitHub names no branch on a fork's, and each scan of one sha reads the same code. A refused read throws, and so ends
 * the merge: an unread result is no pass.
 */
function scanOutcome(gh: Gh, repo: string, sha: string, { result, app }: Scan): CheckOutcome {
  const checkRuns = listAt(gh(['api', `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(result)}&per_page=100`]), 'check_runs', 'check runs');
  const own = checkRuns.filter(checkRun => isRecord(checkRun['app']) && checkRun['app']['slug'] === app);
  const [newest] = own.sort((a, b) => numberAt(b, 'id', 'check run') - numberAt(a, 'id', 'check run'));
  if (newest === undefined) return { name: result, state: 'missing', detail: `no check run of that name by ${app}`, reruns: [] };
  const status = stringAt(newest, 'status', 'check run');
  if (status !== 'completed') return { name: result, state: 'pending', detail: status, reruns: [] };
  const conclusion = newest['conclusion'];
  if (conclusion === 'success') return { name: result, state: 'passed', detail: 'success', reruns: [] };
  const output = newest['output'];
  const why = [conclusion, isRecord(output) ? output['title'] : null, newest['html_url']].filter(part => typeof part === 'string');
  return { name: result, state: 'failed', detail: why.join(', '), reruns: [] };
}

/**
 * `outcomes` with those of the scans that ran: each scan's job, then, once every check and scan job passed, its result
 * (`scanOutcome`), so a poll that waits anyway spends no extra call (T6376). A scan with no job among `jobs` was not
 * made for this change (a docs-only one), so nothing of it is waited for. A job merely not listed yet looks the same,
 * but its workflow starts on the same push as the checks, which run for minutes more, so it shows before they pass.
 */
function withScans(gh: Gh, repo: string, sha: string, outcomes: readonly CheckOutcome[], jobs: readonly Job[], scans: readonly Scan[]): CheckOutcome[] {
  const ran = scans.filter(scan => jobs.some(job => job.name === scan.job));
  const read = [...outcomes, ...evaluate(ran.map(scan => scan.job), jobs, [])];
  return verdictOf(read) === 'passed' ? [...read, ...ran.map(scan => scanOutcome(gh, repo, sha, scan))] : read;
}

/**
 * Every listed check of a commit on `branch`, read from the Actions jobs and the commit statuses, and the result of
 * each code scan that ran (`withScans`). Only the runs of
 * that branch count: the same sha re-shipped under a new branch name (the route after a cancelled job) still carries
 * the old branch's runs, and before the new branch's run exists those were all there was, so its cancel failed the
 * merge (T2749). The new branch's checks are missing until its run starts, and missing waits. When the run list shows
 * no run of the branch, the runs are read from the check suites (`runsFromSuites`, T6400). The jobs are settled at
 * `now` first (`settleJobs`): one listed running after its run completed, or past the time limit, is read as done.
 * With a `memo`, a run unchanged since its jobs were last read reuses them (`JobsMemo`).
 */
export function readChecks(gh: Gh, repo: string, sha: string, branch: string, required: RequiredChecks, now: number, memo?: JobsMemo): ChecksRead {
  const listedRuns = parseRuns(gh(['api', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`])).filter(run => run.branch === branch);
  const fromSuites = listedRuns.length > 0 ? null : runsFromSuites(gh, repo, sha, branch);
  const runs = newestRuns(fromSuites === null ? listedRuns : fromSuites.runs);
  const listed = runs.flatMap(run => jobsOf(gh, repo, run, now, memo));
  const jobs = settleJobs(listed, runs, now, required.checkMinutes);
  const statuses = parseStatuses(gh(['api', `repos/${repo}/commits/${sha}/status`]));
  const checks = plannedOut(evaluate(required.names, jobs, statuses, required.summary, required.flaky), required.summary, required.conditional);
  const awaited = [...required.names, ...required.scans.map(scan => scan.job)];
  return { outcomes: withScans(gh, repo, sha, checks, jobs, required.scans), ciStarted: fromSuites?.suites !== 0 || statuses.length > 0, awaitsRunner: awaitsRunner(awaited, jobs, statuses) };
}
