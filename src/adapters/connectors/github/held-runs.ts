import { isRecord, type HeldRun, type HeldRunPull } from '../../../plugin-api/index.ts';
import { FILES_PAGES_MAX, isFullSha, PULL_FILES_PAGE } from './gh.ts';

/**
 * The files whose change sets what a GitHub Actions run does: a `pull_request` run takes its workflow files from the
 * pull request's own head, so one that changes them writes the run it asks to be approved.
 */
export const GITHUB_CI_PATHS: readonly string[] = ['.github/**'];

/** The most files GitHub lists of one pull request: FILES_PAGES_MAX pages of PULL_FILES_PAGE. */
export const GITHUB_FILES_MAX = PULL_FILES_PAGE * FILES_PAGES_MAX;

/**
 * The events whose held run would not be a plain `pull_request` run: `pull_request_target` and `workflow_run` run with
 * the repository's secrets and write token, so an approval here never starts one. Any event but `pull_request` reads
 * as privileged, so an event GitHub adds later is never approved by default.
 */
function isPrivileged(event: string): boolean {
  return event !== 'pull_request';
}

/** The JSON `text` holds, or undefined when it holds none. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A count GitHub prints: a whole number, zero or more. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** `full_name` of a repository record, in lowercase; undefined for none (a fork deleted since). */
function repoNameOf(repo: unknown): string | undefined {
  const name = isRecord(repo) ? repo['full_name'] : undefined;
  return typeof name === 'string' ? name.toLowerCase() : undefined;
}

/**
 * A pull request as `gh api repos/<o>/<n>/pulls/<n>` prints it, for a held run's approval: undefined when its state,
 * head sha or file count is missing or of another shape. A head repository GitHub prints as null (a deleted fork)
 * reads as undefined.
 */
export function heldRunPullIn(stdout: string): HeldRunPull | undefined {
  const pull = parsed(stdout);
  if (!isRecord(pull)) {
    return undefined;
  }
  const { state, head } = pull;
  const changedFiles = pull['changed_files'];
  const sha = isRecord(head) ? head['sha'] : undefined;
  if ((state !== 'open' && state !== 'closed') || typeof sha !== 'string' || !isFullSha(sha) || !isCount(changedFiles)) {
    return undefined;
  }
  return { open: state === 'open', head: sha, headRepo: isRecord(head) ? repoNameOf(head['repo']) : undefined, changedFiles };
}

/**
 * The held runs of a runs read as gh prints it (`workflow_runs`), those whose status is `action_required`;
 * undefined when the page holds no run list or an item is not a run's shape.
 */
export function heldRunsIn(stdout: string): HeldRun[] | undefined {
  const page = parsed(stdout);
  const list = isRecord(page) ? page['workflow_runs'] : undefined;
  if (!Array.isArray(list)) {
    return undefined;
  }
  const items: readonly unknown[] = list;
  const runs: HeldRun[] = [];
  for (const item of items) {
    if (!isRecord(item)) {
      return undefined;
    }
    const { id, name, event, status } = item;
    const head = item['head_sha'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof name !== 'string' || typeof event !== 'string' || typeof head !== 'string') {
      return undefined;
    }
    if (status === 'action_required') {
      runs.push({ id, name, head, headRepo: repoNameOf(item['head_repository']), privileged: isPrivileged(event) });
    }
  }
  return runs;
}
