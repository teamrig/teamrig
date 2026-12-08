/**
 * A workflow `github.failedRuns` watches (T6803): `owner/name/file.yml`, the repository it runs in and its file under
 * `.github/workflows`. The file is one path segment, so it cannot reach another API path when the read names it.
 */
export interface WorkflowRef {
  /** The repository, `owner/name` in lowercase, as `github.repos` keeps it. */
  readonly repo: string;
  /** The workflow file name, as written: GitHub matches it with case. */
  readonly file: string;
}

/** The longest ref: a repository of `github.repos` (140), a slash and a file name of at most 100 characters. */
export const WORKFLOW_REF_MAX_LENGTH = 241;

const WORKFLOW_REF = /^([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100})\/([a-z0-9._-]{1,95}\.ya?ml)$/i;

/** The repository and file of a ref, the repository in lowercase; undefined for anything else. */
export function parseWorkflowRef(ref: string): WorkflowRef | undefined {
  const match = WORKFLOW_REF.exec(ref);
  const repo = match?.[1];
  const file = match?.[2];
  return repo === undefined || file === undefined ? undefined : { repo: repo.toLowerCase(), file };
}

/** The ref as the config keeps it: the repository in lowercase, the file as written. */
export function workflowRefText(ref: WorkflowRef): string {
  return `${ref.repo}/${ref.file}`;
}
