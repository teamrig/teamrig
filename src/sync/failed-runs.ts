import { isRecord } from '../core/guards.ts';
import type { HostWorkflowRun, WorkflowRunRead } from '../issues/host.ts';
import { parseWorkflowRef } from './workflow-ref.ts';

/**
 * The failed-run part of the GitHub sync (T6803, `github.failedRuns`): each run reads the latest finished run of each
 * watched workflow on its repository's default branch, and tells only a change. A run that ends failed after a passing
 * one (or as the first one read) wakes the sessions told and pages the owner; one that passes after a failed one is a
 * quiet line; a workflow that keeps failing, or keeps passing, says nothing. A conclusion that is neither (cancelled,
 * action_required, one GitHub adds later) and a read that fails leave what was known as it was, so a cancelled re-run
 * neither clears a failure nor raises a new one.
 */

/** What a run's conclusion says of the workflow: failed, passed, or nothing either way. */
export type RunVerdict = 'failed' | 'passed' | 'unknown';

/** Conclusions of a run that did not do its job: its steps failed, ran out of time or never started. */
const FAILED: ReadonlySet<string> = new Set(['failure', 'timed_out', 'startup_failure']);

/** Conclusions of a run that did its job, or had nothing to do. */
const PASSED: ReadonlySet<string> = new Set(['success', 'neutral', 'skipped']);

/** The verdict of a conclusion as GitHub words it. */
export function runVerdict(conclusion: string): RunVerdict {
  return FAILED.has(conclusion) ? 'failed' : PASSED.has(conclusion) ? 'passed' : 'unknown';
}

/** What the sync state keeps of a watched workflow: its latest run read with a verdict, and whether that one failed. */
export interface WorkflowWatch {
  readonly id: number;
  readonly failed: boolean;
}

/** A change a run brought: the workflow (`owner/name/file.yml`) now fails, or passes again, with the run that shows it. */
export interface RunNews {
  readonly kind: 'failed' | 'passed';
  readonly workflow: string;
  readonly id: number;
  readonly conclusion: string;
  readonly url: string;
  readonly sha: string;
}

/** What one read leaves: the watch to keep (undefined: none known yet), and the news it brought, if any. */
export interface WatchStep {
  readonly watch: WorkflowWatch | undefined;
  readonly news: RunNews | undefined;
}

/**
 * The watch and news after reading `workflow`'s latest run, given the watch `before` it: news only when the verdict
 * turns, a failure with nothing known before included; none, a missing workflow, a failed read and an unknown
 * conclusion keep `before`.
 */
export function watchStep(workflow: string, before: WorkflowWatch | undefined, read: HostWorkflowRun): WatchStep {
  if (read.kind !== 'run') {
    return { watch: before, news: undefined };
  }
  const verdict = runVerdict(read.conclusion);
  if (verdict === 'unknown') {
    return { watch: before, news: undefined };
  }
  const failed = verdict === 'failed';
  const turned = failed ? before?.failed !== true : before?.failed === true;
  const news: RunNews | undefined = turned ? { kind: failed ? 'failed' : 'passed', workflow, id: read.id, conclusion: read.conclusion, url: read.url, sha: read.sha } : undefined;
  return { watch: { id: read.id, failed }, news };
}

/** The first characters of a commit, as a line shows it. */
const SHORT_SHA = 10;

/** The line told to each session for a change: a failure asks to be read and fixed or handed on. */
export function runNewsLine(news: RunNews): string {
  const commit = news.sha.slice(0, SHORT_SHA);
  return news.kind === 'failed'
    ? `GitHub workflow ${news.workflow} failed on its default branch (${news.conclusion}, commit ${commit}): read the run, then fix it or hand it on: ${news.url}`
    : `GitHub workflow ${news.workflow} passes again on its default branch (commit ${commit}): ${news.url}`;
}

/** The owner's page for a failure: which workflow, how it ended and where to read it. */
export function failedRunPage(news: RunNews): string {
  return `teamrig: GitHub workflow ${news.workflow} failed on its default branch (${news.conclusion}): ${news.url}`;
}

/** The watches kept for the next run: those of the workflows still watched, so one taken off the config is forgotten. */
export function keptWatches(watches: ReadonlyMap<string, WorkflowWatch>, workflows: readonly string[]): Map<string, WorkflowWatch> {
  return new Map([...watches].filter(([workflow]) => workflows.includes(workflow)));
}

/** The stored `runs` object: each watched workflow to `{ id, failed }`. */
export function watchesRecord(watches: ReadonlyMap<string, WorkflowWatch>): Record<string, { readonly id: number; readonly failed: boolean }> {
  return Object.fromEntries([...watches].map(([workflow, watch]) => [workflow, { id: watch.id, failed: watch.failed }]));
}

/** The stored `runs` object read back; none when the file holds none, undefined when it is damaged. */
export function parseWatches(value: unknown): Map<string, WorkflowWatch> | undefined {
  if (value === undefined) {
    return new Map();
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const watches = new Map<string, WorkflowWatch>();
  for (const [workflow, entry] of Object.entries(value)) {
    if (!isRecord(entry)) {
      return undefined;
    }
    const id = entry['id'];
    const failed = entry['failed'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof failed !== 'boolean') {
      return undefined;
    }
    watches.set(workflow, { id, failed });
  }
  return watches;
}

/** A watched workflow whose read failed, keyed by its ref, as the sync's failing list keeps it beside the repositories. */
export interface RunReadFailure {
  readonly repo: string;
  readonly reason: string;
}

/** What reading every watched workflow leaves: the watches to keep, the turns to tell, and the reads that failed. */
export interface WatchedRuns {
  readonly runs: ReadonlyMap<string, WorkflowWatch>;
  readonly news: readonly RunNews[];
  readonly failures: readonly RunReadFailure[];
}

/** Why a watched workflow could not be judged, for the lead's failing line; undefined for a read that judges it. */
function readProblem(read: HostWorkflowRun): string | undefined {
  switch (read.kind) {
    case 'failed':
      return `workflow runs: ${read.reason}`;
    case 'missing':
      // GitHub answers 404 both for a workflow that is not there and for a token without Actions: Read.
      return 'workflow runs: GitHub shows no such workflow (renamed, removed, or the token cannot read Actions)';
    default:
      return undefined;
  }
}

/**
 * Reads the latest finished run of each workflow in `workflows` (`owner/name/file.yml`, the config's refs) through
 * `reader`, one at a time, and steps each watch from `before`: a workflow taken off the list is forgotten, one whose
 * read failed or that GitHub does not show keeps its watch and is a failure.
 */
export async function readWatchedRuns(reader: WorkflowRunRead, workflows: readonly string[], before: ReadonlyMap<string, WorkflowWatch>): Promise<WatchedRuns> {
  const runs = keptWatches(before, workflows);
  const news: RunNews[] = [];
  const failures: RunReadFailure[] = [];
  for (const workflow of workflows) {
    const ref = parseWorkflowRef(workflow);
    if (ref === undefined) {
      // The config read refuses such a ref, so only a hand-built config reaches here.
      failures.push({ repo: workflow, reason: 'workflow runs: not an owner/name/file.yml ref' });
      continue;
    }
    const read = await reader.latestRun(ref.repo, ref.file);
    const problem = readProblem(read);
    if (problem !== undefined) {
      failures.push({ repo: workflow, reason: problem });
    }
    const step = watchStep(workflow, runs.get(workflow), read);
    if (step.watch !== undefined) {
      runs.set(workflow, step.watch);
    }
    if (step.news !== undefined) {
      news.push(step.news);
    }
  }
  return { runs, news, failures };
}

/** The lead's line when the owner was not paged for a failure: which workflow, and why no page went. */
export function unpagedRunLine(news: RunNews, why: string): string {
  return `GitHub workflow ${news.workflow} failed on its default branch, but the owner was not paged: ${why}`;
}

/**
 * The watched workflows' runs for one automatic sync: read through the code host's `reader`, or, for a host without
 * one (no codehost.failed-runs), every watch kept and each workflow a failure, so the lead hears the config names
 * workflows nothing reads.
 */
export async function syncWatchedRuns(reader: WorkflowRunRead | undefined, workflows: readonly string[], before: ReadonlyMap<string, WorkflowWatch>): Promise<WatchedRuns> {
  if (reader !== undefined) {
    return readWatchedRuns(reader, workflows, before);
  }
  const failures = workflows.map((workflow) => ({ repo: workflow, reason: 'workflow runs: the code host reads no workflow runs' }));
  return { runs: keptWatches(before, workflows), news: [], failures };
}
