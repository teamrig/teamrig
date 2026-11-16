import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ENV } from '../../src/core/home.ts';
import type { CheckOutcome, CheckState, Verdict } from './github.ts';
import type { PullRequest } from './pulls.ts';

/**
 * What a merge tells the queue about itself while it runs: the file `$TEAMRIG_STEP_STATUS` names, which `teamrig queue
 * --json` prints as the step's `merge` block (docs/queue-json.md). Written whole at each step, so a reader never sees
 * half of it. Outside a queued step (no `$TEAMRIG_STEP_STATUS`) nothing is written.
 */

/** One check as the status file holds it: GitHub's own words for a job's status and conclusion. */
export interface CheckStatus {
  readonly name: string;
  readonly status: 'queued' | 'in_progress' | 'completed';
  readonly conclusion: 'success' | 'failure' | 'cancelled' | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly url: string | null;
}

/** The status file's `merge` block. */
export interface MergeStatus {
  readonly pr: number | null;
  readonly url: string | null;
  readonly repo: string;
  readonly head: string;
  readonly checkedAt: string | null;
  readonly checks: readonly CheckStatus[];
  readonly verdict: Verdict | null;
}

export interface StepStatus {
  /** The pull request the merge found or opened. */
  pull(pull: Pick<PullRequest, 'number' | 'url'>): void;
  /** One read of the pull request's checks, with the merge's reading of them. */
  checks(outcomes: readonly CheckOutcome[], verdict: Verdict): void;
}

const GITHUB_WORDS: Readonly<Record<CheckState, Pick<CheckStatus, 'status' | 'conclusion'>>> = {
  passed: { status: 'completed', conclusion: 'success' },
  failed: { status: 'completed', conclusion: 'failure' },
  flaky: { status: 'completed', conclusion: 'failure' },
  unstarted: { status: 'completed', conclusion: 'cancelled' },
  pending: { status: 'in_progress', conclusion: null },
  missing: { status: 'queued', conclusion: null },
};

/** A check outcome in GitHub's words. Its job times and page are not read yet, so they are null. */
export function checkStatusOf(outcome: CheckOutcome): CheckStatus {
  return { name: outcome.name, ...GITHUB_WORDS[outcome.state], startedAt: null, completedAt: null, url: null };
}

/** The status of the merge of `head` in `repo`, each change written through `write` as the file's whole text. */
export function stepStatus(repo: string, head: string, now: () => number, write: (text: string) => void): StepStatus {
  let merge: MergeStatus = { pr: null, url: null, repo, head, checkedAt: null, checks: [], verdict: null };
  const save = (next: MergeStatus): void => {
    merge = next;
    write(`${JSON.stringify({ merge })}\n`);
  };
  return {
    pull: (pull) => save({ ...merge, pr: pull.number, url: pull.url }),
    checks: (outcomes, verdict) => save({ ...merge, checkedAt: new Date(now()).toISOString(), checks: outcomes.map(checkStatusOf), verdict }),
  };
}

export const NO_STEP_STATUS: StepStatus = { pull: () => {}, checks: () => {} };

/**
 * The status file of the queued step this merge runs in, or nothing outside one. A write that fails is dropped: the
 * file only shows the merge to a reader, so a full disk or a locked file must never stop the merge itself.
 */
export function stepStatusOf(env: Readonly<Record<string, string | undefined>>, write: (path: string, text: string) => void): (repo: string, head: string) => StepStatus {
  const path = (env[ENV.stepStatus] ?? '').trim();
  if (path === '') return () => NO_STEP_STATUS;
  return (repo, head) =>
    stepStatus(repo, head, Date.now, (text) => {
      try {
        write(path, text);
      } catch {
        // Dropped on purpose; see above.
      }
    });
}

/** Writes `text` as the file at `path`, making its folder first: a whole new file renamed over the old one. */
export function writeStatusFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const next = `${path}.next`;
  writeFileSync(next, text);
  renameSync(next, path);
}
