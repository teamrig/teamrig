import { isRecord, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import {
  isIssueSearch,
  isAssigneeRead,
  isIssueAssigneeRead,
  isCommentsRead,
  isCommentRead,
  isCommentEdit,
  isAdvisoryList,
  isAdvisoryCollaboratorsEdit,
  isAdvisoryAccept,
  isAdvisoryComment,
  isAdvisoryThreadRead,
  COMMENTS_PAGE,
  isUserRead,
  isViewerRead,
  isRepoRead,
  isIssueAssign,
  isIssueUnassign,
  isIssueBodyEdit,
  isIssueClose,
  isIssueReopen,
  isFieldValueSet,
  isIssueComment,
  isIssueTypeSet,
  isIssueCreate,
  issueCreateFields,
  bodyFieldOf,
  isIssueRead,
  isJobLogRead,
  isJobRead,
  isLabelAdd,
  isFileLabelCreate,
  isAreaLabelCreate,
  isLabelCreate,
  isLabelFileRead,
  isLabelRead,
  isLabelRemove,
  isLinkAdd,
  isPullRead,
  isMentionRead,
  isPullApprove,
  isPullEnqueue,
  isPullMerge,
  isIssueTransfer,
  discussionCreateFields,
  isDiscussionCreate,
  isPullStandRead,
  isPullCompareRead,
  isCommitRead,
  isPullFilesRead,
  isReviewRead,
  isRunRead,
  isRunRerun,
  isSubIssueRemove,
  isWatchProbe,
  LabelFileReads,
  labelFileRepoOf,
  PULL_FILES_PAGE,
  WATCH_PATHS,
  type GhCall,
  type GhRequest,
  type GhResult,
  type GhRunner,
  type MentionList,
  type WatchPath,
} from '../adapters/connectors/github/gh.ts';
import { MENTION_PAGE_SIZE } from '../issues/scan-caps.ts';
import { nodesOf } from '../adapters/connectors/github/issues.ts';
import { FAKE_VIEWER } from './fake-issue-host.ts';
import type { PullMark } from '../issues/thread-read.ts';
import { BRANCH_PULLS_QUERY, DISCUSSION_CATEGORIES_QUERY, HEAD_VARIABLES, ISSUE_FIELDS_QUERY, ISSUE_LINKS_QUERY, ISSUE_PAGE_SIZE, LIST_QUERIES, OPEN_PULLS_QUERY, PULL_PAGE_SIZE, PULL_REQUESTS_QUERY, RAW_FIELD, TIMELINE_EVENTS } from '../adapters/connectors/github/queries.ts';

/** A security advisory as FakeGh.holdsAdvisories keeps it: its id, state, summary, who collaborates on it, and who opened it when a test says. */
export interface FakeAdvisory {
  readonly reporter?: string;
  readonly id: string;
  readonly state: 'triage' | 'draft' | 'published' | 'closed';
  readonly summary: string;
  readonly users: readonly string[];
  readonly teams: readonly string[];
}

/** One advisory in the shape GitHub's REST answer gives it, null for an empty collaborator list as GitHub prints one. */
export function restAdvisory(advisory: FakeAdvisory): JsonRecord {
  return {
    ghsa_id: advisory.id,
    summary: advisory.summary,
    state: advisory.state,
    author: advisory.reporter === undefined ? null : { login: advisory.reporter, type: 'User' },
    collaborating_users: advisory.users.length === 0 ? null : advisory.users.map((login) => ({ login, type: 'User' })),
    collaborating_teams: advisory.teams.length === 0 ? null : advisory.teams.map((slug) => ({ slug, name: slug })),
  };
}

/** What a test sets on an issue; the rest takes a plain default. */
export interface IssueSpec {
  readonly title?: string;
  readonly body?: string;
  readonly state?: 'OPEN' | 'CLOSED';
  readonly stateReason?: string;
  readonly labels?: readonly string[];
  readonly assignees?: readonly string[];
  readonly updatedAt?: string;
  /** For a closed issue; it closed at its last change unless set. */
  readonly closedAt?: string;
  readonly lastEditedAt?: string;
  /** The author's tie to the repository; the repository's owner unless set. */
  readonly authorAssociation?: string;
  /** The author's login, `maintainer` unless set; null for an account GitHub no longer has. */
  readonly author?: string | null;
  /** The author's account kind, `User` unless set; `Bot` for an app such as GitHub Actions. */
  readonly authorKind?: string;
  /** Timeline items, as labeledEvent and renamedEvent build them, oldest first. */
  readonly timeline?: readonly JsonRecord[];
  /** When it was opened; null unless set. */
  readonly createdAt?: string;
  /** Comments, as commentNode builds them, oldest first. */
  readonly comments?: readonly JsonRecord[];
  /** GitHub's own id for it, which a link write names; 1000 plus its number unless set. */
  readonly hostId?: number;
  /** The open pull requests that close it; none unless set. */
  readonly linkedPulls?: number;
  /** Its parent issue; none unless set. */
  readonly parent?: IssueAt;
  /** The issues it is blocked by, in this repository or another. */
  readonly blockedBy?: readonly IssueAt[];
}

/** An issue of a repository (`owner/name`), as a link names it. */
export interface IssueAt {
  readonly repo: string;
  readonly number: number;
}

/** An issue as the links query names a parent or a blocker. */
function issueNode(at: IssueAt): JsonRecord {
  return { number: at.number, repository: { nameWithOwner: at.repo } };
}

/**
 * An issue as the shipped issue queries (queries.ts) get it from GitHub: an empty body as '', null for a time it does
 * not have, and changed last on 2030-01-01, before any task a test makes.
 */
export function ghIssue(repo: string, number: number, spec: IssueSpec = {}): JsonRecord {
  const state = spec.state ?? 'OPEN';
  const updatedAt = spec.updatedAt ?? '2030-01-01T00:00:00Z';
  return {
    number,
    title: spec.title ?? `Issue ${number}`,
    body: spec.body ?? '',
    state,
    stateReason: spec.stateReason ?? null,
    url: `https://github.com/${repo}/issues/${number}`,
    createdAt: spec.createdAt ?? null,
    updatedAt,
    closedAt: state === 'CLOSED' ? (spec.closedAt ?? updatedAt) : null,
    lastEditedAt: spec.lastEditedAt ?? null,
    authorAssociation: spec.authorAssociation ?? 'OWNER',
    author: spec.author === null ? null : { __typename: spec.authorKind ?? 'User', login: spec.author ?? 'maintainer' },
    labels: { nodes: (spec.labels ?? []).map((name) => ({ name })) },
    assignees: { nodes: (spec.assignees ?? []).map((login) => ({ login })) },
    timelineItems: { totalCount: (spec.timeline ?? []).length, nodes: spec.timeline ?? [] },
    fullDatabaseId: String(spec.hostId ?? 1000 + number),
    parent: spec.parent === undefined ? null : issueNode(spec.parent),
    blockedBy: { nodes: (spec.blockedBy ?? []).map(issueNode) },
    comments: { nodes: spec.comments ?? [] },
    closedByPullRequestsReferences: { totalCount: spec.linkedPulls ?? 0 },
  };
}

/**
 * A page of issues with at most `cap` timeline events over all of them, spent in page order: an issue past it keeps its
 * oldest events, none when nothing is left, and its count says only what it kept. Unchanged with no cap.
 */
function eventsWithin(page: readonly JsonRecord[], cap: number | undefined): readonly JsonRecord[] {
  if (cap === undefined) {
    return page;
  }
  let left = cap;
  return page.map((issue) => {
    const kept = nodesOf(issue['timelineItems']).slice(0, left);
    left -= kept.length;
    return { ...issue, timelineItems: { totalCount: kept.length, nodes: kept.slice(-TIMELINE_EVENTS) } };
  });
}

/** What the issue writes the fake took did to one thread, as its REST read shows them after (T3211). */
interface Took {
  readonly posted: number;
  readonly state?: string;
  readonly body?: string;
  readonly labels?: readonly string[];
  readonly assignees?: readonly string[];
}

/** A repository's node id as the fake writes one: `R_` then its name with each character a node id cannot hold as `_`. */
function repoNodeId(name: string): string {
  return `R_${name.replace(/[^A-Za-z0-9_-]/gu, '_')}`;
}

/**
 * A held issue (ghIssue's GraphQL shape) as GitHub's REST issue read prints it: its id 1000 + the number, its node id
 * (`I_kw` or, for a pull request, `PR_kw` then the number), its title, the state in lowercase, labels and assignees as
 * lists of records, a null body for an empty one, its comment count, who opened it and when (2030-01-01 when the test
 * gave no time), and a `pull_request` field on a pull request only; each as the writes the fake took since (`took`)
 * left it.
 */
function heldIssueRest(issue: JsonRecord, number: number, took?: Took, pull = false): JsonRecord {
  const body = took?.body ?? stringField(issue, 'body') ?? '';
  const author = recordField(issue, 'author');
  return {
    id: 1000 + number,
    node_id: `${pull ? 'PR' : 'I'}_kw${String(number)}`,
    number,
    title: stringField(issue, 'title') ?? '',
    state: took?.state ?? (stringField(issue, 'state') ?? 'OPEN').toLowerCase(),
    labels: (took?.labels ?? heldNames(issue, 'labels', 'name')).map((name) => ({ name })),
    assignees: (took?.assignees ?? heldNames(issue, 'assignees', 'login')).map((login) => ({ login })),
    body: body === '' ? null : body,
    comments: nodesOf(issue['comments']).length + (took?.posted ?? 0),
    created_at: stringField(issue, 'createdAt') ?? '2030-01-01T00:00:00Z',
    author_association: stringField(issue, 'authorAssociation') ?? 'NONE',
    user: author === undefined ? null : { login: author['login'] ?? null, type: author['__typename'] ?? null },
    ...(pull ? { pull_request: { url: `https://api.github.com/repos/pulls/${number}` } } : {}),
  };
}

/** The `name` field of each node of the held issue's `key` connection (its labels' names, its assignees' logins). */
function heldNames(issue: JsonRecord, key: string, name: string): string[] {
  return nodesOf(issue[key]).flatMap((node) => {
    const value = node[name];
    return typeof value === 'string' ? [value] : [];
  });
}

/** `names` with `name` added unless one matches it whatever the case, as GitHub matches labels and logins. */
function withName(names: readonly string[], name: string): string[] {
  return names.some((one) => one.toLowerCase() === name.toLowerCase()) ? [...names] : [...names, name];
}

function withoutName(names: readonly string[], name: string): string[] {
  return names.filter((one) => one.toLowerCase() !== name.toLowerCase());
}

/** A timeline item: `actor`, an account of `kind`, put `label` on the issue at `at`. */
export function labeledEvent(label: string, actor: string, at: string, kind = 'User'): JsonRecord {
  return { __typename: 'LabeledEvent', createdAt: at, actor: { __typename: kind, login: actor }, label: { name: label } };
}

/**
 * A comment as the issue queries read it: posted at `at` by an author of `association` and account `kind`, with the
 * login and text given (none and empty unless set).
 */
export function commentNode(at: string, association: string, kind = 'User', text: { readonly login?: string; readonly body?: string } = {}): JsonRecord {
  return { createdAt: at, authorAssociation: association, author: { __typename: kind, ...(text.login === undefined ? {} : { login: text.login }) }, body: text.body ?? '' };
}

/** A pull request as the changed read gives it: that query asks for no comments or reviews (the adapter's queries.ts). */
function withoutPosts(pull: JsonRecord): JsonRecord {
  const { comments: _comments, reviews: _reviews, ...rest } = pull;
  return rest;
}

/** A pull request review as the pull request query reads it: submitted at `at` (null while pending), by an author of that tie, kind and login. */
export function reviewNode(at: string | null, association: string, kind = 'User', login = kind === 'Bot' ? 'ci-bot' : 'reviewer'): JsonRecord {
  return { submittedAt: at, authorAssociation: association, author: { __typename: kind, login } };
}

/** A timeline item: the issue's title was changed at `at`. */
export function renamedEvent(at: string): JsonRecord {
  return { __typename: 'RenamedTitleEvent', createdAt: at };
}

/** What a test sets on a pull request; the rest takes a plain default. */
export interface PullSpec {
  readonly title?: string;
  readonly state?: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly isDraft?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  /** For a merged or closed one; it ended at its last change unless set. */
  readonly endedAt?: string;
  /** The author's tie to the repository; the repository's owner unless set. */
  readonly authorAssociation?: string;
  /** The author's login, `maintainer` unless set. */
  readonly author?: string;
  /** The author's account kind, `User` unless set. */
  readonly authorKind?: string;
  /** Its comments, as commentNode builds them; none unless set. */
  readonly comments?: readonly JsonRecord[];
  /** Its reviews, as reviewNode builds them; none unless set. */
  readonly reviews?: readonly JsonRecord[];
  /** The head branch, `t1-change` unless set. */
  readonly head?: string;
  readonly fork?: boolean;
  readonly mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  readonly reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  /** The last commit's sha; none unless set. */
  readonly oid?: string;
  /** The last commit's check rollup; null for a commit with no checks. */
  readonly checks?: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null;
  /** The rollup's contexts, as GitHub sends them (a CheckRun's `name`, `conclusion`, `databaseId`); none unless set. */
  readonly contexts?: readonly unknown[];
  /** The rollup has more contexts than the read took; it has none unless set. */
  readonly moreContexts?: boolean;
  /** The issues it closes, each in `repo` unless given as `owner/name#n`; none unless set. */
  readonly closes?: readonly (number | string)[];
}

/** A pull request as the shipped pull request query (queries.ts) gets it from GitHub, opened and changed on 2030-01-01. */
export function ghPull(repo: string, number: number, spec: PullSpec = {}): JsonRecord {
  const state = spec.state ?? 'OPEN';
  const updatedAt = spec.updatedAt ?? '2030-01-01T00:00:00Z';
  const endedAt = state === 'OPEN' ? null : (spec.endedAt ?? updatedAt);
  return {
    number,
    title: spec.title ?? `Change ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    state,
    isDraft: spec.isDraft ?? false,
    createdAt: spec.createdAt ?? '2030-01-01T00:00:00Z',
    updatedAt,
    closedAt: endedAt,
    mergedAt: state === 'MERGED' ? endedAt : null,
    authorAssociation: spec.authorAssociation ?? 'OWNER',
    author: { __typename: spec.authorKind ?? 'User', login: spec.author ?? 'maintainer' },
    comments: { nodes: [...(spec.comments ?? [])] },
    reviews: { nodes: [...(spec.reviews ?? [])] },
    headRefName: spec.head ?? 't1-change',
    isCrossRepository: spec.fork ?? false,
    mergeable: spec.mergeable ?? 'MERGEABLE',
    reviewDecision: spec.reviewDecision ?? null,
    commits: { nodes: [{ commit: { ...(spec.oid === undefined ? {} : { oid: spec.oid }), statusCheckRollup: spec.checks === null || spec.checks === undefined ? null : { state: spec.checks, contexts: { pageInfo: { hasNextPage: spec.moreContexts ?? false }, nodes: [...(spec.contexts ?? [])] } } } }] },
    closingIssuesReferences: { nodes: (spec.closes ?? []).map(closingNode(repo)) },
  };
}

/** How one pull request stands, as a test sets it; each part left out takes ghPullStand's default. */
export interface PullStandSpec {
  readonly id?: string;
  readonly state?: 'OPEN' | 'CLOSED' | 'MERGED';
  readonly isDraft?: boolean;
  readonly head?: string;
  readonly base?: string;
  readonly defaultBranch?: string;
  readonly mergeQueue?: boolean;
  readonly queued?: boolean;
  readonly mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  /** The head's statusCheckRollup state, null for a head with no checks; SUCCESS when left out. */
  readonly checks?: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null;
  /** The head's check suites, each its runs as `status` or `status:conclusion` (`COMPLETED:SUCCESS`); none when left out. */
  readonly suites?: readonly (readonly string[])[];
  /** The full sha of the commit the checks are of; the head when left out. */
  readonly checksHead?: string;
}

/** A check suite of the stand's head as GitHub sends it, its runs from PullStandSpec.suites' words. */
function standSuite(runs: readonly string[]): JsonRecord {
  return {
    checkRuns: {
      totalCount: runs.length,
      nodes: runs.map((run) => {
        const [status, conclusion] = run.split(':');
        return { status, conclusion: conclusion ?? null };
      }),
    },
  };
}

/** One file of a commit as a test sets it; each part left out takes ghCommit's default. */
export interface CommitFileSpec {
  readonly path: string;
  readonly previousPath?: string;
  readonly status?: string;
  /** The file's patch; null leaves it out, as GitHub does for a binary file or a diff too large to show. */
  readonly patch?: string | null;
  readonly blob?: string;
}

/** A commit as GitHub's commit read prints it (gh.ts commitReadArgs): one parent unless `parents` says otherwise. */
export function ghCommit(sha: string, subject: string, files: readonly CommitFileSpec[], parents = 1): JsonRecord {
  return {
    sha,
    commit: { message: `${subject}\n\nbody` },
    parents: Array.from({ length: parents }, (_, index) => ({ sha: String(index).repeat(40) })),
    files: files.map((file) => ({
      filename: file.path,
      ...(file.previousPath === undefined ? {} : { previous_filename: file.previousPath }),
      status: file.status ?? 'modified',
      ...(file.patch === null ? {} : { patch: file.patch ?? '@@ -1 +1 @@\n-a\n+b' }),
      sha: file.blob ?? 'b'.repeat(40),
    })),
  };
}

/** What GitHub's REST API answers for a path it does not show, as gh prints it. */
const REST_NOT_FOUND: GhResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 404: Not Found\n' };

/** A REST read's answer: `record` printed, or Not Found when there is none. */
function restAnswer(record: JsonRecord | undefined): GhResult {
  return record === undefined ? REST_NOT_FOUND : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(record), stderr: '' };
}

/** The full head sha a stand reads when a test gives none. */
export const STAND_HEAD = 'a'.repeat(40);

/** The `repository` of an answer to the pull stand query (gh.ts PULL_STAND_QUERY): open on main with no queue unless `spec` says otherwise. */
export function ghPullStand(spec: PullStandSpec = {}): JsonRecord {
  return {
    defaultBranchRef: { name: spec.defaultBranch ?? 'main' },
    mergeQueue: spec.mergeQueue === true ? { id: 'MQ_1' } : null,
    pullRequest: {
      id: spec.id ?? 'PR_kwDOAbc',
      state: spec.state ?? 'OPEN',
      isDraft: spec.isDraft ?? false,
      headRefOid: spec.head ?? STAND_HEAD,
      baseRefName: spec.base ?? 'main',
      mergeable: spec.mergeable ?? 'MERGEABLE',
      mergeQueueEntry: spec.queued === true ? { state: 'QUEUED' } : null,
      commits: {
        nodes: [
          {
            commit: {
              oid: spec.checksHead ?? spec.head ?? STAND_HEAD,
              statusCheckRollup: spec.checks === null ? null : { state: spec.checks ?? 'SUCCESS' },
              checkSuites: { totalCount: spec.suites?.length ?? 0, nodes: (spec.suites ?? []).map(standSuite) },
            },
          },
        ],
      },
    },
  };
}

/** A closing reference as GitHub sends it: a number in `repo`, or `owner/name#n` in another repository. */
function closingNode(repo: string): (closes: number | string) => JsonRecord {
  return (closes) => {
    if (typeof closes === 'number') {
      return { number: closes, repository: { nameWithOwner: repo } };
    }
    const [home = '', number = ''] = closes.split('#');
    return { number: Number(number), repository: { nameWithOwner: home } };
  };
}

/** The value of the raw field `key` in a gh command line, or undefined. */
function fieldOf(args: readonly string[], key: string): string | undefined {
  for (let at = 0; at + 1 < args.length; at += 1) {
    const field = args[at + 1];
    if (args[at] === RAW_FIELD && field !== undefined && field.startsWith(`${key}=`)) {
      return field.slice(key.length + 1);
    }
  }
  return undefined;
}

/** What a run sent gh, its arguments and any stdin, without its environment: the shape a spec compares. */
export function sentOf(request: GhRequest): GhCall {
  return request.input === undefined ? { args: request.args } : { args: request.args, input: request.input };
}

/** The issue text a run sent on stdin (an issue's create, a comment or a body edit), or undefined for any other run. */
export function sentBody(request: GhRequest | undefined): string | undefined {
  return bodyFieldOf(request?.input) ?? issueCreateFields(request?.input)?.body;
}

/** The `owner/name` a page of an issue query reads, or empty when the command line names none. */
export function ghRepoOf(args: readonly string[]): string {
  const owner = fieldOf(args, 'owner');
  const name = fieldOf(args, 'name');
  return owner === undefined || name === undefined ? '' : `${owner}/${name}`;
}

/** What GitHub answers for a repository the reader cannot see, as gh prints it. */
function notVisible(repo: string): GhResult {
  const message = `Could not resolve to a Repository with the name '${repo}'.`;
  return {
    end: { kind: 'exited', code: 1 },
    stdout: JSON.stringify({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message }] }),
    stderr: `gh: ${message}\n`,
  };
}

/** What a test sets on a post the REST API lists; the rest takes a plain default. */
export interface RestPostSpec {
  readonly author?: string | null;
  readonly body?: string | null;
  readonly updatedAt?: string;
}

/** A comment on issue or pull request `number` as `GET repos/<repo>/issues/comments` lists it. */
export function restComment(repo: string, number: number, id: number, spec: RestPostSpec = {}): JsonRecord {
  return {
    ...restPost(spec),
    id,
    html_url: `https://github.com/${repo}/issues/${number}#issuecomment-${id}`,
    issue_url: `https://api.github.com/repos/${repo}/issues/${number}`,
  };
}

/** An inline review comment on pull request `number` as `GET repos/<repo>/pulls/comments` lists it. */
export function restReviewComment(repo: string, number: number, id: number, spec: RestPostSpec = {}): JsonRecord {
  return {
    ...restPost(spec),
    id,
    html_url: `https://github.com/${repo}/pull/${number}#discussion_r${id}`,
    pull_request_url: `https://api.github.com/repos/${repo}/pulls/${number}`,
  };
}

/** An issue, or a pull request when `pull` is set, as `GET repos/<repo>/issues` lists it, for its body. */
export function restIssue(repo: string, number: number, spec: RestPostSpec & { readonly pull?: boolean } = {}): JsonRecord {
  const page = spec.pull === true ? 'pull' : 'issues';
  return {
    ...restPost(spec),
    id: 5000 + number,
    number,
    html_url: `https://github.com/${repo}/${page}/${number}`,
    ...(spec.pull === true ? { pull_request: { url: `https://api.github.com/repos/${repo}/pulls/${number}` } } : {}),
  };
}

/** A review of pull request `number` as `GET repos/<repo>/pulls/<number>/reviews` lists it; `updatedAt` is its submit time. */
export function restReview(repo: string, number: number, id: number, spec: RestPostSpec & { readonly state?: string } = {}): JsonRecord {
  const { updated_at: submitted_at, ...post } = restPost(spec);
  return { ...post, id, state: spec.state ?? 'COMMENTED', submitted_at, html_url: `https://github.com/${repo}/pull/${number}#pullrequestreview-${id}` };
}

function restPost(spec: RestPostSpec): { readonly user: JsonRecord | null; readonly body: string | null; readonly updated_at: string } {
  const author = spec.author === undefined ? 'someone' : spec.author;
  return { user: author === null ? null : { login: author }, body: spec.body === undefined ? '' : spec.body, updated_at: spec.updatedAt ?? '2030-01-10T00:00:00Z' };
}

/** A page of a mention list's path: its repository, list, since time and page. */
const MENTION_PAGE = /^repos\/([^/]+\/[^/]+)\/(issues\/comments|pulls\/comments|issues)\?since=([^&]+)&.*&page=([0-9]+)$/;

/** A pull request's reviews path: its repository and number. */
const REVIEW_PAGE = /^repos\/([^/]+\/[^/]+)\/pulls\/([0-9]+)\/reviews\?/;

/** A repository's issue fields, its issue types and its open issues' values, each node as the fields query prints it. */
export interface FakeFields {
  readonly fields: readonly JsonRecord[];
  readonly types: readonly JsonRecord[];
  readonly issues: readonly JsonRecord[];
}

/** A file a fake pull request changes: its path, or a rename from the earlier path `from`. */
export type FakePullFile = string | { readonly filename: string; readonly from: string };

/** A comment `holdsPostedComment` sets: the number of the thread it is on, its author's login and its text. */
export interface FakePostedComment {
  readonly issue: number;
  readonly author: string;
  readonly body: string;
}

/**
 * A gh that reaches no network: each request is recorded, so a test can hold every one to a read. A page of the
 * open or closed issue query gets the issues `holds` set for the repository in that state, closed ones changed
 * since `since`, and a page of a pull request query the pull requests `holdsPulls` set (the open ones for the open read), newest change first; each
 * `pages` at a time with the offset as the cursor. A repository it holds nothing for answers as GitHub does for one
 * the reader cannot see.
 */
export class FakeGh implements GhRunner {
  readonly ran: GhRequest[] = [];
  private readonly issues = new Map<string, readonly JsonRecord[]>();
  private readonly fielded = new Map<string, FakeFields>();
  private readonly pulls = new Map<string, readonly JsonRecord[]>();
  private readonly canned = new Map<string, GhResult>();
  private readonly pullFailures = new Map<string, GhResult>();
  private readonly createFailures = new Map<string, GhResult>();
  private failure: Error | undefined;
  private writeFailure: GhResult | undefined;
  private rerunStartsAnyway = false;
  private readonly labels = new Map<string, readonly string[]>();
  private readonly labelFiles = new Map<string, string>();
  /** What each label file read named, as the real runner keeps it, so a create of a label it named is taken. */
  private readonly fileReads = new LabelFileReads();
  private readonly unassignable = new Map<string, readonly string[]>();
  private readonly participants = new Map<string, readonly string[]>();
  private readonly spellings = new Map<string, string>();
  private userAnswer: GhResult | undefined;
  private viewerAnswer: GhResult | undefined;
  private commentsAnswer: GhResult | undefined;
  private readonly jobLogs = new Map<number, string>();
  private readonly runningJobs = new Set<number>();
  private readonly jobs = new Map<number, JsonRecord>();
  /** CI runs by id, as a run read prints them. */
  private readonly runs = new Map<number, JsonRecord>();
  /** REST posts by `<repo> <list>`, and reviews by `<repo>#<number>`. */
  private readonly posts = new Map<string, readonly JsonRecord[]>();
  private readonly reviews = new Map<string, readonly JsonRecord[]>();
  /** Pull stand answers' `repository` by `<repo>#<number>`. */
  private readonly stands = new Map<string, JsonRecord>();
  /** Compare answers by `<repo> <base>...<head>`, and commit answers by `<repo> <sha>`. */
  private readonly compares = new Map<string, JsonRecord>();
  private readonly commits = new Map<string, JsonRecord>();
  private readonly postFailures = new Map<string, GhResult>();
  private readonly files = new Map<string, readonly FakePullFile[]>();
  /** Set by `pages`; else each query's own page size. */
  private pageSize: number | undefined;
  /** Set by `capsEvents`: the timeline events one answer to an issue list holds. */
  private eventCap: number | undefined;
  /** How often each `<repo> <probe path>` changed: its entity tag is `W/"v<count>"`. */
  private readonly versions = new Map<string, number>();
  private readonly probeFailures = new Map<string, GhResult>();
  /** By `owner/name#n`: the pull requests whose own REST reads `holdsPullRead` set. */
  private readonly pullReads = new Map<string, PullMark>();
  /** By `owner/name#n`: what the issue writes taken did to the thread, which its REST read shows. */
  private readonly taken = new Map<string, Took>();
  /** By `<repo> <id>`: the posted comments one comment's read answers and its edit changes. */
  private readonly postedComments = new Map<string, FakePostedComment>();
  /** By repository: its security advisories, which an advisory list read answers and a collaborator edit or an accept changes. */
  private readonly advisories = new Map<string, FakeAdvisory[]>();
  /** By `<repo> <GHSA id>`: the texts in an advisory's private thread, each comment's id its place from 1. */
  private readonly advisoryThreads = new Map<string, string[]>();

  /**
   * From now on, `repo` holds `advisories`: a list read of one state answers those in it in REST's shape, and a
   * collaborator edit replaces both lists of the one it names, an accept moves a report in triage to a draft; an id it
   * does not hold answers Not Found, as GitHub does.
   */
  holdsAdvisories(repo: string, advisories: readonly FakeAdvisory[]): this {
    this.advisories.set(repo, advisories.map((advisory) => ({ ...advisory })));
    return this;
  }

  /** From now on, the private thread of the advisory `id` of `repo` holds a comment for each of `texts`, numbered from 1. */
  holdsAdvisoryThread(repo: string, id: string, texts: readonly string[]): this {
    this.advisoryThreads.set(`${repo} ${id}`, [...texts]);
    return this;
  }

  /** The texts in the private thread of the advisory `id` of `repo` now, the posted ones among them. */
  advisoryThreadOf(repo: string, id: string): readonly string[] {
    return this.advisoryThreads.get(`${repo} ${id}`) ?? [];
  }

  /** The advisories `repo` holds now, as the edits taken left them. */
  advisoriesOf(repo: string): readonly FakeAdvisory[] {
    return this.advisories.get(repo) ?? [];
  }

  /**
   * From now on, `repo` holds the comment numbered `id` on its thread `comment.issue`: one comment's read answers it
   * in REST's shape, and its edit replaces its text; an id it does not hold answers Not Found, as GitHub does.
   */
  holdsPostedComment(repo: string, id: number, comment: FakePostedComment): this {
    this.postedComments.set(`${repo} ${id}`, comment);
    return this;
  }

  /** The text the comment numbered `id` of `repo` holds now, after any edit taken; undefined for one it does not hold. */
  postedCommentText(repo: string, id: number): string | undefined {
    return this.postedComments.get(`${repo} ${id}`)?.body;
  }

  /**
   * From now on, issue `number` of `repo` (held by `holds`) is a pull request whose own read answers `mark`'s head,
   * base and counts, whose reviews read lists `mark.reviews` reviews, and whose issue read carries `pull_request`.
   */
  holdsPullRead(repo: string, number: number, mark: PullMark): this {
    this.pullReads.set(`${repo}#${number}`, mark);
    this.reviews.set(`${repo}#${number}`, Array.from({ length: mark.reviews }, (_, at) => ({ id: at + 1, state: 'COMMENTED' })));
    return this;
  }

  /** Drops the requests recorded so far, so a test holds to only what runs after its setup. */
  forget(): this {
    this.ran.splice(0);
    return this;
  }

  /** By repository: the names of its discussion categories; one a test gave none has its discussions turned off. */
  private readonly forums = new Map<string, readonly string[]>();
  private discussionsOpened = 0;

  /** From now on, `repo` is there with its discussions on, in these categories, their node ids `DIC_kw1` and up. */
  hasDiscussions(repo: string, categories: readonly string[]): this {
    this.forums.set(repo, categories);
    this.issues.set(repo, this.issues.get(repo) ?? []);
    return this;
  }

  /** The answer to the category read (the adapter's queries.ts DISCUSSION_CATEGORIES_QUERY). */
  private discussionsRead(repo: string): GhResult {
    const names = this.forums.get(repo);
    const nodes = (names ?? []).map((name, index) => ({ id: `DIC_kw${index + 1}`, name }));
    const repository = { id: repoNodeId(repo), hasDiscussionsEnabled: names !== undefined, discussionCategories: { nodes } };
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ data: { repository } }), stderr: '' };
  }

  /** The answer to a discussion's opening (gh.ts DISCUSSION_MUTATION), numbered from 1, in the repository its node id names. */
  private discussionAnswer(call: GhCall): GhResult {
    const id = discussionCreateFields(call.input)?.repo;
    const repo = [...this.forums.keys()].find((name) => repoNodeId(name) === id);
    if (repo === undefined) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Could not resolve to a node with the global id\n' };
    }
    this.discussionsOpened += 1;
    const number = this.discussionsOpened;
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ data: { createDiscussion: { discussion: { number, url: `https://github.com/${repo}/discussions/${number}` } } } }), stderr: '' };
  }

  /** Repositories renamed or moved: each former name, in lowercase, to the name it answers under now. */
  private readonly moves = new Map<string, string>();

  /**
   * From now on, `repo` has these issue fields and types, and its open issues these values, as the fields query
   * prints them (the adapter's queries.ts ISSUE_FIELDS_QUERY); a repository a test gave none has no fields and no types.
   */
  holdsFields(repo: string, fields: FakeFields): this {
    this.fielded.set(repo, fields);
    return this;
  }

  /** The one page of the fields query for `repo`. */
  private fieldsRead(repo: string): GhResult {
    const held = this.fielded.get(repo);
    const repository = {
      issueTypes: { nodes: held?.types ?? [] },
      issueFields: { nodes: held?.fields ?? [] },
      issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: held?.issues ?? [] },
    };
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ data: { repository } }), stderr: '' };
  }

  /** From now on, `repo` holds these issues (as ghIssue builds them). */
  holds(repo: string, issues: readonly JsonRecord[]): this {
    this.issues.set(repo, issues);
    return this;
  }

  /** From now on, `repo` holds these pull requests (as ghPull builds them); a page gives them newest change first. */
  holdsPulls(repo: string, pulls: readonly JsonRecord[]): this {
    this.pulls.set(repo, [...pulls].sort((a, b) => Date.parse(stringField(b, 'updatedAt') ?? '') - Date.parse(stringField(a, 'updatedAt') ?? '')));
    return this;
  }

  /** From now on, every run for `repo` ends as given, whatever it holds. */
  answers(repo: string, result: GhResult): this {
    this.canned.set(repo, result);
    return this;
  }

  /** From now on, a mention list read of `repo` ends as given, while its issue and pull request queries still answer. */
  failsPosts(repo: string, result: GhResult): this {
    this.postFailures.set(repo, result);
    return this;
  }

  /** From now on, a pull request query for `repo` ends as given, while its issue queries still answer. */
  failsPulls(repo: string, result: GhResult): this {
    this.pullFailures.set(repo, result);
    return this;
  }

  /** From now on, every run fails to start with `error`, as a gh that is not installed does. */
  failsWith(error: Error): this {
    this.failure = error;
    return this;
  }

  /** From now on, a page holds at most `size` issues or pull requests, so a test can read several pages of a few. */
  pages(size: number): this {
    this.pageSize = size;
    return this;
  }

  /** From now on, one answer to an issue list holds at most `events` timeline events, the rest silently left out, as GitHub does. */
  capsEvents(events: number): this {
    this.eventCap = events;
    return this;
  }

  /** From now on, opening an issue in `repo` ends as given and opens nothing. */
  failsCreate(repo: string, result: GhResult): this {
    this.createFailures.set(repo, result);
    return this;
  }

  /** From now on, a failed-log read of job `jobId` prints `stdout`; a job with none set is Not Found. */
  holdsJobLog(jobId: number, stdout: string): this {
    this.jobLogs.set(jobId, stdout);
    return this;
  }

  /** From now on, a read of CI job `jobId` prints one ended `conclusion` that ran `steps`; a job with none set is Not Found. */
  holdsJob(jobId: number, conclusion: string, steps: readonly string[]): this {
    this.jobs.set(jobId, { id: jobId, status: 'completed', conclusion, steps: steps.map((name, index) => ({ name, number: index + 1 })) });
    return this;
  }

  /** From now on, a failed-log read of job `jobId` is refused as gh refuses it while the job's run still goes. */
  runsJob(jobId: number): this {
    this.runningJobs.add(jobId);
    return this;
  }

  /**
   * From now on, a read of CI run `runId` prints that run with `status` and `conclusion`, a push run of ci.yml on its
   * first attempt unless `more` says otherwise; a run with none set is Not Found.
   */
  holdsRun(runId: number, status: string, conclusion: string | null, more: { readonly workflow?: string; readonly event?: string; readonly attempt?: number } = {}): this {
    this.runs.set(runId, {
      id: runId,
      name: 'ci',
      status,
      conclusion,
      path: more.workflow ?? '.github/workflows/ci.yml',
      event: more.event ?? 'push',
      run_attempt: more.attempt ?? 1,
    });
    return this;
  }

  /**
   * From now on, `repo`'s `list` holds these posts (as restComment, restReviewComment or restIssue build them): a page
   * gives those changed at or after its since time, oldest change first, MENTION_PAGE_SIZE at a time (the size the read asks for, so `pages` leaves it be).
   */
  holdsPosts(repo: string, list: MentionList, posts: readonly JsonRecord[]): this {
    this.posts.set(`${repo} ${list}`, posts);
    return this;
  }

  /** From now on, pull request `number` of `repo` has these reviews (as restReview builds them). */
  holdsReviews(repo: string, number: number, reviews: readonly JsonRecord[]): this {
    this.reviews.set(`${repo}#${number}`, reviews);
    return this;
  }

  /** From now on, a stand read of pull request `number` of `repo` answers this repository (as ghPullStand builds it); one a test gave none is Not Found. */
  holdsPullStand(repo: string, number: number, repository: JsonRecord): this {
    this.stands.set(`${repo}#${number}`, repository);
    return this;
  }

  /**
   * From now on, a compare of `head` over `base` in `repo` lists these commits (ghCommit's records, oldest first) and
   * counts `total` of them (their number when left out); each listed commit's own read answers it. A compare a test
   * gave none, and a commit no compare lists, is Not Found.
   */
  holdsCompare(repo: string, base: string, head: string, commits: readonly JsonRecord[], total: number = commits.length): this {
    this.compares.set(`${repo} ${base}...${head}`, { total_commits: total, commits: commits.map((commit) => ({ sha: stringField(commit, 'sha') ?? '' })) });
    for (const commit of commits) {
      this.commits.set(`${repo} ${stringField(commit, 'sha') ?? ''}`, commit);
    }
    return this;
  }

  /** From now on, `repo` has these labels, and a read of any other label of it is Not Found. */
  hasLabels(repo: string, labels: readonly string[]): this {
    this.labels.set(repo, labels);
    return this;
  }

  /** From now on, a raw read of `repo`'s label file prints `text`; a repository a test gave none answers Not Found. */
  holdsLabelFile(repo: string, text: string): this {
    this.labelFiles.set(repo, text);
    return this;
  }

  /** From now on, these logins may not be assigned in `repo` (a read of them is Not Found); every other login may. */
  cannotAssign(repo: string, logins: readonly string[]): this {
    this.unassignable.set(repo, logins);
    return this;
  }

  /**
   * From now on, these logins took part in the issue or pull request `repo#number` (a comment), so GitHub lets them
   * be assigned to it, though a read for the whole repository is still Not Found for one set by cannotAssign.
   */
  tookPart(repo: string, number: number, logins: readonly string[]): this {
    this.participants.set(`${repo}#${number}`, logins);
    return this;
  }

  /**
   * From now on, GitHub spells each of these logins as given: a user read in any case prints it so, and an assignee
   * read matches it only in that case, as GitHub's does. A login not given is spelled as a read names it.
   */
  spells(...logins: string[]): this {
    logins.forEach((login) => this.spellings.set(login.toLowerCase(), login));
    return this;
  }

  /**
   * From now on, the pull request `<repo>#<number>` changes these files, each a path or a rename from its earlier
   * path, and a files read of any other is Not Found.
   */
  pullFiles(pull: string, files: readonly FakePullFile[]): this {
    this.files.set(pull, files);
    return this;
  }

  /** From now on, every read of an issue's new comments ends as given. */
  answersCommentsRead(result: GhResult): this {
    this.commentsAnswer = result;
    return this;
  }

  /** From now on, a read of the repository `from` answers under the name `to`, as GitHub does once it was renamed or moved. */
  moved(from: string, to: string): this {
    this.moves.set(from.toLowerCase(), to);
    return this;
  }

  /** From now on, every user read ends as given. */
  answersUserRead(result: GhResult): this {
    this.userAnswer = result;
    return this;
  }

  /** From now on, every read of the user the token belongs to (`gh api user`) ends as given; until then, it is FAKE_VIEWER. */
  answersViewerRead(result: GhResult): this {
    this.viewerAnswer = result;
    return this;
  }

  /** From now on, a comment on, a body edit or the close of, a label added to or taken off, an assignee or a link added to an issue, a label made, a pull request's approval or landing and a run's re-run, end as given. */
  failsWrite(result: GhResult): this {
    this.writeFailure = result;
    return this;
  }

  /** From now on, a run's re-run starts on GitHub (its next read shows one more attempt, queued) even when failsWrite fails the call. */
  startsRerunAnyway(): this {
    this.rerunStartsAnyway = true;
    return this;
  }

  /** From now on, the watch probes of `repo` (all, or the one `path`) see a change they were not told of yet. */
  changes(repo: string, path?: WatchPath): this {
    for (const probe of path === undefined ? WATCH_PATHS : [path]) {
      const key = `${repo} ${probe}`;
      this.versions.set(key, (this.versions.get(key) ?? 1) + 1);
    }
    return this;
  }

  /** From now on, every watch probe of `repo` ends as given. */
  failsProbe(repo: string, result: GhResult): this {
    this.probeFailures.set(repo, result);
    return this;
  }

  /** The watch probes run so far, each as the repository and path it read. */
  probes(): string[] {
    return this.ran.filter((request) => isWatchProbe(request.args)).map((request) => (request.args[request.args.length - 1] ?? '').slice('repos/'.length));
  }

  async run(request: GhRequest): Promise<GhResult> {
    this.ran.push(request);
    if (this.failure !== undefined) {
      throw this.failure;
    }
    if (isWatchProbe(request.args)) {
      return this.probe(request.args);
    }
    if (isIssueCreate(request)) {
      return this.create(request);
    }
    if (isLabelRead(request.args)) {
      return this.labelRead(request.args[1] ?? '');
    }
    if (isLabelCreate(request.args) || isAreaLabelCreate(request.args)) {
      return this.writeFailure ?? this.labelCreate(request.args);
    }
    if (isLabelFileRead(request.args)) {
      const result = this.labelFileRead(labelFileRepoOf(request.args) ?? '');
      this.fileReads.note(request.args, result);
      return result;
    }
    if (isFileLabelCreate(request.args, this.fileReads.of)) {
      return this.writeFailure ?? this.labelCreate(request.args);
    }
    if (isAssigneeRead(request.args)) {
      return this.assigneeRead(request.args[1] ?? '');
    }
    if (isIssueAssigneeRead(request.args)) {
      return this.issueAssigneeRead(request.args[1] ?? '');
    }
    if (isUserRead(request.args)) {
      return this.userRead(request.args[1] ?? '');
    }
    if (isViewerRead(request.args)) {
      return this.viewerAnswer ?? { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ login: FAKE_VIEWER, type: 'User' }), stderr: '' };
    }
    if (isPullFilesRead(request.args)) {
      return this.filesRead(request.args[1] ?? '');
    }
    if (isRepoRead(request.args)) {
      return this.repoRead((request.args[1] ?? '').slice('repos/'.length));
    }
    if (isCommentsRead(request.args)) {
      return this.commentsAnswer ?? this.commentsRead(request.args);
    }
    if (isCommentRead(request.args)) {
      return this.postedCommentRead(request.args[1] ?? '');
    }
    if (isCommentEdit(request)) {
      return this.writeFailure ?? this.postedCommentEdit(request);
    }
    if (isAdvisoryList(request.args)) {
      return this.advisoryList(request.args[1] ?? '');
    }
    if (isAdvisoryCollaboratorsEdit(request)) {
      return this.writeFailure ?? this.advisoryEdit(request);
    }
    if (isAdvisoryAccept(request)) {
      return this.writeFailure ?? this.advisoryAccept(request.args[1] ?? '');
    }
    if (isAdvisoryThreadRead(request.args)) {
      return this.advisoryThreadRead(request.args[1] ?? '');
    }
    if (isAdvisoryComment(request)) {
      return this.writeFailure ?? this.advisoryComment(request);
    }
    if (isIssueRead(request.args)) {
      return this.issueRead(request.args[1] ?? '');
    }
    if (isIssueSearch(request.args)) {
      return this.issueSearch((request.args[5] ?? '').slice('q='.length));
    }
    if (isMentionRead(request.args)) {
      return this.postRead(request.args[1] ?? '');
    }
    if (isReviewRead(request.args)) {
      const [, repo = '', number = ''] = REVIEW_PAGE.exec(request.args[1] ?? '') ?? [];
      return this.canned.get(repo) ?? { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(this.reviews.get(`${repo}#${number}`) ?? []), stderr: '' };
    }
    if (isPullRead(request.args)) {
      return this.pullRead(request.args[1] ?? '');
    }
    if (isJobLogRead(request.args)) {
      const repo = request.args[6] ?? '';
      if (this.runningJobs.has(Number(request.args[3]))) {
        return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'run 900 is still in progress; logs will be available when it is complete\n' };
      }
      const log = this.jobLogs.get(Number(request.args[3]));
      return this.canned.get(repo) ?? (log === undefined ? notVisible(repo) : { end: { kind: 'exited', code: 0 }, stdout: log, stderr: '' });
    }
    if (isJobRead(request.args)) {
      const [, repo = '', jobId = ''] = /^repos\/([^/]+\/[^/]+)\/actions\/jobs\/(\d+)$/u.exec(request.args[1] ?? '') ?? [];
      const job = this.jobs.get(Number(jobId));
      return this.canned.get(repo) ?? (job === undefined ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 404: Not Found\n' } : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(job), stderr: '' });
    }
    if (isRunRead(request.args)) {
      const [, repo = '', runId = ''] = /^repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)$/u.exec(request.args[1] ?? '') ?? [];
      const run = this.runs.get(Number(runId));
      return this.canned.get(repo) ?? (run === undefined ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 404: Not Found\n' } : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(run), stderr: '' });
    }
    if (isIssueComment(request) || isIssueBodyEdit(request) || isIssueClose(request.args) || isIssueReopen(request.args) || isLabelAdd(request.args) || isLabelRemove(request.args) || isIssueAssign(request.args) || isIssueUnassign(request.args) || isFieldValueSet(request.args) || isIssueTypeSet(request.args)) {
      if (this.writeFailure !== undefined) {
        return this.writeFailure;
      }
      this.take(request);
      return { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' };
    }
    if (isLinkAdd(request.args)) {
      return this.writeFailure ?? this.link(request.args);
    }
    if (isPullStandRead(request.args)) {
      const repo = ghRepoOf(request.args);
      const repository = this.stands.get(`${repo}#${(request.args[9] ?? '').slice('number='.length)}`);
      return this.canned.get(repo) ?? (repository === undefined ? notVisible(repo) : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ data: { repository } }), stderr: '' });
    }
    if (isPullCompareRead(request.args)) {
      const [, repo = '', range = ''] = /^repos\/([^/]+\/[^/]+)\/compare\/(.+)$/u.exec(request.args[1] ?? '') ?? [];
      return this.canned.get(repo) ?? restAnswer(this.compares.get(`${repo} ${range}`));
    }
    if (isCommitRead(request.args)) {
      const [, repo = '', sha = ''] = /^repos\/([^/]+\/[^/]+)\/commits\/(.+)$/u.exec(request.args[1] ?? '') ?? [];
      return this.canned.get(repo) ?? restAnswer(this.commits.get(`${repo} ${sha}`));
    }
    if (isRunRerun(request.args) && this.rerunStartsAnyway) {
      const [, runId = ''] = /^repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/rerun-failed-jobs$/u.exec(request.args[1] ?? '') ?? [];
      const run = this.runs.get(Number(runId));
      if (run !== undefined) {
        this.runs.set(Number(runId), { ...run, status: 'queued', conclusion: null, run_attempt: Number(run['run_attempt']) + 1 });
      }
    }
    if (isPullApprove(request.args) || isPullEnqueue(request.args) || isPullMerge(request.args) || isRunRerun(request.args)) {
      return this.writeFailure ?? { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' };
    }
    if (isIssueTransfer(request.args)) {
      return this.writeFailure ?? this.transferAnswer(request.args);
    }
    if (isDiscussionCreate(request)) {
      return this.writeFailure ?? this.discussionAnswer(request);
    }
    if (isSubIssueRemove(request.args)) {
      return this.writeFailure ?? this.unlink(request.args);
    }
    const repo = ghRepoOf(request.args);
    const canned = this.canned.get(repo);
    if (canned !== undefined) {
      return canned;
    }
    const query = fieldOf(request.args, 'query');
    if (query === BRANCH_PULLS_QUERY) {
      return this.branchPullsRead(repo, request.args);
    }
    const pulled = query === PULL_REQUESTS_QUERY || query === OPEN_PULLS_QUERY;
    const pullFailure = pulled ? this.pullFailures.get(repo) : undefined;
    if (pullFailure !== undefined) {
      return pullFailure;
    }
    const issues = this.issues.get(repo);
    const pulls = this.pulls.get(repo);
    if (issues === undefined && pulls === undefined) {
      return notVisible(repo);
    }
    if (query === DISCUSSION_CATEGORIES_QUERY) {
      return this.discussionsRead(repo);
    }
    if (query === ISSUE_FIELDS_QUERY) {
      return this.fieldsRead(repo);
    }
    const since = Date.parse(fieldOf(request.args, 'since') ?? '');
    const list = LIST_QUERIES.find(({ text }) => text === query);
    const held =
      list?.state === 'open'
        ? (issues ?? []).filter((issue) => issue['state'] === 'OPEN')
        : list?.state === 'closed'
          ? (issues ?? []).filter((issue) => issue['state'] === 'CLOSED' && !(Date.parse(stringField(issue, 'updatedAt') ?? '') < since))
          : query === ISSUE_LINKS_QUERY
            ? (issues ?? [])
            : query === PULL_REQUESTS_QUERY
              ? (pulls ?? []).map(withoutPosts)
              : query === OPEN_PULLS_QUERY
                ? (pulls ?? []).filter((pull) => pull['state'] === 'OPEN')
                : undefined;
    if (held === undefined) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: the fake gh answers only the shipped queries\n' };
    }
    const offset = Number(fieldOf(request.args, 'after') ?? '0');
    const own = pulled ? PULL_PAGE_SIZE : (list?.size ?? ISSUE_PAGE_SIZE);
    const page = held.slice(offset, offset + Math.min(own, this.pageSize ?? own));
    const nodes = list === undefined ? page : eventsWithin(page, this.eventCap);
    const pageInfo = { hasNextPage: offset + nodes.length < held.length, endCursor: nodes.length === 0 ? null : String(offset + nodes.length) };
    const connection = pulled ? 'pullRequests' : 'issues';
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ data: { repository: { [connection]: { pageInfo, nodes } } } }), stderr: '' };
  }

  /**
   * A read of the pull requests branches head (T6932), from the pull requests `repo` holds: each variable's connection
   * lists those whose head is the branch it names, newest change first, as GitHub answers it; a failing pull request
   * query fails it too, and a repository holding no pull requests answers as one GitHub does not show.
   */
  private branchPullsRead(repo: string, args: readonly string[]): GhResult {
    const failure = this.pullFailures.get(repo);
    if (failure !== undefined) {
      return failure;
    }
    const pulls = this.pulls.get(repo);
    if (pulls === undefined) {
      return notVisible(repo);
    }
    const repository = Object.fromEntries(
      HEAD_VARIABLES.map((head) => {
        const headed = pulls.filter((pull) => pull['headRefName'] === fieldOf(args, head));
        return [head, { totalCount: headed.length, nodes: headed.map((pull) => ({ state: pull['state'], isCrossRepository: pull['isCrossRepository'] })) }];
      }),
    );
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ data: { repository } }), stderr: '' };
  }

  /**
   * A probe as `gh api -i` prints GitHub's answer: 304, gh exiting 1, when the tag sent is the current one, else 200
   * with the current tag; a repository it holds nothing for answers 404.
   */
  private probe(args: readonly string[]): GhResult {
    const target = (args[args.length - 1] ?? '').slice('repos/'.length);
    const path = WATCH_PATHS.find((probe) => target.endsWith(`/${probe}`)) ?? '';
    const repo = target.slice(0, target.length - path.length - 1);
    const failure = this.probeFailures.get(repo);
    if (failure !== undefined) {
      return failure;
    }
    if (!this.issues.has(repo)) {
      return { end: { kind: 'exited', code: 1 }, stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}', stderr: 'gh: Not Found (HTTP 404)\n' };
    }
    const tag = `W/"v${this.versions.get(`${repo} ${path}`) ?? 1}"`;
    if (args[3] === `If-None-Match: ${tag}`) {
      return { end: { kind: 'exited', code: 1 }, stdout: `HTTP/2.0 304 Not Modified\r\nEtag: ${tag.slice(2)}\r\n\r\n`, stderr: 'gh: HTTP 304\n' };
    }
    return { end: { kind: 'exited', code: 0 }, stdout: `HTTP/2.0 200 OK\r\nEtag: ${tag}\r\n\r\n[]`, stderr: '' };
  }

  /** A page of a mention list as the REST API answers it: what a test set for the repository, else the posts held, oldest change first. */
  private postRead(path: string): GhResult {
    const [, repo = '', list = '', since = '', page = '1'] = MENTION_PAGE.exec(path) ?? [];
    const canned = this.canned.get(repo) ?? this.postFailures.get(repo);
    if (canned !== undefined) {
      return canned;
    }
    const size = MENTION_PAGE_SIZE;
    const changed = (this.posts.get(`${repo} ${list}`) ?? [])
      .filter((post) => Date.parse(stringField(post, 'updated_at') ?? '') >= Date.parse(since))
      .sort((a, b) => Date.parse(stringField(a, 'updated_at') ?? '') - Date.parse(stringField(b, 'updated_at') ?? ''));
    const from = (Number(page) - 1) * size;
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(changed.slice(from, from + size)), stderr: '' };
  }

  /** A label read as GitHub answers it: what a test set for the repository, else the label when the repository has it, else Not Found. */
  private labelRead(path: string): GhResult {
    const [, owner = '', name = '', , label = ''] = path.split('/');
    const canned = this.canned.get(`${owner}/${name}`);
    if (canned !== undefined) {
      return canned;
    }
    if ((this.labels.get(`${owner}/${name}`) ?? []).includes(decodeURIComponent(label))) {
      return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ name: decodeURIComponent(label) }), stderr: '' };
    }
    return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' };
  }

  /** A label file read as GitHub answers it raw: what a test set for the repository, else the file it holds, else Not Found. */
  private labelFileRead(repo: string): GhResult {
    const canned = this.canned.get(repo);
    if (canned !== undefined) {
      return canned;
    }
    const text = this.labelFiles.get(repo);
    return text === undefined ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' } : { end: { kind: 'exited', code: 0 }, stdout: text, stderr: '' };
  }

  /** A label made as GitHub makes it: the repository has it from now on, and the answer is the new label. */
  private labelCreate(args: readonly string[]): GhResult {
    const repo = (args[1] ?? '').slice('repos/'.length, -'/labels'.length);
    const name = (args[5] ?? '').slice('name='.length);
    this.labels.set(repo, [...(this.labels.get(repo) ?? []), name]);
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ name }), stderr: '' };
  }

  /**
   * A repository read as GitHub answers it: what a test set for the repository, else the name it moved to, else its
   * own name when it holds issues or pull requests, else Not Found.
   */
  private repoRead(repo: string): GhResult {
    const canned = this.canned.get(repo);
    if (canned !== undefined) {
      return canned;
    }
    const name = this.moves.get(repo.toLowerCase()) ?? (this.issues.has(repo) || this.pulls.has(repo) ? repo : undefined);
    return name === undefined
      ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' }
      : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ node_id: repoNodeId(name), full_name: name, private: false }), stderr: '' };
  }

  /** The answer to an issue's move (gh.ts TRANSFER_MUTATION): its number there is its node id's number plus 100. */
  private transferAnswer(args: readonly string[]): GhResult {
    const number = Number(/^issue=I_kw(\d+)$/u.exec(args[5] ?? '')?.[1] ?? '0') + 100;
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ data: { transferIssue: { issue: { number } } } }), stderr: '' };
  }

  /** A user read as GitHub answers it: the user with its login as GitHub spells it, whatever case the path names. */
  private userRead(path: string): GhResult {
    if (this.userAnswer !== undefined) {
      return this.userAnswer;
    }
    const login = path.slice('users/'.length);
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ login: this.spellings.get(login.toLowerCase()) ?? login, type: 'User' }), stderr: '' };
  }

  /**
   * An assignee read as GitHub answers it: what a test set for the repository, else 204 unless the login may not be
   * assigned there or is not in the case GitHub spells it.
   */
  private assigneeRead(path: string): GhResult {
    const [, owner = '', name = '', , login = ''] = path.split('/');
    const canned = this.canned.get(`${owner}/${name}`);
    if (canned !== undefined) {
      return canned;
    }
    const spelled = this.spellings.get(login.toLowerCase()) ?? login;
    return spelled !== login || (this.unassignable.get(`${owner}/${name}`) ?? []).includes(login)
      ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' }
      : { end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' };
  }

  /**
   * A read of whether a login may be assigned to one item, as GitHub answers it: what a test set for the repository,
   * else as the repository-wide read, except that a login that took part in the item may be assigned to it.
   */
  private issueAssigneeRead(path: string): GhResult {
    const [, owner = '', name = '', , number = '', , login = ''] = path.split('/');
    const took = (this.participants.get(`${owner}/${name}#${number}`) ?? []).includes(login);
    return took && this.canned.get(`${owner}/${name}`) === undefined ? { end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' } : this.assigneeRead(`repos/${owner}/${name}/assignees/${login}`);
  }

  /**
   * An issue read as GitHub's REST API answers it: what a test set for the repository, else the issue's number and
   * its id, 1000 + the number, and the names of its labels, when the repository holds it, else Not Found.
   */
  /**
   * A read of one issue's new comments as GitHub's REST API answers it: the comments the issue holds posted at or
   * after the read's time, oldest first and at most one page, in REST's shape; Not Found for an issue it does not hold.
   */
  private commentsRead(args: readonly string[]): GhResult {
    const [, owner = '', name = '', , number = ''] = (args[1] ?? '').split('/');
    const canned = this.canned.get(`${owner}/${name}`);
    if (canned !== undefined) {
      return canned;
    }
    const issue = (this.issues.get(`${owner}/${name}`) ?? []).find((held) => String(held['number']) === number);
    if (issue === undefined) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' };
    }
    const since = Date.parse(fieldOf(args, 'since') ?? '');
    const comments = nodesOf(issue['comments'])
      .filter((comment) => Date.parse(stringField(comment, 'createdAt') ?? '') >= since)
      .sort((a, b) => Date.parse(stringField(a, 'createdAt') ?? '') - Date.parse(stringField(b, 'createdAt') ?? ''))
      .slice(0, COMMENTS_PAGE)
      .map(restCommentOfNode);
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(comments), stderr: '' };
  }

  /**
   * A search as GitHub's REST search answers it: HTTP 422 for a query naming neither `is:issue` nor `is:pr`, as GitHub
   * refuses one; none for `is:pr`, since what the fake holds are issues; else the held issues of the query's repository
   * whose title holds each of its quoted terms (case aside), each naming its repository, the other qualifiers ignored,
   * so a test of a search needs only the issues it holds.
   */
  private issueSearch(q: string): GhResult {
    const [scope = '', ...rest] = q.split(' ');
    const repo = scope.slice('repo:'.length);
    const canned = this.canned.get(repo);
    if (canned !== undefined) {
      return canned;
    }
    if (!rest.includes('is:issue') && !rest.includes('is:pr')) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: "gh: Query must include 'is:issue' or 'is:pull-request' (HTTP 422)\n" };
    }
    const terms = rest.filter((word) => !word.startsWith('is:')).map((term) => term.replaceAll('"', '').toLowerCase());
    const held = rest.includes('is:pr') ? [] : (this.issues.get(repo) ?? []);
    const items = held
      .filter((issue) => terms.every((term) => (stringField(issue, 'title') ?? '').toLowerCase().includes(term)))
      .map((issue) => ({ ...heldIssueRest(issue, Number(issue['number'])), repository_url: `https://api.github.com/repos/${repo}` }));
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ total_count: items.length, incomplete_results: false, items }), stderr: '' };
  }

  /**
   * One comment's read as GitHub's REST API answers it: what a test set for the repository, else the held comment's
   * id, text, author and the API link of its thread, else Not Found.
   */
  private postedCommentRead(path: string): GhResult {
    const [repo = '', id = ''] = postedCommentKey(path);
    const canned = this.canned.get(repo);
    if (canned !== undefined) {
      return canned;
    }
    const held = this.postedComments.get(`${repo} ${id}`);
    return held === undefined
      ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' }
      : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ id: Number(id), body: held.body, user: { login: held.author, type: 'User' }, issue_url: `https://api.github.com/repos/${repo}/issues/${held.issue}` }), stderr: '' };
  }

  /** One comment's edit as GitHub takes it: the held comment's text becomes the body sent on stdin; Not Found for one it does not hold. */
  private postedCommentEdit(request: GhRequest): GhResult {
    const [repo = '', id = ''] = postedCommentKey(request.args[1] ?? '');
    const key = `${repo} ${id}`;
    const held = this.postedComments.get(key);
    if (held === undefined) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' };
    }
    this.postedComments.set(key, { ...held, body: sentBody(request) ?? '' });
    return { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' };
  }

  /** One page of a repository's advisories in the state the path asks for, as GitHub's REST API lists them; what a test set first. */
  private advisoryList(path: string): GhResult {
    const [, repo = '', state = ''] = /^repos\/([^/]+\/[^/?]+)\/security-advisories\?state=([a-z]+)&/u.exec(path) ?? [];
    const listed = this.advisoryAt(repo).filter((advisory) => advisory.state === state);
    return this.canned.get(repo) ?? { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(listed.map(restAdvisory)), stderr: '' };
  }

  /** One advisory's collaborator edit as GitHub takes it: both lists become those sent on stdin; Not Found for one it does not hold. */
  private advisoryEdit(request: GhRequest): GhResult {
    const [, repo = '', id = ''] = /^repos\/([^/]+\/[^/]+)\/security-advisories\/(.+)$/u.exec(request.args[1] ?? '') ?? [];
    const held = this.advisoryAt(repo);
    const index = held.findIndex((advisory) => advisory.id === id);
    const sent: unknown = JSON.parse(request.input ?? '{}');
    const advisory = held[index];
    if (advisory === undefined || !isRecord(sent)) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' };
    }
    const edited: FakeAdvisory = { ...advisory, users: stringsOf(sent['collaborating_users']), teams: stringsOf(sent['collaborating_teams']) };
    held[index] = edited;
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(restAdvisory(edited)), stderr: '' };
  }

  /**
   * One report's accept as GitHub takes it: a report in triage becomes a draft; Not Found for one it does not hold, and
   * Unprocessable Entity for one in another state, as GitHub refuses a move it does not allow.
   */
  private advisoryAccept(path: string): GhResult {
    const [, repo = '', id = ''] = /^repos\/([^/]+\/[^/]+)\/security-advisories\/(.+)$/u.exec(path) ?? [];
    const held = this.advisoryAt(repo);
    const index = held.findIndex((advisory) => advisory.id === id);
    const advisory = held[index];
    if (advisory === undefined) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' };
    }
    if (advisory.state !== 'triage') {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Validation Failed (HTTP 422)\n' };
    }
    const accepted: FakeAdvisory = { ...advisory, state: 'draft' };
    held[index] = accepted;
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(restAdvisory(accepted)), stderr: '' };
  }

  /** An advisory's thread, or one comment of it by id, as GitHub's REST API answers; what a test set first, and Not Found for an advisory or comment it does not hold. */
  private advisoryThreadRead(path: string): GhResult {
    const [, repo = '', id = '', commentId] = /^repos\/([^/]+\/[^/]+)\/security-advisories\/([^/]+)\/comments(?:\/([0-9]+))?/u.exec(path) ?? [];
    const canned = this.canned.get(repo);
    if (canned !== undefined) {
      return canned;
    }
    const comments = this.advisoryThreadOf(repo, id).map((body, index) => ({ id: index + 1, body }));
    const answer = commentId === undefined ? comments : comments[Number(commentId) - 1];
    return answer === undefined || !this.advisoryAt(repo).some((advisory) => advisory.id === id)
      ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' }
      : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(answer), stderr: '' };
  }

  /** One comment posted in an advisory's thread as GitHub takes it, answered with its id and text; Not Found for an advisory it does not hold. */
  private advisoryComment(request: GhRequest): GhResult {
    const [, repo = '', id = ''] = /^repos\/([^/]+\/[^/]+)\/security-advisories\/([^/]+)\/comments$/u.exec(request.args[1] ?? '') ?? [];
    if (!this.advisoryAt(repo).some((advisory) => advisory.id === id)) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' };
    }
    const body = bodyFieldOf(request.input) ?? '';
    const texts = [...this.advisoryThreadOf(repo, id), body];
    this.advisoryThreads.set(`${repo} ${id}`, texts);
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ id: texts.length, body }), stderr: '' };
  }

  private advisoryAt(repo: string): FakeAdvisory[] {
    const held = this.advisories.get(repo) ?? [];
    this.advisories.set(repo, held);
    return held;
  }

  /** One page of the pull request's files, in REST's shape with a patch beside each name; Not Found for one it does not hold. */
  private filesRead(path: string): GhResult {
    const [, owner = '', name = '', , number = ''] = path.split('/');
    const canned = this.canned.get(`${owner}/${name}`);
    if (canned !== undefined) {
      return canned;
    }
    const files = this.files.get(`${owner}/${name}#${number}`);
    if (files === undefined) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' };
    }
    const page = files
      .slice(0, PULL_FILES_PAGE)
      .map((file) => (typeof file === 'string' ? { filename: file, status: 'modified', patch: '@@ -1 +1 @@' } : { filename: file.filename, previous_filename: file.from, status: 'renamed' }));
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(page), stderr: '' };
  }

  private issueRead(path: string): GhResult {
    const [, owner = '', name = '', , number = ''] = path.split('/');
    const canned = this.canned.get(`${owner}/${name}`);
    if (canned !== undefined) {
      return canned;
    }
    const held = (this.issues.get(`${owner}/${name}`) ?? []).find((issue) => String(issue['number']) === number);
    const key = `${owner}/${name}#${number}`;
    return held === undefined
      ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' }
      : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(heldIssueRest(held, Number(number), this.taken.get(key), this.pullReads.has(key))), stderr: '' };
  }

  /** A pull request's own read as GitHub's REST API answers it: the head, base and counts `holdsPullRead` set, else Not Found. */
  private pullRead(path: string): GhResult {
    const [, owner = '', name = '', , number = ''] = path.split('/');
    const canned = this.canned.get(`${owner}/${name}`);
    if (canned !== undefined) {
      return canned;
    }
    const mark = this.pullReads.get(`${owner}/${name}#${number}`);
    return mark === undefined
      ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' }
      : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ number: Number(number), head: { sha: mark.head }, base: { ref: mark.base }, commits: mark.commits, review_comments: mark.reviewComments }), stderr: '' };
  }

  /**
   * Keeps what an issue write GitHub took did to its thread (a comment, the body sent on stdin, a close or reopen,
   * labels, assignees), so a later REST read shows it; a field or type write leaves the thread as it was.
   */
  private take(request: GhRequest): void {
    const { args } = request;
    const [, owner = '', name = '', , number = '', , label] = (args[1] ?? '').split('/');
    const key = `${owner}/${name}#${number}`;
    const held = (this.issues.get(`${owner}/${name}`) ?? []).find((issue) => String(issue['number']) === number);
    if (held === undefined) {
      return;
    }
    const before = this.taken.get(key) ?? { posted: 0 };
    const labels = before.labels ?? heldNames(held, 'labels', 'name');
    const assignees = before.assignees ?? heldNames(held, 'assignees', 'login');
    const values = (field: string): string[] => args.flatMap((arg, at) => (args[at - 1] === RAW_FIELD && arg.startsWith(`${field}=`) ? [arg.slice(field.length + 1)] : []));
    const change: Took | undefined = isIssueComment(request)
      ? { ...before, posted: before.posted + 1 }
      : isIssueBodyEdit(request)
        ? { ...before, body: sentBody(request) ?? '' }
        : isIssueClose(args)
          ? { ...before, state: 'closed' }
          : isIssueReopen(args)
            ? { ...before, state: 'open' }
            : isLabelAdd(args)
              ? { ...before, labels: values('labels[]').reduce(withName, labels) }
              : isLabelRemove(args)
                ? { ...before, labels: withoutName(labels, decodeURIComponent(label ?? '')) }
                : isIssueAssign(args)
                  ? { ...before, assignees: values('assignees[]').reduce(withName, assignees) }
                  : isIssueUnassign(args)
                    ? { ...before, assignees: values('assignees[]').reduce(withoutName, assignees) }
                    : undefined;
    if (change !== undefined) {
      this.taken.set(key, change);
    }
  }

  /**
   * An issue create as GitHub's REST API answers it: the new issue, numbered after the last one the repository
   * holds, is added to it open, so a later sync reads it back.
   */
  private create(request: GhRequest): GhResult {
    const repo = (request.args[1] ?? '').slice('repos/'.length, -'/issues'.length);
    const failure = this.createFailures.get(repo);
    if (failure !== undefined) {
      return failure;
    }
    const held = this.issues.get(repo) ?? [];
    const number = Math.max(0, ...held.map((issue) => (typeof issue['number'] === 'number' ? issue['number'] : 0))) + 1;
    const fields = issueCreateFields(request.input);
    this.issues.set(repo, [...held, ghIssue(repo, number, { title: fields?.title ?? '', body: fields?.body ?? '', labels: [...(fields?.labels ?? [])] })]);
    return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ number, html_url: `https://github.com/${repo}/issues/${number}` }), stderr: '' };
  }

  /**
   * A link write as GitHub's REST API answers it: the issue the id names, in any repository held, goes under the
   * issue of the path as its sub-issue, or onto its blockers, so a later links read sees it; LINK_REFUSED for an id
   * it does not hold, a sub-issue that has a parent already, or a link it has already; LINK_CYCLE for a blocker
   * already blocked, directly or through others, by the issue of the path.
   */
  private link(args: readonly string[]): GhResult {
    const match = LINK_WRITE.exec(args[1] ?? '');
    const id = (args[5] ?? '').split('=')[1] ?? '';
    const at = { repo: match?.[1] ?? '', number: Number(match?.[2]) };
    const named = [...this.issues].flatMap(([holder, issues]) => issues.filter((issue) => issue['fullDatabaseId'] === id).map((issue) => ({ holder, issue })));
    const other = named[0];
    if (other === undefined || !this.holdsIssue(at)) {
      return LINK_REFUSED;
    }
    const otherAt = { repo: other.holder, number: Number(other.issue['number']) };
    if (match?.[3] === 'sub_issues') {
      return other.issue['parent'] !== null ? LINK_REFUSED : this.change(otherAt, (issue) => ({ ...issue, parent: issueNode(at) }));
    }
    if (this.blockedThrough(otherAt, at, new Set())) {
      return LINK_CYCLE;
    }
    return this.change(at, (issue) => {
      const blockers = nodesOf(issue['blockedBy']);
      return blockers.some((node) => issueNodeIs(node, otherAt)) ? undefined : { ...issue, blockedBy: { nodes: [...blockers, issueNode(otherAt)] } };
    });
  }

  /** Whether the held issue `at` is blocked by `by`, directly or through the blockers of its blockers. */
  private blockedThrough(at: IssueAt, by: IssueAt, seen: Set<string>): boolean {
    const key = `${at.repo}#${at.number}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    const issue = (this.issues.get(at.repo) ?? []).find((item) => item['number'] === at.number);
    const blockers = issue === undefined ? [] : nodesOf(issue['blockedBy']);
    return blockers.some((node) => {
      const repository = recordField(node, 'repository');
      const next = { repo: typeof repository?.['nameWithOwner'] === 'string' ? repository['nameWithOwner'] : '', number: Number(node['number']) };
      return issueNodeIs(node, by) || this.blockedThrough(next, by, seen);
    });
  }

  /** A sub-issue removal as GitHub answers it: the issue the id names leaves the parent of the path; LINK_REFUSED when it is not under it. */
  private unlink(args: readonly string[]): GhResult {
    const match = SUB_ISSUE_REMOVE.exec(args[1] ?? '');
    const id = (args[5] ?? '').split('=')[1] ?? '';
    const parent = { repo: match?.[1] ?? '', number: Number(match?.[2]) };
    const named = [...this.issues].flatMap(([holder, issues]) => issues.filter((issue) => issue['fullDatabaseId'] === id).map((issue) => ({ holder, issue })));
    const child = named[0];
    const under = recordField(child?.issue ?? {}, 'parent');
    if (child === undefined || under === undefined || !issueNodeIs(under, parent)) {
      return LINK_REFUSED;
    }
    return this.change({ repo: child.holder, number: Number(child.issue['number']) }, (issue) => ({ ...issue, parent: null }));
  }

  private holdsIssue(at: IssueAt): boolean {
    return (this.issues.get(at.repo) ?? []).some((issue) => issue['number'] === at.number);
  }

  /** Replaces the held issue `at` by what `edit` makes of it; LINK_REFUSED when `edit` gives nothing, a link already there. */
  private change(at: IssueAt, edit: (issue: JsonRecord) => JsonRecord | undefined): GhResult {
    const held = this.issues.get(at.repo) ?? [];
    const issue = held.find((item) => item['number'] === at.number);
    const changed = issue === undefined ? undefined : edit(issue);
    if (changed === undefined) {
      return LINK_REFUSED;
    }
    this.issues.set(at.repo, held.map((item) => (item === issue ? changed : item)));
    return { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' };
  }
}

/** GitHub's answer to a link write it refuses: an id it does not hold, a second parent, a link it has already. */
const LINK_REFUSED: GhResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Validation Failed (HTTP 422)\n' };

/** GitHub's answer to a blocker that would close a loop of blockers, as gh prints it. */
const LINK_CYCLE: GhResult = {
  end: { kind: 'exited', code: 1 },
  stdout: '',
  stderr: 'gh: This dependency would create a cycle where the target is already blocked by the source (HTTP 422)\n',
};

function issueNodeIs(node: JsonRecord, at: IssueAt): boolean {
  const repository = recordField(node, 'repository');
  return node['number'] === at.number && repository !== undefined && repository['nameWithOwner'] === at.repo;
}

/** The issue path of a link write, the endpoint, and its typed id field. */
const LINK_WRITE = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/(sub_issues|dependencies\/blocked_by)$/;

/** The parent path of a sub-issue removal. */
const SUB_ISSUE_REMOVE = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/sub_issue$/;

/** A comment node of the issue queries' shape, as GitHub's REST API spells it. */
/** The strings of a list sent in a request's body; none for anything else. */
function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** The repository and comment id of `repos/<owner>/<name>/issues/comments/<id>`, as `[repo, id]`. */
function postedCommentKey(path: string): readonly [string, string] {
  const [, owner = '', name = '', , , id = ''] = path.split('/');
  return [`${owner}/${name}`, id];
}

function restCommentOfNode(comment: JsonRecord): JsonRecord {
  const author = recordField(comment, 'author');
  return {
    created_at: comment['createdAt'] ?? null,
    author_association: comment['authorAssociation'] ?? null,
    user: author === undefined ? null : { login: author['login'] ?? null, type: author['__typename'] ?? null },
    body: comment['body'] ?? '',
  };
}
