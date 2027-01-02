import { type HostWorkflowRun, isRecord, stringField } from '../../../plugin-api/index.ts';

/** A branch name as GitHub prints `default_branch`: path characters only, never a control or a space. */
const BRANCH = /^[A-Za-z0-9._/-]{1,255}$/u;

/** A conclusion as GitHub words it (`success`, `timed_out`): lower-case words, never free text. */
const CONCLUSION = /^[a-z_]{1,40}$/u;

/** A commit's full sha. */
const SHA = /^[0-9a-f]{40}$/u;

/** A time as GitHub prints `updated_at`: ISO, whole seconds, UTC. */
const ENDED_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u;

/** A run's page on GitHub, one plain line of path characters. */
const RUN_PAGE = /^https:\/\/github\.com\/[\w./-]{1,300}$/u;

function parsedRecord(stdout: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

/** The `default_branch` of a repository as `gh api repos/<owner>/<name>` prints it, else undefined. */
export function defaultBranchIn(stdout: string): string | undefined {
  const record = parsedRecord(stdout);
  const branch = record === undefined ? undefined : stringField(record, 'default_branch');
  return branch !== undefined && BRANCH.test(branch) ? branch : undefined;
}

/**
 * The newest run of a page of a workflow's runs (gh.ts workflowRunsArgs): the run when it reads as one ended run, none
 * for an empty page, undefined for anything else, so a changed shape fails the read rather than reads as passed.
 */
export function latestRunIn(stdout: string): HostWorkflowRun | undefined {
  const runs = parsedRecord(stdout)?.['workflow_runs'];
  if (!Array.isArray(runs)) {
    return undefined;
  }
  const run: unknown = runs[0];
  if (run === undefined) {
    return { kind: 'none' };
  }
  if (!isRecord(run)) {
    return undefined;
  }
  const id = run['id'];
  const conclusion = stringField(run, 'conclusion');
  const url = stringField(run, 'html_url');
  const sha = stringField(run, 'head_sha');
  // A finished run is last updated when it ends; GitHub always prints it, so one without it is another shape.
  const endedAt = stringField(run, 'updated_at');
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    return undefined;
  }
  if (conclusion === undefined || !CONCLUSION.test(conclusion) || url === undefined || !RUN_PAGE.test(url) || sha === undefined || !SHA.test(sha)) {
    return undefined;
  }
  if (endedAt === undefined || !ENDED_AT.test(endedAt) || Number.isNaN(Date.parse(endedAt))) {
    return undefined;
  }
  return { kind: 'run', id, conclusion, url, sha, endedAt };
}
