import { outsideText, type PullMergeable, type PullReview, type PullState } from '../plugin-api/index.ts';
import type { FailedCheck, FiledPull, PullFiling } from '../conformance/index.ts';
import { jobLogArgs, pullFilesArgs, type GhResult } from '../adapters/connectors/github/gh.ts';
import { BRANCH_PULLS_QUERY, HEAD_VARIABLES, OPEN_PULLS_QUERY, PULL_PAGE_SIZE, PULL_REQUESTS_QUERY, PULLS_PER_HEAD } from '../adapters/connectors/github/queries.ts';
import { fieldsOf, NOT_FOUND, ok, valuesOf } from './gh-lines.ts';

/** One pull request as GitHub holds it: as it was opened, with its number and the id of its failed job. */
interface GitHubPull {
  readonly number: number;
  readonly filing: PullFiling;
  readonly jobId: number | undefined;
}

/** GitHub's own words, as its GraphQL API sends them, for the port's. */
const STATE: Readonly<Record<PullState, string>> = { open: 'OPEN', merged: 'MERGED', closed: 'CLOSED' };
const MERGEABLE: Readonly<Record<PullMergeable, string>> = { mergeable: 'MERGEABLE', conflicting: 'CONFLICTING', unknown: 'UNKNOWN' };
const REVIEW: Readonly<Record<PullReview, string | null>> = { approved: 'APPROVED', 'changes-requested': 'CHANGES_REQUESTED', 'review-required': 'REVIEW_REQUIRED', none: null };
const ROLLUP = { passing: 'SUCCESS', pending: 'PENDING' } as const;

/** The first job's id: Actions counts jobs apart from issues, so no job shares a pull request's number. */
const FIRST_JOB = 70_001;

/** The CI run gh names when it holds a job's log back; no line reads the run itself. */
const CI_RUN = 900;

function isLine(args: readonly string[], line: readonly string[]): boolean {
  return args.length === line.length && args.every((arg, at) => arg === line[at]);
}

/**
 * The pull requests of the fake GitHub repository (github-world.ts), as the GitHub connector reads them through `gh`:
 * the GraphQL pages of the open and the changed ones, those each branch heads, the files one changes and the log of
 * its failed job. Its numbers come from the repository, which counts issues and pull requests together.
 */
export class GitHubPullsWorld {
  private readonly pulls = new Map<number, GitHubPull>();
  private readonly jobs = new Map<number, FailedCheck>();
  private readonly repo: string;
  private readonly nextNumber: () => number;

  constructor(repo: string, nextNumber: () => number) {
    this.repo = repo;
    this.nextNumber = nextNumber;
  }

  open(filing: PullFiling): FiledPull {
    const number = this.nextNumber();
    const jobId = filing.failed === undefined ? undefined : FIRST_JOB + this.jobs.size;
    if (filing.failed !== undefined && jobId !== undefined) {
      this.jobs.set(jobId, filing.failed);
    }
    this.pulls.set(number, { number, filing, jobId });
    return { target: { repo: this.repo, number }, failedJobs: filing.failed === undefined || jobId === undefined ? [] : [{ name: outsideText(filing.failed.name), id: jobId }] };
  }

  /** What `gh` answers a line that reads a pull request; undefined for any other line, which the repository answers. */
  answer(args: readonly string[]): GhResult | undefined {
    if (args[0] === 'run') {
      return this.jobLog(args);
    }
    if (args[0] === 'api' && args[1] === 'graphql') {
      return this.graphql(fieldsOf(args.slice(2), undefined) ?? []);
    }
    const number = Number(/\/pulls\/(\d+)\/files$/u.exec(args[1] ?? '')?.[1]);
    return isLine(args, pullFilesArgs({ repo: this.repo, number })) ? this.files(number) : undefined;
  }

  /**
   * The failed step's lines as `gh run view --log-failed` prints them: the job, the step, then the time and the text;
   * or its refusal while the rest of the run still goes.
   */
  private jobLog(args: readonly string[]): GhResult | undefined {
    const id = Number(args[3]);
    if (!isLine(args, jobLogArgs(this.repo, id))) {
      return undefined;
    }
    const job = this.jobs.get(id);
    if (job === undefined) {
      return NOT_FOUND;
    }
    if (job.runGoesOn === true) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `run ${String(CI_RUN)} is still in progress; logs will be available when it is complete\n` };
    }
    const stdout = job.log.map((text) => `${job.name}\t${job.step}\t2026-01-10T09:00:00.0000000Z ${text}\n`).join('');
    return { end: { kind: 'exited', code: 0 }, stdout, stderr: '' };
  }

  private files(number: number): GhResult {
    const pull = this.pulls.get(number);
    return pull === undefined
      ? NOT_FOUND
      : ok((pull.filing.files ?? []).map(({ path, previousPath }) => ({ filename: path, ...(previousPath === undefined ? {} : { previous_filename: previousPath }) })));
  }

  private graphql(fields: readonly [string, string][]): GhResult | undefined {
    const [query, owner = '', name = '', after] = ['query', 'owner', 'name', 'after'].map((key) => valuesOf(fields, key)[0]);
    if (query !== OPEN_PULLS_QUERY && query !== PULL_REQUESTS_QUERY && query !== BRANCH_PULLS_QUERY) {
      return undefined;
    }
    if (`${owner}/${name}` !== this.repo) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `GraphQL: Could not resolve to a Repository with the name '${owner}/${name}'. (repository)` };
    }
    const newest = [...this.pulls.values()].sort((a, b) => b.filing.changedAt.localeCompare(a.filing.changedAt));
    if (query === BRANCH_PULLS_QUERY) {
      return ok({ data: { repository: Object.fromEntries(HEAD_VARIABLES.map((head) => [head, headedBy(newest, valuesOf(fields, head)[0])])) } });
    }
    const wanted = newest.filter(({ filing }) => query === PULL_REQUESTS_QUERY || (filing.state ?? 'open') === 'open');
    const start = after === undefined ? 0 : Number(after);
    const end = start + PULL_PAGE_SIZE;
    const more = end < wanted.length;
    const pageInfo = { hasNextPage: more, endCursor: more ? String(end) : null };
    return ok({ data: { repository: { pullRequests: { pageInfo, nodes: wanted.slice(start, end).map((pull) => this.node(pull)) } } } });
  }

  /** One pull request as the pages' fields name it (queries.ts), with no comment and no submitted review. */
  private node({ number, filing, jobId }: GitHubPull): Record<string, unknown> {
    const state = filing.state ?? 'open';
    return {
      number,
      title: filing.title,
      url: `https://github.com/${this.repo}/pull/${String(number)}`,
      state: STATE[state],
      isDraft: filing.draft ?? false,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: filing.changedAt,
      mergedAt: state === 'merged' ? filing.changedAt : null,
      closedAt: state === 'open' ? null : filing.changedAt,
      authorAssociation: 'MEMBER',
      author: { __typename: 'User', login: 'ana' },
      headRefName: filing.head,
      isCrossRepository: filing.fork ?? false,
      mergeable: MERGEABLE[filing.mergeable ?? 'mergeable'],
      reviewDecision: REVIEW[filing.review ?? 'none'],
      closingIssuesReferences: { nodes: (filing.closes ?? []).map((issue) => ({ number: issue, repository: { nameWithOwner: this.repo } })) },
      comments: { nodes: [] },
      reviews: { nodes: [] },
      commits: { nodes: [{ commit: { statusCheckRollup: rollupOf(filing, jobId) } }] },
    };
  }
}

/** The check rollup of a pull request's last commit; null, as GitHub gives it, for a commit with no check. */
function rollupOf(filing: PullFiling, jobId: number | undefined): Record<string, unknown> | null {
  if (filing.failed !== undefined) {
    return { state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: filing.failed.name, conclusion: 'FAILURE', databaseId: jobId }] } };
  }
  return filing.checks === undefined ? null : { state: ROLLUP[filing.checks], contexts: { nodes: [] } };
}

/** The connection one branch's variable reads: every pull request of that branch name, a fork's among them, a page of them listed. */
function headedBy(pulls: readonly GitHubPull[], head: string | undefined): Record<string, unknown> {
  const headed = pulls.filter(({ filing }) => filing.head === head);
  return {
    totalCount: headed.length,
    nodes: headed.slice(0, PULLS_PER_HEAD).map(({ filing }) => ({ state: STATE[filing.state ?? 'open'], isCrossRepository: filing.fork ?? false })),
  };
}
