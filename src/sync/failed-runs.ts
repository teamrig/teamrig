import { isRecord } from '../core/guards.ts';
import type { HostWorkflowRun, WorkflowRunRead } from '../issues/host.ts';
import { parseWorkflowRef } from './scope.ts';

/**
 * The failed-run part of the issue sync (T6803): each run reads the latest finished run of each
 * watched workflow on its repository's default branch, and tells only a change. A run that ends failed after a passing
 * one (or as the first one read) wakes the sessions told and pages the owner; one that passes after a failed one is a
 * quiet line; a workflow that keeps failing, or keeps passing, says nothing. A cancelled run counts as failed, since a
 * watch cancelled by hand or by a newer run that never ends did not do its job. A conclusion that is neither
 * (action_required, one the code host adds later) and a read that fails leave what was known as it was.
 *
 * A workflow named in staleHours is also a dead-man's switch (D3): when its newest finished run, not failed, ended
 * longer ago than its hours, it is told as stale as urgently as a failure, since a scheduled run that stopped or a
 * disabled workflow otherwise reads as one that keeps passing; a run within the hours again is a quiet line.
 */

/** What a run's conclusion says of the workflow: failed, passed, or nothing either way. */
export type RunVerdict = 'failed' | 'passed' | 'unknown';

/** Conclusions of a run that did not do its job: its steps failed, ran out of time, never started or were cancelled. */
const FAILED: ReadonlySet<string> = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled']);

/** Conclusions of a run that did its job, or had nothing to do. */
const PASSED: ReadonlySet<string> = new Set(['success', 'neutral', 'skipped']);

/** The verdict of a conclusion as the code host words it. */
export function runVerdict(conclusion: string): RunVerdict {
  return FAILED.has(conclusion) ? 'failed' : PASSED.has(conclusion) ? 'passed' : 'unknown';
}

/**
 * What the sync state keeps of a watched workflow: its latest run read with a verdict, whether that one failed, and
 * whether the workflow was last told as stale.
 */
export interface WorkflowWatch {
  readonly id: number;
  readonly failed: boolean;
  readonly stale: boolean;
}

/** The run a change is told with: the workflow (`owner/name/file.yml`) and the run that shows it. */
interface RunShown {
  readonly workflow: string;
  readonly id: number;
  readonly conclusion: string;
  readonly url: string;
  readonly sha: string;
}

/** A turn of the verdict: the workflow now fails, or passes again. */
export interface VerdictNews extends RunShown {
  readonly kind: 'failed' | 'passed';
}

/** A turn of the age: the newest run ended more than `hours` ago (stale), or a newer one ran within them (fresh). */
export interface AgeNews extends RunShown {
  readonly kind: 'stale' | 'fresh';
  readonly endedAt: string;
  readonly hours: number;
}

/** A change a run brought. */
export type RunNews = VerdictNews | AgeNews;

/** A change that wakes the sessions told and pages the owner: a failure, or a workflow gone stale. */
export type UrgentRunNews = (VerdictNews & { readonly kind: 'failed' }) | (AgeNews & { readonly kind: 'stale' });

/** True for news the owner is paged for. */
export function isUrgent(news: RunNews): news is UrgentRunNews {
  return news.kind === 'failed' || news.kind === 'stale';
}

/** What one read leaves: the watch to keep (undefined: none known yet), and the news it brought, in order. */
export interface WatchStep {
  readonly watch: WorkflowWatch | undefined;
  readonly news: readonly RunNews[];
}

/** How old a run may get: the workflow's stale hours (undefined: it never goes stale), and the time now in ms. */
export interface StaleCheck {
  readonly hours: number | undefined;
  readonly now: number;
}

const HOUR_MS = 3_600_000;

/** True when the run ended longer ago than `check.hours`; never for a workflow without hours or a run without an end. */
function aged(read: { readonly endedAt?: string }, check: StaleCheck): boolean {
  if (check.hours === undefined || read.endedAt === undefined) {
    return false;
  }
  const ended = Date.parse(read.endedAt);
  return !Number.isNaN(ended) && check.now - ended > check.hours * HOUR_MS;
}

/**
 * The watch and news after reading `workflow`'s latest run, given the watch `before` it: verdict news only when the
 * verdict turns, a failure with nothing known before included; age news only when staleness turns. A failed workflow is
 * never stale, as its failure was told louder. None, a missing workflow and a failed read keep `before`; an unknown
 * conclusion keeps the verdict known (none known: passing) but is still judged for age.
 */
export function watchStep(workflow: string, before: WorkflowWatch | undefined, read: HostWorkflowRun, check: StaleCheck): WatchStep {
  if (read.kind !== 'run') {
    return { watch: before, news: [] };
  }
  const shown: RunShown = { workflow, id: read.id, conclusion: read.conclusion, url: read.url, sha: read.sha };
  const verdict = runVerdict(read.conclusion);
  const news: RunNews[] = [];
  // A first read of an unknown verdict starts a passing watch, so its staleness is kept and told once.
  let id = before?.id ?? read.id;
  let failed = before?.failed ?? false;
  if (verdict !== 'unknown') {
    const nowFailed = verdict === 'failed';
    if (nowFailed ? before?.failed !== true : before?.failed === true) {
      news.push({ ...shown, kind: nowFailed ? 'failed' : 'passed' });
    }
    id = read.id;
    failed = nowFailed;
  }
  const wasStale = before?.stale === true;
  const stale = !failed && aged(read, check);
  if (stale !== wasStale && check.hours !== undefined && read.endedAt !== undefined && !failed) {
    news.push({ ...shown, kind: stale ? 'stale' : 'fresh', endedAt: read.endedAt, hours: check.hours });
  }
  return { watch: { id, failed, stale }, news };
}

/**
 * `news` without the turns another sync told since this one read the state it compared with: `told` holds each watch
 * as the state keeps it now, under the lock. A watch and a sync by hand can read side by side, and the owner is paged
 * once for one turn. A turn stays while its workflow's watch does not show it, so an unchanged state drops nothing.
 */
export function untoldRuns(news: readonly RunNews[], told: ReadonlyMap<string, WorkflowWatch>): readonly RunNews[] {
  return news.filter((turn) => {
    const watch = told.get(turn.workflow);
    return watch === undefined || !showsTurn(watch, turn.kind);
  });
}

/** True when `watch` already holds the turn `kind`. */
function showsTurn(watch: WorkflowWatch, kind: RunNews['kind']): boolean {
  switch (kind) {
    case 'failed':
      return watch.failed;
    case 'passed':
      return !watch.failed;
    case 'stale':
      return watch.stale;
    case 'fresh':
      return !watch.stale;
  }
}

/** The first characters of a commit, as a line shows it. */
const SHORT_SHA = 10;

/** The line told to each session for a change: a failure or a stale workflow asks to be read and fixed or handed on. */
export function runNewsLine(news: RunNews): string {
  const commit = news.sha.slice(0, SHORT_SHA);
  switch (news.kind) {
    case 'failed':
      return `Workflow ${news.workflow} failed on its default branch (${news.conclusion}, commit ${commit}): read the run, then fix it or hand it on: ${news.url}`;
    case 'passed':
      return `Workflow ${news.workflow} passes again on its default branch (commit ${commit}): ${news.url}`;
    case 'stale':
      return `Workflow ${news.workflow} has had no finished run on its default branch for over ${news.hours} h (the newest ended ${news.endedAt}): its schedule may have stopped or the workflow been disabled; read it, then fix it or hand it on: ${news.url}`;
    case 'fresh':
      return `Workflow ${news.workflow} ran again on its default branch within ${news.hours} h (commit ${commit}): ${news.url}`;
  }
}

/** The owner's page for urgent news: which workflow, what went wrong and where to read it. */
export function failedRunPage(news: UrgentRunNews): string {
  return news.kind === 'failed'
    ? `teamrig: workflow ${news.workflow} failed on its default branch (${news.conclusion}): ${news.url}`
    : `teamrig: workflow ${news.workflow} has had no finished run on its default branch for over ${news.hours} h: ${news.url}`;
}

/** The watches kept for the next run: those of the workflows still watched, so one taken off the config is forgotten. */
export function keptWatches(watches: ReadonlyMap<string, WorkflowWatch>, workflows: readonly string[]): Map<string, WorkflowWatch> {
  return new Map([...watches].filter(([workflow]) => workflows.includes(workflow)));
}

/** The stored `runs` object: each watched workflow to `{ id, failed, stale }`. */
export function watchesRecord(watches: ReadonlyMap<string, WorkflowWatch>): Record<string, { readonly id: number; readonly failed: boolean; readonly stale: boolean }> {
  return Object.fromEntries([...watches].map(([workflow, watch]) => [workflow, { id: watch.id, failed: watch.failed, stale: watch.stale }]));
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
    const stale = entry['stale'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof failed !== 'boolean' || typeof stale !== 'boolean') {
      return undefined;
    }
    watches.set(workflow, { id, failed, stale });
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

/** The watch a sync reads: the workflows (`owner/name/file.yml`, the config's refs) and each one's stale hours. */
export interface RunWatchConfig {
  readonly workflows: readonly string[];
  readonly staleHours: Readonly<Record<string, number>>;
}

/** Why a watched workflow could not be judged, for the lead's failing line; undefined for a read that judges it. */
function readProblem(read: HostWorkflowRun): string | undefined {
  switch (read.kind) {
    case 'failed':
      return `workflow runs: ${read.reason}`;
    case 'missing':
      // A code host may show a workflow its token cannot read the runs of as one that is not there.
      return 'workflow runs: the code host shows no such workflow (renamed, removed, or the token cannot read its runs)';
    default:
      return undefined;
  }
}

/**
 * Reads the latest finished run of each workflow of `watch` through `reader`, one at a time, and steps each watch from
 * `before` at `now` (ms): a workflow taken off the list is forgotten, one whose read failed or that the code host does
 * not show keeps its watch and is a failure.
 */
export async function readWatchedRuns(reader: WorkflowRunRead, watch: RunWatchConfig, before: ReadonlyMap<string, WorkflowWatch>, now: number): Promise<WatchedRuns> {
  const runs = keptWatches(before, watch.workflows);
  const news: RunNews[] = [];
  const failures: RunReadFailure[] = [];
  for (const workflow of watch.workflows) {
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
    const step = watchStep(workflow, runs.get(workflow), read, { hours: watch.staleHours[workflow], now });
    if (step.watch !== undefined) {
      runs.set(workflow, step.watch);
    }
    news.push(...step.news);
  }
  return { runs, news, failures };
}

/** The lead's line when the owner was not paged for urgent news: which workflow, what went wrong, and why no page went. */
export function unpagedRunLine(news: UrgentRunNews, why: string): string {
  const what = news.kind === 'failed' ? 'failed on its default branch' : `has had no finished run on its default branch for over ${news.hours} h`;
  return `Workflow ${news.workflow} ${what}, but the owner was not paged: ${why}`;
}

/**
 * The watched workflows' runs for one automatic sync: read through the code host's `reader`, or, for a host without
 * one (no codehost.failed-runs), every watch kept and each workflow a failure, so the lead hears the config names
 * workflows nothing reads.
 */
export async function syncWatchedRuns(reader: WorkflowRunRead | undefined, watch: RunWatchConfig, before: ReadonlyMap<string, WorkflowWatch>, now: number): Promise<WatchedRuns> {
  if (reader !== undefined) {
    return readWatchedRuns(reader, watch, before, now);
  }
  const failures = watch.workflows.map((workflow) => ({ repo: workflow, reason: 'workflow runs: the code host reads no workflow runs' }));
  return { runs: keptWatches(before, watch.workflows), news: [], failures };
}
