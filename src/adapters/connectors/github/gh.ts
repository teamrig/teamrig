import {
  areaLabelSpec,
  isLogin,
  isRecord,
  LABEL_FILE,
  labelRefusal,
  MANAGED_LABEL_SPECS,
  MENTION_PAGE_SIZE,
  MENTION_PAGES_MAX,
  parseLabelFile,
  SEARCH_PAGE,
  type CloseReason,
  type Env,
  type IssueQuery,
  type JsonRecord,
  type LabelSpec,
  type ProgramRunner,
  type ShellEnd,
} from '../../../plugin-api/index.ts';
import { QUERY_VARIABLES, RAW_FIELD } from './queries.ts';

/** The program the GitHub CLI is run as. */
export const GH_PROGRAM = 'gh';

/**
 * The kinds of `gh` command line teamrig runs: a page of a shipped query (the issue import, the links read and the
 * pull request monitor, which never write to GitHub), the creation of one issue (issue migrate, which opens an issue for a team task), one
 * comment on, the close or the reopen of one issue or pull request (issue reply, issue close, a close with or without
 * its reason, and issue reopen), its body replaced (issue edit), its labels: the read of one label of a repository, labels added to one
 * issue, one label taken off it (issue label), the read of one issue, for the id a duplicate close names (issue close
 * --duplicate-of), the read of one pull request (the stale-write check's mark of what a session read), logins added to one issue's assignees, the read of one user, for the case GitHub spells its login
 * in, the read of whether one login may be assigned (the status push) or assigned to one issue (issue assign, which
 * also reads the issue for its labels), one login taken off one issue's
 * assignees (a claim the sync made that ran out), the creation of one of the labels teamrig makes (the status push
 * and issue label), one sub-issue or blocked-by link added (issue links), one sub-issue taken off its parent (issue
 * links, for a link an ordering edge made, T3155), and `issue watch`'s two probes, conditional reads that tell whether a repository changed (isWatchProbe), the read of one failed Actions job's log
 * (the pull request monitor names its failed step), the reads of a repository's comments, review comments, issue
 * and pull request bodies changed since a time and of one pull request's reviews (the mention scan), the read of one
 * page of a pull request's changed files (issue intake, which keeps their paths), and `pr approve` and `pr merge`'s
 * lines (T4817): one pull request's stand read, its APPROVE review pinned to a full head sha with a fixed body, and
 * its landing pinned to that sha, by enqueue where the repository has a merge queue, else a rebase merge, and one
 * issue's move to another repository of the same owner by its node id (issue transfer, isIssueTransfer). The runner
 * refuses any other command line before it starts: no title or state edit besides the close and the bare reopen,
 * removal of more than one assignee at once, label create but teamrig's own, label edit or delete, blocker removal,
 * sub-issue reorder, a merge not pinned to a head, a review other than that approval, branch delete, run rerun or
 * cancel, or log download. It also reads a repository's open security advisories, sets who collaborates on one
 * (`github advisory collaborators`, T7373) and accepts a report in triage as a draft (`github advisory accept`,
 * T7616), never an advisory's text, severity or credits, nor any other state. It opens one discussion
 * (`github discussion create`, isDiscussionCreate), never a comment, edit, answer or delete on one.
 *
 * isIssueQuery is true for `gh api graphql -f query=<a text of queries.ts> -f <variable>=<value> ...` and nothing more: the query
 * word for word, each variable one it declares and given once, every field raw (`-f`). Any other flag (`-F`,
 * `--paginate`, `-X`, `--input`, `--hostname`) is refused, so the run cannot read a file or send another request.
 */
export function isIssueQuery(args: readonly string[]): boolean {
  if (args[0] !== 'api' || args[1] !== 'graphql') {
    return false;
  }
  const pairs = rawPairs(args.slice(2));
  const keys = pairs?.map(([key]) => key) ?? [];
  if (pairs === null || new Set(keys).size !== keys.length) {
    return false;
  }
  const query = new Map(pairs).get('query');
  const variables = query === undefined ? undefined : QUERY_VARIABLES.get(query);
  return variables !== undefined && keys.every((key) => key === 'query' || variables.has(key));
}

/**
 * A repository as GitHub names it, `owner/name`: an owner of letters, digits and `-`, a name of those and `.`
 * and `_` but never `.` or `..` alone, so the path can step to no other API.
 */
const REPO_NAME = /^[A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

/** Whether `name` is a repository name, `owner/name`, of the shape the runner takes in a path. */
export function isRepoName(name: string): boolean {
  return REPO_NAME.test(name);
}

/** The field gh sends as one item of the issue's label list. */
const LABEL_FIELD = 'labels[]';

/** The field gh sends as one item of the issue's assignee list. */
const ASSIGNEE_FIELD = 'assignees[]';

/**
 * One gh run: its arguments, and the text gh reads on its standard input when the run sends a request body there. An
 * issue's text goes on stdin, never in an argument: Windows caps a whole command line at 32,767 characters, so a body
 * past that failed to start (spawn ENAMETOOLONG, T5636), and stdin has no such cap on any OS.
 */
export interface GhCall {
  readonly args: readonly string[];
  /** The request body as JSON, read by `--input -`; a run without it gets no stdin. */
  readonly input?: string;
}

/** The flags that make `gh api` send its standard input as the request body, and no field of the command line. */
const STDIN_BODY = ['--input', '-'] as const;

/** The fields a request body sent on stdin holds, parsed; undefined when it is not JSON naming exactly `keys`. */
function bodyFields(input: string | undefined, keys: readonly string[]): JsonRecord | undefined {
  if (input === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return undefined;
  }
  return exactRecord(parsed, keys);
}

/** `value` when it is a record naming exactly `keys`, else undefined. */
function exactRecord(value: unknown, keys: readonly string[]): JsonRecord | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key)) ? value : undefined;
}

/** Whether `value` is a list of strings alone. */
function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The fields of an issue create's request body, in the shape issueCreateCall sends them. */
export interface IssueCreateFields {
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
}

/** One issue to create: its repository (`owner/name`) and the fields sent, its texts already opened by the host. */
export interface IssueCreate extends IssueCreateFields {
  readonly repo: string;
}

/** The fields an issue create's stdin holds, when it holds exactly a title, a body and a list of labels; else undefined. */
export function issueCreateFields(input: string | undefined): IssueCreateFields | undefined {
  const fields = bodyFields(input, ['title', 'body', 'labels']);
  const title = fields?.['title'];
  const body = fields?.['body'];
  const labels = fields?.['labels'];
  return typeof title === 'string' && typeof body === 'string' && isStringList(labels) ? { title, body, labels } : undefined;
}

/** The text of a comment's or a body edit's stdin, when it holds exactly a body; else undefined. */
export function bodyFieldOf(input: string | undefined): string | undefined {
  const body = bodyFields(input, ['body'])?.['body'];
  return typeof body === 'string' ? body : undefined;
}

/** The run that opens one issue: the REST create, its title, body and labels a JSON body on stdin, so each stays text of any length. */
export function issueCreateCall(draft: IssueCreate): GhCall {
  const fields: IssueCreateFields = { title: draft.title, body: draft.body, labels: draft.labels };
  return { args: ['api', `repos/${draft.repo}/issues`, '-X', 'POST', ...STDIN_BODY], input: JSON.stringify(fields) };
}

/**
 * True for `gh api repos/<owner>/<name>/issues -X POST --input -` with a stdin of JSON holding a string title, a
 * string body and a list of string labels, and nothing more: one issue created. A path past `issues` (an issue
 * number, comments, labels), another method, flag or field, `--input` naming a file, or any other key in the body is
 * refused, so the run can create one issue and change nothing else.
 */
export function isIssueCreate(call: GhCall): boolean {
  const path = call.args[1] ?? '';
  const repo = path.startsWith('repos/') && path.endsWith('/issues') ? path.slice('repos/'.length, -'/issues'.length) : '';
  return REPO_NAME.test(repo) && sameArgs(call.args, ['api', path, '-X', 'POST', ...STDIN_BODY]) && issueCreateFields(call.input) !== undefined;
}

/** One issue or pull request of a repository (`owner/name`): GitHub numbers both in one sequence, and its issues API reaches either. */
export interface IssueNumber {
  readonly repo: string;
  readonly number: number;
}

/** The run that posts one comment on an issue or pull request, its body a JSON body on stdin so it stays text of any length. */
export function issueCommentCall(target: IssueNumber, body: string): GhCall {
  return { args: ['api', `repos/${target.repo}/issues/${target.number}/comments`, '-X', 'POST', ...STDIN_BODY], input: JSON.stringify({ body }) };
}

/** GitHub's word for each close reason, as its REST API takes it in `state_reason`. */
const GITHUB_CLOSE_REASON: Readonly<Record<CloseReason, string>> = { completed: 'completed', 'not-planned': 'not_planned', duplicate: 'duplicate' };

/** The `state_reason` values a close may send: never `reopened`, which is not a close. */
const CLOSE_REASON_VALUES: ReadonlySet<string> = new Set(Object.values(GITHUB_CLOSE_REASON));

/**
 * gh's flag for a typed field: GitHub takes a duplicate's or a link's issue id only as a number, not as the string
 * `-f` sends. gh reads a `-F` value starting with `@` from a file, so the close and isLinkAdd take digits alone there:
 * the value can only be the integer GitHub asks for.
 */
const TYPED_FIELD = '-F';

/** The field naming the issue a duplicate close duplicates, by its id (not its number). */
const DUPLICATE_FIELD = 'duplicate_issue_id';

/** `duplicate_issue_id=<id>`: a positive id of digits only, so no `@file` or other gh value form can ride on it. */
const DUPLICATE_PAIR = new RegExp(`^${DUPLICATE_FIELD}=[1-9][0-9]{0,15}$`, 'u');

/**
 * The command line that closes one issue or pull request, with the reason when one is given: the issues API closes a
 * pull request too, and GitHub keeps a reason only for an issue. A duplicate close names the issue it duplicates by
 * `duplicateId`, GitHub's id of it, which GitHub shows as the duplicate link; any other reason ignores it.
 */
export function issueCloseArgs(target: IssueNumber, reason?: CloseReason, duplicateId?: number): string[] {
  const why = reason === undefined ? [] : [RAW_FIELD, `state_reason=${GITHUB_CLOSE_REASON[reason]}`];
  const of = reason === 'duplicate' && duplicateId !== undefined ? [TYPED_FIELD, `${DUPLICATE_FIELD}=${duplicateId}`] : [];
  return ['api', `repos/${target.repo}/issues/${target.number}`, '-X', 'PATCH', RAW_FIELD, 'state=closed', ...why, ...of];
}

/**
 * The command line that reopens one closed issue or pull request: the issues API reopens a pull request too, and
 * GitHub sets the reason `reopened` itself, so no other field is sent.
 */
export function issueReopenArgs(target: IssueNumber): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}`, '-X', 'PATCH', RAW_FIELD, 'state=open'];
}

/** The command line that reads one issue or pull request, for its id or its labels. */
export function issueReadArgs(target: IssueNumber): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}`, '-X', 'GET'];
}

/**
 * The command line that reads one pull request's own fields, which the issue read lacks: its head commit, its base,
 * its commit and review comment counts (the stale-write mark, T3211).
 */
export function pullReadArgs(target: IssueNumber): string[] {
  return ['api', `repos/${target.repo}/pulls/${target.number}`, '-X', 'GET'];
}

/** `repos/<owner>/<name>/pulls/<number>`. */
const PULL_PATH = /^repos\/([^/]+\/[^/]+)\/pulls\/[1-9][0-9]{0,9}$/;

/**
 * True for `gh api repos/<owner>/<name>/pulls/<number> -X GET` and nothing more: the read of one pull request. A
 * field (which gh would send as a query, or turn the call into a write) is refused.
 */
export function isPullRead(args: readonly string[]): boolean {
  const repo = PULL_PATH.exec(args[1] ?? '')?.[1];
  return args.length === 4 && args[0] === 'api' && repo !== undefined && REPO_NAME.test(repo) && args[2] === '-X' && args[3] === 'GET';
}

/** The comments one read of an issue's comments gives at most, oldest first: the first claim among them wins. */
export const COMMENTS_PAGE = 30;

/**
 * The command line that reads the comments of one issue updated at or after `since` (an ISO time), oldest first, at
 * most COMMENTS_PAGE. The claim pass matches each text and drops it; `issue show --comments` reads from the first
 * comment on and keeps each text held as outside text (host.ts).
 */
export function commentsReadArgs(target: IssueNumber, since: string): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}/comments`, '-X', 'GET', RAW_FIELD, `since=${since}`, RAW_FIELD, `per_page=${COMMENTS_PAGE}`];
}

/** The changed files one read of a pull request gives at most: issue intake routes by the paths of this one page. */
export const PULL_FILES_PAGE = 100;

/** The command line that reads the first page of one pull request's changed files, for their paths. */
export function pullFilesArgs(target: IssueNumber): string[] {
  return ['api', `repos/${target.repo}/pulls/${target.number}/files`, '-X', 'GET', RAW_FIELD, `per_page=${PULL_FILES_PAGE}`];
}

/** `repos/<owner>/<name>/pulls/<number>/files`. */
const PULL_FILES_PATH = /^repos\/([^/]+\/[^/]+)\/pulls\/[1-9][0-9]{0,9}\/files$/;

/**
 * True for `gh api repos/<owner>/<name>/pulls/<number>/files -X GET -f per_page=100` and nothing more: one page of
 * one pull request's changed files. Another field, page, page size, method or `--paginate` is refused, so the read
 * stays one bounded page and writes nothing.
 */
export function isPullFilesRead(args: readonly string[]): boolean {
  const match = PULL_FILES_PATH.exec(args[1] ?? '');
  const [page, ...rest] = rawPairs(args.slice(4)) ?? [];
  return (
    args[0] === 'api' &&
    match !== null &&
    REPO_NAME.test(match[1] ?? '') &&
    args[2] === '-X' &&
    args[3] === 'GET' &&
    page?.[0] === 'per_page' &&
    page[1] === String(PULL_FILES_PAGE) &&
    rest.length === 0
  );
}

/** A UTC time as Date.toISOString writes it. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The run that replaces the body of one issue or pull request, the body a JSON body on stdin so it stays text of any length. */
export function issueBodyCall(target: IssueNumber, body: string): GhCall {
  return { args: ['api', `repos/${target.repo}/issues/${target.number}`, '-X', 'PATCH', ...STDIN_BODY], input: JSON.stringify({ body }) };
}

/** The command line that adds `labels` to one issue or pull request, each a raw item of the label list. */
export function issueLabelAddArgs(target: IssueNumber, labels: readonly string[]): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}/labels`, '-X', 'POST', ...labels.flatMap((label) => [RAW_FIELD, `${LABEL_FIELD}=${label}`])];
}

/** The command line that takes `label` off one issue or pull request: the name goes in the path, encoded. */
export function issueLabelRemoveArgs(target: IssueNumber, label: string): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}/labels/${encodeURIComponent(label)}`, '-X', 'DELETE'];
}

/** The command line that adds `logins` to the assignees of one issue or pull request; those already on it stay. */
export function issueAssignArgs(target: IssueNumber, logins: readonly string[]): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}/assignees`, '-X', 'POST', ...logins.flatMap((login) => [RAW_FIELD, `${ASSIGNEE_FIELD}=${login}`])];
}

/** The command line that takes one `login` off the assignees of one issue or pull request; any others stay. */
export function issueUnassignArgs(target: IssueNumber, login: string): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}/assignees`, '-X', 'DELETE', RAW_FIELD, `${ASSIGNEE_FIELD}=${login}`];
}

/** The command line that reads whether `login` may be assigned in `repo`, which fails when it may not. */
export function assigneeReadArgs(repo: string, login: string): string[] {
  return ['api', `repos/${repo}/assignees/${login}`];
}

/**
 * The command line that reads whether `login` may be assigned to one issue or pull request, which fails when it may
 * not: GitHub takes one with access to the repository, and also one who took part in that item (issue assign).
 */
export function issueAssigneeReadArgs(target: IssueNumber, login: string): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}/assignees/${login}`];
}

/** The command line that reads one GitHub user, whose `login` is spelled in the case GitHub keeps; it fails when there is no such user. */
export function userReadArgs(login: string): string[] {
  return ['api', `users/${login}`];
}

/**
 * The command line that reads the user the token belongs to, the login the sync runs as: the status push assigns it
 * an issue whose session maps to no login (T4581). Only its `login` is read from the answer.
 */
export function viewerReadArgs(): string[] {
  return ['api', 'user'];
}

/** The command line that reads one repository, which GitHub answers under its name now when it was renamed or moved. */
export function repoReadArgs(repo: string): string[] {
  return ['api', `repos/${repo}`];
}

/** The command line that makes `label` in `repo`: its name, colour and description, each a raw field. */
export function labelCreateArgs(repo: string, label: LabelSpec): string[] {
  return ['api', `repos/${repo}/labels`, '-X', 'POST', '-f', `name=${label.name}`, '-f', `color=${label.color}`, '-f', `description=${label.description}`];
}

/** The command line that reads one label of a repository, which fails when the repository has no such label. */
export function labelReadArgs(repo: string, label: string): string[] {
  return ['api', `repos/${repo}/labels/${encodeURIComponent(label)}`];
}

/**
 * The characters encodeURIComponent leaves in a path segment, and its %XX escapes, so a `/`, `?` or `#` in a label
 * name stays inside the one segment.
 */
const LABEL_SEGMENT = /^(?:[A-Za-z0-9_.!~*'()-]|%[0-9A-F]{2})+$/;

/**
 * Whether `segment` is exactly what encodeURIComponent writes for a label name other than `.` or `..`, which would
 * step up the path. The shape alone would take an escape the encoder never writes, such as `%2E%2E`, which a server
 * may decode to `..`; requiring the encoder's one spelling closes that.
 */
function isLabelSegment(segment: string): boolean {
  if (!LABEL_SEGMENT.test(segment)) {
    return false;
  }
  let name: string;
  try {
    name = decodeURIComponent(segment);
  } catch {
    return false;
  }
  return name !== '.' && name !== '..' && encodeURIComponent(name) === segment;
}

/** `repos/<owner>/<name>/issues/<number>`, then `/comments`, `/labels`, `/labels/<label>`, `/assignees` or nothing. */
const ISSUE_PATH = /^repos\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]{0,9})(\/comments|\/labels|\/labels\/[^/]+|\/assignees)?$/;

/** What follows the issue in its path: its comments, its labels, one label of it, its assignees, or nothing (the issue itself). */
type IssuePart = 'comments' | 'labels' | 'label' | 'assignees' | 'issue';

/** The parts a path names by a fixed tail. */
const LIST_PARTS: ReadonlyMap<string, IssuePart> = new Map([
  ['/comments', 'comments'],
  ['/labels', 'labels'],
  ['/assignees', 'assignees'],
]);

/** The method of `gh api <path> -X <method>`, and the part of the issue the path names, when it is one issue's; else undefined. */
function issueCall(args: readonly string[]): { readonly method: string; readonly part: IssuePart } | undefined {
  const match = ISSUE_PATH.exec(args[1] ?? '');
  const repo = match?.[1];
  const method = args[3];
  if (args[0] !== 'api' || match === null || repo === undefined || !REPO_NAME.test(repo) || args[2] !== '-X' || method === undefined) {
    return undefined;
  }
  const tail = match[3];
  if (tail === undefined) {
    return { method, part: 'issue' };
  }
  const part = LIST_PARTS.get(tail);
  if (part !== undefined) {
    return { method, part };
  }
  return isLabelSegment(tail.slice('/labels/'.length)) ? { method, part: 'label' } : undefined;
}

/** Whether `call` is `gh api <one issue's path> -X <method> --input -` with a stdin of JSON holding exactly a string body. */
function isBodyWrite(call: GhCall, method: string, part: IssuePart): boolean {
  const target = issueCall(call.args);
  return target?.method === method && target.part === part && sameArgs(call.args.slice(4), STDIN_BODY) && bodyFieldOf(call.input) !== undefined;
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/comments -X POST --input -` with a stdin of JSON holding a
 * string body and nothing more: one comment. Another path, method, flag or field, `--input` naming a file, or any
 * other key in the body is refused, so the run edits, labels or assigns nothing.
 */
export function isIssueComment(call: GhCall): boolean {
  return isBodyWrite(call, 'POST', 'comments');
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number> -X PATCH -f state=closed [-f state_reason=<reason>]`, a
 * duplicate close also with `-F duplicate_issue_id=<digits>` last, and nothing more: the close of one issue or pull
 * request, with completed, not_planned or duplicate as its reason. Any other field (a title, a body, labels, a reopen),
 * or the duplicate's id with another reason, is refused.
 */
export function isIssueClose(args: readonly string[]): boolean {
  const call = issueCall(args);
  const fields = args.slice(4);
  const typed = fields.at(-2) === TYPED_FIELD ? fields.slice(-2) : [];
  const [state, reason, ...rest] = rawPairs(fields.slice(0, fields.length - typed.length)) ?? [];
  const closes = state?.[0] === 'state' && state[1] === 'closed';
  const why = reason === undefined || (reason[0] === 'state_reason' && CLOSE_REASON_VALUES.has(reason[1]));
  const of = typed.length === 0 || (reason?.[1] === GITHUB_CLOSE_REASON.duplicate && DUPLICATE_PAIR.test(typed[1] ?? ''));
  return call?.method === 'PATCH' && call.part === 'issue' && closes && why && of && rest.length === 0;
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number> -X PATCH -f state=open` and nothing more: the reopen of one
 * issue or pull request. Any other field (a reason, a title, a body, labels) is refused.
 */
export function isIssueReopen(args: readonly string[]): boolean {
  const call = issueCall(args);
  const pairs = rawPairs(args.slice(4));
  return call?.method === 'PATCH' && call.part === 'issue' && pairs?.length === 1 && pairs[0]?.[0] === 'state' && pairs[0][1] === 'open';
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number> -X GET` and nothing more: the read of one issue. A field
 * (which gh would send as a query, or turn the call into a write) is refused.
 */
export function isIssueRead(args: readonly string[]): boolean {
  const call = issueCall(args);
  return call?.method === 'GET' && call.part === 'issue' && args.length === 4;
}

/** The search API a search of one repository's issues and pull requests reads. */
const SEARCH_PATH = 'search/issues';

/** The qualifier that keeps a search to one repository, which the query always starts with. */
const REPO_QUALIFIER = 'repo:';

/**
 * A qualifier that would reach past the one repository: another `repo:`, an `org:`, `user:` or `owner:`, anywhere in
 * the words. A search holding one is refused unsent, by the host and again by isIssueSearch.
 */
const SCOPE_QUALIFIER = /(?:^|[^A-Za-z0-9_])(?:repo|org|user|owner):/i;

/** Whether `words` hold a qualifier that would widen a search past its repository (SCOPE_QUALIFIER). */
export function widensSearch(words: string): boolean {
  return SCOPE_QUALIFIER.test(words);
}

/**
 * The kind one GitHub search reads: GitHub's REST search refuses a query naming neither `is:issue` nor `is:pr` (HTTP
 * 422), so a query of both kinds is two searches (host.ts search).
 */
export type SearchKind = Exclude<IssueQuery['kind'], 'all'>;

/** The qualifiers a search's kind and state add after its words. */
const KIND_QUALIFIER: Readonly<Record<SearchKind, string>> = { issue: ' is:issue', pull: ' is:pr' };
const STATE_QUALIFIER: Readonly<Record<IssueQuery['state'], string>> = { open: ' is:open', closed: ' is:closed', all: '' };

/**
 * The words of a search as GitHub terms, each in double quotes so GitHub matches it as text and never reads it as its
 * own syntax (`is:`, `label:`, `author:`, `OR`, `NOT`, a leading `-`), as the port promises (IssueQuery.words). GitHub
 * has no escape inside quotes, so a word's own double quotes are dropped; a word left empty goes. Empty when the words
 * hold nothing else.
 */
export function searchTerms(words: string): string {
  return words
    .split(/\s+/u)
    .map((word) => word.replaceAll('"', ''))
    .filter((word) => word !== '')
    .map((word) => `"${word}"`)
    .join(' ');
}

/** What follows the repository in a search's query: quoted terms (searchTerms), then its kind and maybe its state. */
const SEARCH_TAIL = /^"[^"\s]+"(?: "[^"\s]+")* is:(?:issue|pr)(?: is:(?:open|closed))?$/u;

/** The command line of one search of `repo`: its words as quoted terms (searchTerms), sent raw, and one page. */
export function issueSearchArgs(repo: string, query: Omit<IssueQuery, 'kind'> & { readonly kind: SearchKind }): string[] {
  const q = `${REPO_QUALIFIER}${repo} ${searchTerms(query.words)}${KIND_QUALIFIER[query.kind]}${STATE_QUALIFIER[query.state]}`;
  return ['api', SEARCH_PATH, '-X', 'GET', RAW_FIELD, `q=${q}`, RAW_FIELD, `per_page=${SEARCH_PAGE}`];
}

/**
 * True for `gh api search/issues -X GET -f q=repo:<owner>/<name> "<term>"... is:issue|is:pr[ is:open|is:closed] -f
 * per_page=30` and nothing more: one page of one kind of one repository's search, its words quoted terms
 * (SEARCH_TAIL). A query that does not start with the repository, holds an unquoted word or one naming another
 * repository, an owner or a user (SCOPE_QUALIFIER), another page size, field, `--paginate` or method is refused, so a
 * search reads one page of the repository the access was picked for and nothing else.
 */
export function isIssueSearch(args: readonly string[]): boolean {
  const [query, page, ...rest] = rawPairs(args.slice(4)) ?? [];
  if (args[0] !== 'api' || args[1] !== SEARCH_PATH || args[2] !== '-X' || args[3] !== 'GET' || query?.[0] !== 'q' || page?.[0] !== 'per_page' || page[1] !== String(SEARCH_PAGE) || rest.length > 0) {
    return false;
  }
  const q = query[1];
  const space = q.indexOf(' ');
  const tail = q.slice(space + 1);
  return q.startsWith(REPO_QUALIFIER) && space > 0 && REPO_NAME.test(q.slice(REPO_QUALIFIER.length, space)) && SEARCH_TAIL.test(tail) && !widensSearch(tail);
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/comments -X GET -f since=<ISO time> -f per_page=30` and
 * nothing more: one page of one issue's comments, oldest first. Another field (which gh sends as a query), page size,
 * `--paginate` or method is refused, so the read stays one bounded page.
 */
export function isCommentsRead(args: readonly string[]): boolean {
  const call = issueCall(args);
  const [since, page, ...rest] = rawPairs(args.slice(4)) ?? [];
  return (
    call?.method === 'GET' &&
    call.part === 'comments' &&
    since?.[0] === 'since' &&
    ISO_TIME.test(since[1]) &&
    page?.[0] === 'per_page' &&
    page[1] === String(COMMENTS_PAGE) &&
    rest.length === 0
  );
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number> -X PATCH --input -` with a stdin of JSON holding a string
 * body and nothing more: the body of one issue or pull request replaced. A title, state, assignee, label or milestone
 * key beside the body, a field or flag on the command line, or `--input` naming a file is refused, so the edit changes
 * the text and nothing else.
 */
export function isIssueBodyEdit(call: GhCall): boolean {
  return isBodyWrite(call, 'PATCH', 'issue');
}

/**
 * `repos/<owner>/<name>/issues/comments/<id>`: one comment of a repository's issues and pull requests, by its id,
 * which GitHub numbers across the repository (an issue's number is no part of the path).
 */
const COMMENT_PATH = /^repos\/([^/]+\/[^/]+)\/issues\/comments\/([1-9][0-9]{0,18})$/u;

/** Whether `id` is a comment id as GitHub numbers one: digits, the first not 0. */
export function isCommentIdText(id: string): boolean {
  return /^[1-9][0-9]{0,18}$/u.test(id);
}

/** The command line that reads one comment by its id, for its author, its text and the thread it is on (T5081). */
export function commentReadArgs(repo: string, id: string): string[] {
  return ['api', `repos/${repo}/issues/comments/${id}`, '-X', 'GET'];
}

/** The run that replaces the text of one comment, the body a JSON body on stdin so it stays text of any length (T5081). */
export function commentEditCall(repo: string, id: string, body: string): GhCall {
  return { args: ['api', `repos/${repo}/issues/comments/${id}`, '-X', 'PATCH', ...STDIN_BODY], input: JSON.stringify({ body }) };
}

/** The method of `gh api <one comment's path> -X <method>`, when the path is one comment's of a repository; else undefined. */
function commentMethod(args: readonly string[]): string | undefined {
  const match = COMMENT_PATH.exec(args[1] ?? '');
  return args[0] === 'api' && match !== null && REPO_NAME.test(match[1] ?? '') && args[2] === '-X' ? args[3] : undefined;
}

/**
 * True for `gh api repos/<owner>/<name>/issues/comments/<id> -X GET` and nothing more: the read of one comment. A
 * field (which gh would send as a query, or turn the call into a write) is refused.
 */
export function isCommentRead(args: readonly string[]): boolean {
  return commentMethod(args) === 'GET' && args.length === 4;
}

/**
 * True for `gh api repos/<owner>/<name>/issues/comments/<id> -X PATCH --input -` with a stdin of JSON holding a string
 * body and nothing more: the text of one comment replaced. Another key in the body, a field or flag on the command
 * line, or `--input` naming a file is refused, so the edit changes the text and nothing else (DELETE among them).
 */
export function isCommentEdit(call: GhCall): boolean {
  return commentMethod(call.args) === 'PATCH' && sameArgs(call.args.slice(4), STDIN_BODY) && bodyFieldOf(call.input) !== undefined;
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/labels -X POST -f labels[]=<label> ...` and nothing more:
 * one or more labels added to one issue or pull request. Another field, flag or method (PUT, which would replace
 * every label) is refused.
 */
export function isLabelAdd(args: readonly string[]): boolean {
  const call = issueCall(args);
  const pairs = rawPairs(args.slice(4));
  return call?.method === 'POST' && call.part === 'labels' && pairs !== null && pairs.length > 0 && pairs.every(([key]) => key === LABEL_FIELD);
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/labels/<label> -X DELETE` and nothing more: one label taken
 * off one issue or pull request. The repository's label itself stays; a field, a flag, or the DELETE of all labels
 * is refused.
 */
export function isLabelRemove(args: readonly string[]): boolean {
  const call = issueCall(args);
  return call?.method === 'DELETE' && call.part === 'label' && args.length === 4;
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/assignees -X POST -f assignees[]=<login> ...` and nothing
 * more: one or more logins added to the assignees of one issue or pull request. Another field, flag or method (DELETE
 * takes assignees off: isIssueUnassign) is refused, and each login must have a login's shape.
 */
export function isIssueAssign(args: readonly string[]): boolean {
  const call = issueCall(args);
  const pairs = rawPairs(args.slice(4));
  return call?.method === 'POST' && call.part === 'assignees' && pairs !== null && pairs.length > 0 && pairs.every(([key, login]) => key === ASSIGNEE_FIELD && isLogin(login));
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/assignees -X DELETE -f assignees[]=<login>` and nothing more:
 * exactly one login, of a login's shape, taken off one issue or pull request. The sync sends it only for a claim it
 * made itself whose login is still the assignee (issues/claim.ts), and issue assign once for each login a maintainer
 * names (issues/assign.ts); two logins, no login, another field or flag is refused, so no run can clear an issue's
 * assignees at once.
 */
export function isIssueUnassign(args: readonly string[]): boolean {
  const call = issueCall(args);
  const pairs = rawPairs(args.slice(4));
  const only = pairs?.length === 1 ? pairs[0] : undefined;
  return call?.method === 'DELETE' && call.part === 'assignees' && only !== undefined && only[0] === ASSIGNEE_FIELD && isLogin(only[1]);
}

/** `repos/<owner>/<name>/assignees/<login>`: whether one login may be assigned in a repository. */
const ASSIGNEE_PATH = /^repos\/([^/]+\/[^/]+)\/assignees\/([^/]+)$/;

/**
 * True for `gh api repos/<owner>/<name>/assignees/<login>` and nothing more: a read, gh's default GET, of whether the
 * login may be assigned there. A method or field is refused.
 */
export function isAssigneeRead(args: readonly string[]): boolean {
  const match = ASSIGNEE_PATH.exec(args[1] ?? '');
  return args[0] === 'api' && args.length === 2 && match !== null && REPO_NAME.test(match[1] ?? '') && isLogin(match[2] ?? '');
}

/** `repos/<owner>/<name>/issues/<number>/assignees/<login>`: whether one login may be assigned to one issue. */
const ISSUE_ASSIGNEE_PATH = /^repos\/([^/]+\/[^/]+)\/issues\/[1-9][0-9]{0,9}\/assignees\/([^/]+)$/u;

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/assignees/<login>` and nothing more: a read, gh's default
 * GET, of whether the login may be assigned to that issue or pull request. A method or field is refused.
 */
export function isIssueAssigneeRead(args: readonly string[]): boolean {
  const match = ISSUE_ASSIGNEE_PATH.exec(args[1] ?? '');
  return args[0] === 'api' && args.length === 2 && match !== null && REPO_NAME.test(match[1] ?? '') && isLogin(match[2] ?? '');
}

/** `users/<login>`: one GitHub user. */
const USER_PATH = /^users\/([^/]+)$/u;

/**
 * True for `gh api users/<login>` and nothing more: a read, gh's default GET, of one user's public profile, which
 * gives the login in the case GitHub keeps. A method, a field or a path below the user is refused.
 */
export function isUserRead(args: readonly string[]): boolean {
  const match = USER_PATH.exec(args[1] ?? '');
  return args[0] === 'api' && args.length === 2 && match !== null && isLogin(match[1] ?? '');
}

/**
 * True for `gh api user` and nothing more, as viewerReadArgs builds it: a read, gh's default GET, of the user the
 * token belongs to. A method, a field, a filter or a path below the user (such as its e-mails or keys) is refused.
 */
export function isViewerRead(args: readonly string[]): boolean {
  return args.length === 2 && args[0] === 'api' && args[1] === 'user';
}

/** `repos/<owner>/<name>`: one repository. */
const REPO_PATH = /^repos\/([^/]+\/[^/]+)$/u;

/**
 * True for `gh api repos/<owner>/<name>` and nothing more: a read, gh's default GET, of one repository, which GitHub
 * answers under the name it has now when it was renamed or moved. A method, a field or a path below it is refused.
 */
export function isRepoRead(args: readonly string[]): boolean {
  const match = REPO_PATH.exec(args[1] ?? '');
  return args[0] === 'api' && args.length === 2 && match !== null && REPO_NAME.test(match[1] ?? '');
}

/** `repos/<owner>/<name>/labels`: the labels of a repository, where a POST makes one. */
const LABELS_PATH = /^repos\/([^/]+\/[^/]+)\/labels$/u;

/** The labels a repository's own label file named, as the runner read it: none for a file it has not read. */
export type FileLabels = (repo: string) => readonly LabelSpec[];

/**
 * True for the command line labelCreateArgs builds for one of the labels teamrig makes (MANAGED_LABEL_SPECS: the
 * status push's own and the design label) and nothing more: its name, colour and description word for word, in that
 * order. So the runner makes no other label (beside one isAreaLabelCreate or isFileLabelCreate takes), and edits or
 * deletes none, whatever a caller passes.
 */
export function isLabelCreate(args: readonly string[]): boolean {
  return labelCreateIn(args, () => MANAGED_LABEL_SPECS);
}

/**
 * True for the command line labelCreateArgs builds for an area label (areaLabelSpec): a name a host takes, in the one
 * area colour and description, word for word. Which names are areas is the team's github.areaOwners, which issue label
 * checks before the create (issues/write.ts); the runner holds the create to that one look, so it makes no label in a
 * look of the caller's choosing.
 */
export function isAreaLabelCreate(args: readonly string[]): boolean {
  const field = args[5] ?? '';
  const name = field.startsWith('name=') ? field.slice('name='.length) : '';
  return labelRefusal(name) === undefined && labelCreateIn(args, () => [areaLabelSpec(name)]);
}

/**
 * True for the command line labelCreateArgs builds for a label the repository's own label file names, as the runner
 * read it (`fileLabels`), word for word as isLabelCreate takes a managed one. A file the runner has not read names none.
 */
export function isFileLabelCreate(args: readonly string[], fileLabels: FileLabels): boolean {
  return labelCreateIn(args, fileLabels);
}

/** True for labelCreateArgs's line for one of the labels `labelsOf` gives its repository, word for word. */
function labelCreateIn(args: readonly string[], labelsOf: FileLabels): boolean {
  const repo = LABELS_PATH.exec(args[1] ?? '')?.[1] ?? '';
  return args[0] === 'api' && REPO_NAME.test(repo) && labelsOf(repo).some((label) => sameArgs(args, labelCreateArgs(repo, label)));
}

/** The media type GitHub answers a file's raw bytes with, rather than JSON holding them in base64. */
const RAW_ACCEPT = 'Accept: application/vnd.github.raw+json';

/** The command line that reads `repo`'s label file (LABEL_FILE) as it stands on the default branch, raw. */
export function labelFileReadArgs(repo: string): string[] {
  return ['api', '-H', RAW_ACCEPT, `repos/${repo}/contents/${LABEL_FILE}`];
}

/**
 * `repos/<owner>/<name>/contents/<path>`: a repository's file path. The file is compared to LABEL_FILE as a plain
 * string, never built into the pattern, so no character of LABEL_FILE can widen what the pattern takes.
 */
const CONTENTS_PATH = /^repos\/([^/]+\/[^/]+)\/contents\/(.+)$/u;

/** The repository whose label file the command line reads, or undefined when it is not labelFileReadArgs's line. */
export function labelFileRepoOf(args: readonly string[]): string | undefined {
  const match = CONTENTS_PATH.exec(args[3] ?? '');
  const repo = match?.[2] === LABEL_FILE ? match[1] : undefined;
  return args.length === 4 && args[0] === 'api' && args[1] === '-H' && args[2] === RAW_ACCEPT && repo !== undefined && REPO_NAME.test(repo) ? repo : undefined;
}

/**
 * True for labelFileReadArgs's line and nothing more: a read, gh's default GET, of the one file at LABEL_FILE, with
 * the one raw header. A method, a field, another header or another path is refused.
 */
export function isLabelFileRead(args: readonly string[]): boolean {
  return labelFileRepoOf(args) !== undefined;
}

/**
 * The labels each repository's label file named when this runner read it, so a create of one of them is allowed
 * (isLabelCreate). Only a read that ended well and printed a well-formed file counts; any other keeps nothing.
 */
export class LabelFileReads {
  private readonly byRepo = new Map<string, readonly LabelSpec[]>();

  /** Notes what one run printed, when it was a read of a label file: its labels if it ended well and parses, else none. */
  note(args: readonly string[], result: GhResult): void {
    const repo = labelFileRepoOf(args);
    if (repo === undefined) {
      return;
    }
    this.byRepo.delete(repo.toLowerCase());
    if (result.end.kind !== 'exited' || result.end.code !== 0) {
      return;
    }
    try {
      this.byRepo.set(repo.toLowerCase(), parseLabelFile(result.stdout));
    } catch {
      // A malformed file names no label to make; the host's own read of it says why.
    }
  }

  /** The labels `repo`'s file named at its last read; none before one, or after one that failed. */
  readonly of: FileLabels = (repo) => this.byRepo.get(repo.toLowerCase()) ?? [];
}

/** True when the two command lines are the same, word for word. */
function sameArgs(args: readonly string[], want: readonly string[]): boolean {
  return args.length === want.length && want.every((arg, at) => args[at] === arg);
}

/** `repos/<owner>/<name>/labels/<label>`: one label of a repository. */
const LABEL_PATH = /^repos\/([^/]+\/[^/]+)\/labels\/([^/]+)$/;

/**
 * True for `gh api repos/<owner>/<name>/labels/<label>` and nothing more: a read of one label, gh's default GET. A
 * method or field (which would create, edit or delete the label) is refused.
 */
export function isLabelRead(args: readonly string[]): boolean {
  const match = LABEL_PATH.exec(args[1] ?? '');
  return args[0] === 'api' && args.length === 2 && match !== null && REPO_NAME.test(match[1] ?? '') && isLabelSegment(match[2] ?? '');
}

/**
 * The REST reads `issue watch` probes each repository with: the issue or pull request changed last (a comment, a
 * review or a label moves it; pull requests are issues here) and the latest workflow runs. Each is one fixed GET.
 */
export const WATCH_PATHS = ['issues?state=all&sort=updated&per_page=1', 'actions/runs?per_page=5'] as const;
export type WatchPath = (typeof WATCH_PATHS)[number];

/** The header a probe sends to be told only whether the answer changed: GitHub answers 304, free, when it did not. */
const IF_NONE_MATCH = 'If-None-Match: ';

/**
 * An entity tag as GitHub sends one, strong or weak: quoted, of printable characters only (RFC 9110's etagc), at most
 * 200 of them, so a tag can never add a header line or a flag.
 */
export const ENTITY_TAG = /^(?:W\/)?"[\x21\x23-\x7E]{1,200}"$/;

/** The command line of one probe: `gh api -i [-H "If-None-Match: <tag>"] repos/<owner>/<name>/<path>`. */
export function watchProbeArgs(repo: string, path: WatchPath, tag: string | undefined): string[] {
  return ['api', '-i', ...(tag === undefined ? [] : ['-H', `${IF_NONE_MATCH}${tag}`]), `repos/${repo}/${path}`];
}

/**
 * True for `gh api -i [-H "If-None-Match: <tag>"] repos/<owner>/<name>/<path>`, a path of WATCH_PATHS, and nothing
 * more: one GET with its headers printed, and at most that one header, its tag an ENTITY_TAG. A method, a field,
 * another header or path, `--paginate` or `--hostname` is refused, so a probe can only read those two answers.
 */
export function isWatchProbe(args: readonly string[]): boolean {
  if (args[0] !== 'api' || args[1] !== '-i' || (args.length !== 3 && args.length !== 5)) {
    return false;
  }
  if (args.length === 5) {
    const header = args[3] ?? '';
    if (args[2] !== '-H' || !header.startsWith(IF_NONE_MATCH) || !ENTITY_TAG.test(header.slice(IF_NONE_MATCH.length))) {
      return false;
    }
  }
  const path = args[args.length - 1] ?? '';
  return path.startsWith('repos/') && WATCH_PATHS.some((probe) => path.endsWith(`/${probe}`) && REPO_NAME.test(path.slice('repos/'.length, -(probe.length + 1))));
}

/** `-f key=value` pairs in order; null when anything else is there. */
function rawPairs(args: readonly string[]): Array<[string, string]> | null {
  const pairs: Array<[string, string]> = [];
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at];
    const field = args[at + 1];
    const equals = field?.indexOf('=') ?? -1;
    if (flag !== RAW_FIELD || field === undefined || equals < 1) {
      return null;
    }
    pairs.push([field.slice(0, equals), field.slice(equals + 1)]);
  }
  return pairs;
}

/** The command line that reads the failed steps' log of one Actions job of `repo`, the job named by its id. */
export function jobLogArgs(repo: string, jobId: number): string[] {
  return ['run', 'view', '--job', String(jobId), '--log-failed', '--repo', repo];
}

/** An Actions job's id: a positive whole number, never a flag or a path. */
const JOB_ID = /^[1-9][0-9]{0,15}$/;

/**
 * True for `gh run view --job <id> --log-failed --repo <owner>/<name>` and nothing more: the failed steps' log of one
 * job printed, a read. Any other flag (`--web`, `--exit-status`, `--log`), order or subcommand (`rerun`, `cancel`,
 * `download`) is refused, so the run cannot change a run, open a browser or write a file.
 */
export function isJobLogRead(args: readonly string[]): boolean {
  return (
    args.length === 7 &&
    args[0] === 'run' &&
    args[1] === 'view' &&
    args[2] === '--job' &&
    JOB_ID.test(args[3] ?? '') &&
    args[4] === '--log-failed' &&
    args[5] === '--repo' &&
    REPO_NAME.test(args[6] ?? '')
  );
}

/** The command line that reads one Actions run of `repo`, its status and conclusion among the rest, before a re-run (T5063). */
export function runReadArgs(repo: string, runId: number): string[] {
  return ['api', `repos/${repo}/actions/runs/${String(runId)}`];
}

/** `repos/<owner>/<name>/actions/runs/<id>`: the run itself, never its jobs, logs or a list of runs. */
const RUN_READ_PATH = /^repos\/([^/]+\/[^/]+)\/actions\/runs\/([^/]+)$/u;

/**
 * True for runReadArgs's line and nothing more: one run of one repository read, a GET. A run id is shaped as a job's
 * (JOB_ID), so a query string or a further path is refused, and so is any flag (`-X`, `-f`, `--paginate`).
 */
export function isRunRead(args: readonly string[]): boolean {
  const match = RUN_READ_PATH.exec(args[1] ?? '');
  const repo = match?.[1] ?? '';
  const runId = match?.[2] ?? '';
  return REPO_NAME.test(repo) && JOB_ID.test(runId) && sameArgs(args, runReadArgs(repo, Number(runId)));
}

/** The command line that reads one Actions job of `repo`, how it ended and the steps it ran, before its log (T8209). */
export function jobReadArgs(repo: string, jobId: number): string[] {
  return ['api', `repos/${repo}/actions/jobs/${String(jobId)}`];
}

/** `repos/<owner>/<name>/actions/jobs/<id>`: the job itself, never its logs or its re-run. */
const JOB_READ_PATH = /^repos\/([^/]+\/[^/]+)\/actions\/jobs\/([^/]+)$/u;

/** True for jobReadArgs's line and nothing more: one job of one repository read, a GET, held as isRunRead holds a run's. */
export function isJobRead(args: readonly string[]): boolean {
  const match = JOB_READ_PATH.exec(args[1] ?? '');
  const repo = match?.[1] ?? '';
  const jobId = match?.[2] ?? '';
  return REPO_NAME.test(repo) && JOB_ID.test(jobId) && sameArgs(args, jobReadArgs(repo, Number(jobId)));
}

/**
 * The command line that re-runs the failed jobs of one Actions run of `repo`, and the jobs that need them, the run
 * named by its id (T5063). Never the whole run: the jobs that passed (a release's publish or tag) stay done (T5077 C2).
 */
export function runRerunArgs(repo: string, runId: number): string[] {
  return ['api', `repos/${repo}/actions/runs/${String(runId)}/rerun-failed-jobs`, '-X', 'POST'];
}

/** `repos/<owner>/<name>/actions/runs/<id>/rerun-failed-jobs`: the failed jobs of one run, never the whole run or one job. */
const RUN_RERUN_PATH = /^repos\/([^/]+\/[^/]+)\/actions\/runs\/([^/]+)\/rerun-failed-jobs$/u;

/**
 * True for runRerunArgs's line and nothing more: the failed jobs of one run of one repository started again, a write
 * that changes no code, setting or secret. A run id is shaped as a job's (JOB_ID). Re-running the whole run, one job,
 * a cancel, the debug log flag or any other flag is refused.
 */
export function isRunRerun(args: readonly string[]): boolean {
  const match = RUN_RERUN_PATH.exec(args[1] ?? '');
  const repo = match?.[1] ?? '';
  const runId = match?.[2] ?? '';
  return REPO_NAME.test(repo) && JOB_ID.test(runId) && sameArgs(args, runRerunArgs(repo, Number(runId)));
}

/** The states of a repository's security advisories that are still private: a report in triage, and a draft. */
export const OPEN_ADVISORY_STATES = ['triage', 'draft'] as const;
export type OpenAdvisoryState = (typeof OPEN_ADVISORY_STATES)[number];

/** How many advisories one read takes: GitHub's most per page, so one page holds every open advisory a repository has. */
export const ADVISORY_PAGE = 100;

/** The command line that reads one page of `repo`'s security advisories in `state` (T7373): a GET, never a write. */
export function advisoryListArgs(repo: string, state: OpenAdvisoryState): string[] {
  return ['api', `repos/${repo}/security-advisories?state=${state}&per_page=${String(ADVISORY_PAGE)}`];
}

/** `repos/<owner>/<name>/security-advisories?state=<triage|draft>&per_page=100`: the open advisories, one page. */
const ADVISORY_LIST_PATH = /^repos\/([^/]+\/[^/?]+)\/security-advisories\?state=(triage|draft)&per_page=100$/u;

/** True for advisoryListArgs's line and nothing more: one page of one repository's open advisories read, no method, field or flag. */
export function isAdvisoryList(args: readonly string[]): boolean {
  const match = args.length === 2 && args[0] === 'api' ? ADVISORY_LIST_PATH.exec(args[1] ?? '') : null;
  return match !== null && REPO_NAME.test(match[1] ?? '');
}

/** A GitHub security advisory's id, `GHSA-xxxx-xxxx-xxxx`, each part four of GitHub's id letters and digits. */
const GHSA_ID = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/u;

/** Whether `text` is a GitHub security advisory id, so a path built from it steps to no other API. */
export function isGhsaId(text: string): boolean {
  return GHSA_ID.test(text);
}

/** A GitHub team's slug: lower-case letters, digits, `-` and `_`. */
const TEAM_SLUG = /^[a-z0-9][a-z0-9_-]{0,99}$/u;

/** The fields of a collaborator edit's request body: the whole lists GitHub keeps on the advisory, as advisoryCollaboratorsCall sends them. */
export interface AdvisoryCollaboratorFields {
  readonly collaborating_users: readonly string[];
  readonly collaborating_teams: readonly string[];
}

/**
 * The run that sets who collaborates on one advisory of `repo` (T7373). GitHub's PATCH replaces each list whole, so
 * the caller sends every user and team the advisory keeps, the new one among them, never only a change.
 */
export function advisoryCollaboratorsCall(repo: string, ghsaId: string, users: readonly string[], teams: readonly string[]): GhCall {
  const fields: AdvisoryCollaboratorFields = { collaborating_users: users, collaborating_teams: teams };
  return { args: ['api', `repos/${repo}/security-advisories/${ghsaId}`, '-X', 'PATCH', ...STDIN_BODY], input: JSON.stringify(fields) };
}

/** `repos/<owner>/<name>/security-advisories/<GHSA id>`: one advisory of a repository. */
const ADVISORY_PATH = /^repos\/([^/]+\/[^/]+)\/security-advisories\/([^/]+)$/u;

/**
 * True for `gh api repos/<owner>/<name>/security-advisories/<GHSA id> -X PATCH --input -` with a stdin of JSON holding
 * exactly a list of logins as `collaborating_users` and a list of team slugs as `collaborating_teams`, and nothing
 * more: who collaborates on one advisory set. Its summary, description, severity, state or credits, another key in the
 * body, a field or flag on the command line, or `--input` naming a file is refused, so the edit cannot publish, close
 * or rewrite the advisory.
 */
export function isAdvisoryCollaboratorsEdit(call: GhCall): boolean {
  const match = ADVISORY_PATH.exec(call.args[1] ?? '');
  if (call.args[0] !== 'api' || match === null || !REPO_NAME.test(match[1] ?? '') || !isGhsaId(match[2] ?? '')) {
    return false;
  }
  const fields = bodyFields(call.input, ['collaborating_users', 'collaborating_teams']);
  const users = fields?.['collaborating_users'];
  const teams = fields?.['collaborating_teams'];
  return (
    sameArgs(call.args.slice(2), ['-X', 'PATCH', ...STDIN_BODY]) &&
    isStringList(users) &&
    users.every((login) => isLogin(login)) &&
    isStringList(teams) &&
    teams.every((slug) => TEAM_SLUG.test(slug))
  );
}

/** The state a report in triage takes when it is accepted: a draft, still private, that maintainers can then edit and publish. */
export const ACCEPTED_ADVISORY_STATE = 'draft';

/**
 * The run that accepts the report `ghsaId` of `repo` (T7616): GitHub's PATCH moves an advisory in triage to a draft,
 * as the Accept button on its page does. Only the state is sent, so the report's text, severity and credits stay.
 */
export function advisoryAcceptCall(repo: string, ghsaId: string): GhCall {
  return { args: ['api', `repos/${repo}/security-advisories/${ghsaId}`, '-X', 'PATCH', ...STDIN_BODY], input: JSON.stringify({ state: ACCEPTED_ADVISORY_STATE }) };
}

/**
 * True for `gh api repos/<owner>/<name>/security-advisories/<GHSA id> -X PATCH --input -` with a stdin of JSON holding
 * exactly `{"state":"draft"}`, and nothing more: one report accepted. Another state (published, closed), another key
 * in the body, a field or flag on the command line, or `--input` naming a file is refused, so the accept cannot
 * publish, close or rewrite the advisory.
 */
export function isAdvisoryAccept(call: GhCall): boolean {
  const match = ADVISORY_PATH.exec(call.args[1] ?? '');
  if (call.args[0] !== 'api' || match === null || !REPO_NAME.test(match[1] ?? '') || !isGhsaId(match[2] ?? '')) {
    return false;
  }
  return sameArgs(call.args.slice(2), ['-X', 'PATCH', ...STDIN_BODY]) && bodyFields(call.input, ['state'])?.['state'] === ACCEPTED_ADVISORY_STATE;
}

/** Whether a match of an advisory's path (the repository, then the id) names a repository and an advisory, so it steps to no other API. */
function namesAdvisory(match: RegExpExecArray | null): boolean {
  return match !== null && REPO_NAME.test(match[1] ?? '') && isGhsaId(match[2] ?? '');
}

/** The run that posts one comment in the private thread of the advisory `ghsaId` of `repo` (T8118), its body on stdin so it stays text of any length. */
export function advisoryCommentCall(repo: string, ghsaId: string, body: string): GhCall {
  return { args: ['api', `repos/${repo}/security-advisories/${ghsaId}/comments`, '-X', 'POST', ...STDIN_BODY], input: JSON.stringify({ body }) };
}

/** `repos/<owner>/<name>/security-advisories/<GHSA id>/comments`: one advisory's private thread. */
const ADVISORY_COMMENTS_PATH = /^repos\/([^/]+\/[^/]+)\/security-advisories\/([^/]+)\/comments$/u;

/**
 * True for advisoryCommentCall's run and nothing more: one comment, its text not blank, posted in one advisory's
 * private thread. Another key in the body, a method, field or flag, `--input` naming a file, or a path to one posted
 * comment is refused, so the answer cannot edit or delete a comment, nor change the advisory.
 */
export function isAdvisoryComment(call: GhCall): boolean {
  return (
    call.args[0] === 'api' &&
    namesAdvisory(ADVISORY_COMMENTS_PATH.exec(call.args[1] ?? '')) &&
    sameArgs(call.args.slice(2), ['-X', 'POST', ...STDIN_BODY]) &&
    (bodyFieldOf(call.input) ?? '').trim() !== ''
  );
}

/** The command line that reads one page of an advisory's private thread, GitHub's most per page: a GET, never a write. */
export function advisoryCommentsArgs(repo: string, ghsaId: string): string[] {
  return ['api', `repos/${repo}/security-advisories/${ghsaId}/comments?per_page=${String(ADVISORY_PAGE)}`];
}

/** The command line that reads one comment of an advisory's private thread, by the id its post returned. */
export function advisoryCommentArgs(repo: string, ghsaId: string, commentId: number): string[] {
  return ['api', `repos/${repo}/security-advisories/${ghsaId}/comments/${String(commentId)}`];
}

/** An advisory's thread, one page of it, or one comment in it by id. */
const ADVISORY_THREAD_PATH = /^repos\/([^/]+\/[^/]+)\/security-advisories\/([^/]+)\/comments(?:\?per_page=100|\/[1-9][0-9]{0,15})$/u;

/** True for advisoryCommentsArgs's or advisoryCommentArgs's line and nothing more: a GET with no method, field or flag. */
export function isAdvisoryThreadRead(args: readonly string[]): boolean {
  return args.length === 2 && args[0] === 'api' && namesAdvisory(ADVISORY_THREAD_PATH.exec(args[1] ?? ''));
}

/** One `gh` run: its arguments, passed as a list and never read by a shell, any stdin (GhCall), and the environment. */
export interface GhRequest extends GhCall {
  readonly env: Env;
}

export interface GhResult {
  readonly end: ShellEnd;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the GitHub CLI to its end, with the request's input as its stdin or none. It rejects when `gh` cannot start, such as when it is not installed. */
export interface GhRunner {
  run(request: GhRequest): Promise<GhResult>;
}

/** A host id as a link write sends it: 1 to 15 digits, so it stays an exact JavaScript number. */
export const HOST_ID = /^[1-9][0-9]{0,14}$/;

/** The id field of each link endpoint: a sub-issue's, and the blocking issue's. */
const LINK_FIELDS: ReadonlyMap<string, string> = new Map([
  ['sub_issues', 'sub_issue_id'],
  ['dependencies/blocked_by', 'issue_id'],
]);

/** `repos/<owner>/<name>/issues/<number>/` then a link endpoint. */
const LINK_PATH = /^repos\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]{0,9})\/(sub_issues|dependencies\/blocked_by)$/;

/** The command line that puts the issue whose id is `childId` under `parent` as its sub-issue. */
export function subIssueAddArgs(parent: IssueNumber, childId: number): string[] {
  return ['api', `repos/${parent.repo}/issues/${parent.number}/sub_issues`, '-X', 'POST', TYPED_FIELD, `sub_issue_id=${childId}`];
}

/** The command line that takes the issue whose id is `childId` from under `parent`, its sub-issue (T3155). */
export function subIssueRemoveArgs(parent: IssueNumber, childId: number): string[] {
  return ['api', `repos/${parent.repo}/issues/${parent.number}/sub_issue`, '-X', 'DELETE', TYPED_FIELD, `sub_issue_id=${childId}`];
}

/** `repos/<owner>/<name>/issues/<number>/sub_issue`: GitHub's endpoint that takes one sub-issue off. */
const SUB_ISSUE_REMOVE_PATH = /^repos\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]{0,9})\/sub_issue$/;

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/sub_issue -X DELETE -F sub_issue_id=<id>` and nothing more:
 * one sub-issue taken off one parent, its id digits only. A blocker removal, a reorder or any other field is refused.
 */
export function isSubIssueRemove(args: readonly string[]): boolean {
  const repo = SUB_ISSUE_REMOVE_PATH.exec(args[1] ?? '')?.[1];
  const field = args[5] ?? '';
  return (
    args.length === 6 &&
    args[0] === 'api' &&
    repo !== undefined &&
    REPO_NAME.test(repo) &&
    args[2] === '-X' &&
    args[3] === 'DELETE' &&
    args[4] === TYPED_FIELD &&
    field.startsWith('sub_issue_id=') &&
    HOST_ID.test(field.slice('sub_issue_id='.length))
  );
}

/** The command line that marks `target` blocked by the issue whose id is `blockerId`. */
export function blockedByAddArgs(target: IssueNumber, blockerId: number): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}/dependencies/blocked_by`, '-X', 'POST', TYPED_FIELD, `issue_id=${blockerId}`];
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/sub_issues -X POST -F sub_issue_id=<id>` and for
 * `.../dependencies/blocked_by -X POST -F issue_id=<id>`, and nothing more: one link added, its id digits only.
 * Another path, method (a DELETE that removes a link, a PATCH that reorders), field or flag is refused; the one
 * removal the runner starts is isSubIssueRemove's, on its own endpoint.
 */
export function isLinkAdd(args: readonly string[]): boolean {
  const match = LINK_PATH.exec(args[1] ?? '');
  const repo = match?.[1];
  const key = match?.[3] === undefined ? undefined : LINK_FIELDS.get(match[3]);
  const field = args[5] ?? '';
  const equals = field.indexOf('=');
  return (
    args.length === 6 &&
    args[0] === 'api' &&
    repo !== undefined &&
    REPO_NAME.test(repo) &&
    args[2] === '-X' &&
    args[3] === 'POST' &&
    args[4] === TYPED_FIELD &&
    key !== undefined &&
    field.slice(0, equals) === key &&
    HOST_ID.test(field.slice(equals + 1))
  );
}

/** `repos/<owner>/<name>/issues/<number>/issue-field-values`: the values of one issue's fields. */
const FIELD_VALUES_PATH = /^repos\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]{0,9})\/issue-field-values$/;

/** The id of the field a value is for. */
const FIELD_ID_KEY = 'issue_field_values[][field_id]';

/** The value itself: text, a day or an option's name as a raw field, a number as a typed one. */
const FIELD_VALUE_KEY = 'issue_field_values[][value]';

/** A number field's value as a typed field takes it: a whole number of digits only, so no `@file` or other gh form rides on it. */
const FIELD_NUMBER = /^-?(0|[1-9][0-9]{0,14})$/;

/** A field's text, day, option or type name: one bounded line, so nothing beside the value can be read into it. */
const FIELD_TEXT = /^[^\p{Cc}]{1,1024}$/u;

/**
 * The command line that sets one field of `target` to `value`: the field by its id, a number as a typed field, else
 * raw text (a day as `YYYY-MM-DD`, a single-select by its option's name). Only that field changes; the others stay.
 */
export function fieldValueSetArgs(target: IssueNumber, fieldId: number, value: string | number): string[] {
  const set = typeof value === 'number' ? [TYPED_FIELD, `${FIELD_VALUE_KEY}=${value}`] : [RAW_FIELD, `${FIELD_VALUE_KEY}=${value}`];
  return ['api', `repos/${target.repo}/issues/${target.number}/issue-field-values`, '-X', 'POST', TYPED_FIELD, `${FIELD_ID_KEY}=${fieldId}`, ...set];
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number>/issue-field-values -X POST -F <field_id>=<id>` then the value,
 * `-f <value>=<line>` or `-F <value>=<whole number>`, and nothing more: one field of one issue set, its id digits only.
 * A second value, another method (a PUT that replaces every value, a DELETE), field or flag is refused.
 */
export function isFieldValueSet(args: readonly string[]): boolean {
  const match = FIELD_VALUES_PATH.exec(args[1] ?? '');
  const repo = match?.[1];
  const id = args[5] ?? '';
  const value = args[7] ?? '';
  const valuePrefix = `${FIELD_VALUE_KEY}=`;
  const shown = value.slice(valuePrefix.length);
  const valueOk = value.startsWith(valuePrefix) && ((args[6] === RAW_FIELD && FIELD_TEXT.test(shown)) || (args[6] === TYPED_FIELD && FIELD_NUMBER.test(shown)));
  return (
    args.length === 8 &&
    args[0] === 'api' &&
    repo !== undefined &&
    REPO_NAME.test(repo) &&
    args[2] === '-X' &&
    args[3] === 'POST' &&
    args[4] === TYPED_FIELD &&
    id.startsWith(`${FIELD_ID_KEY}=`) &&
    HOST_ID.test(id.slice(FIELD_ID_KEY.length + 1)) &&
    valueOk
  );
}

/** The command line that sets the type of one issue to `type`, by its name, a raw field. */
export function issueTypeSetArgs(target: IssueNumber, type: string): string[] {
  return ['api', `repos/${target.repo}/issues/${target.number}`, '-X', 'PATCH', RAW_FIELD, `type=${type}`];
}

/**
 * True for `gh api repos/<owner>/<name>/issues/<number> -X PATCH -f type=<name>` and nothing more: the type of one
 * issue set, its name one line. Any other field beside it, or in its place, is refused.
 */
export function isIssueTypeSet(args: readonly string[]): boolean {
  const call = issueCall(args);
  const pairs = rawPairs(args.slice(4));
  const pair = pairs?.length === 1 ? pairs[0] : undefined;
  return call?.method === 'PATCH' && call.part === 'issue' && pair?.[0] === 'type' && FIELD_TEXT.test(pair[1]);
}

/** A full commit sha, as a landing pins one: GitHub's own `expectedHeadOid` and `sha` take only these. */
const FULL_SHA = /^[0-9a-f]{40}$/;

/** A pull request's GraphQL node id as GitHub writes one: `PR_` then a bounded run of base64url characters. */
const PULL_NODE_ID = /^PR_[A-Za-z0-9_-]{1,100}$/;

/**
 * The read of where one pull request stands before `pr approve` or `pr merge` writes (T4817): its node id, state,
 * draft, head, base, whether GitHub finds it conflicting and whether it is queued, and the repository's default branch
 * and whether that branch lands through a merge queue (Repository.mergeQueue, which names the default branch's queue;
 * PullRequest.isMergeQueueEnabled is not served everywhere). The head's check suites and runs ride along for a head
 * whose rollup GitHub answers null though its runs exist (T5164, pull-stand.ts), and the commit's own oid says which
 * commit those checks are of (T4977).
 */
export const PULL_STAND_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){defaultBranchRef{name} mergeQueue{id} pullRequest(number:$number){id state isDraft headRefOid baseRefName mergeable mergeQueueEntry{state} commits(last:1){nodes{commit{oid statusCheckRollup{state} checkSuites(first:20){totalCount nodes{checkRuns(first:50){totalCount nodes{status conclusion}}}}}}}}}}';

/** The enqueue of one pull request pinned to its head, word for word as the ship tool's queue landing sends it (tools/ship/merge-queue.ts). */
export const ENQUEUE_MUTATION =
  'mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){mergeQueueEntry{state position}}}';

/**
 * The command line that reads where one pull request stands: PULL_STAND_QUERY with its owner and name raw, and its
 * number typed (`-F`), since GraphQL takes an Int; isPullStandRead holds the number to digits, so no `@file` rides on it.
 */
export function pullStandArgs(target: IssueNumber): string[] {
  const [owner = '', name = ''] = target.repo.split('/');
  return ['api', 'graphql', RAW_FIELD, `query=${PULL_STAND_QUERY}`, RAW_FIELD, `owner=${owner}`, RAW_FIELD, `name=${name}`, TYPED_FIELD, `number=${target.number}`];
}

/** `number=<n>`: a pull request's number, digits only. */
const NUMBER_PAIR = /^number=([1-9][0-9]{0,9})$/u;

/** True for pullStandArgs's line and nothing more: the one query, a repository name, a number of digits. */
export function isPullStandRead(args: readonly string[]): boolean {
  const owner = (args[5] ?? '').startsWith('owner=') ? (args[5] ?? '').slice('owner='.length) : '';
  const name = (args[7] ?? '').startsWith('name=') ? (args[7] ?? '').slice('name='.length) : '';
  const number = NUMBER_PAIR.exec(args[9] ?? '')?.[1];
  const repo = `${owner}/${name}`;
  return number !== undefined && REPO_NAME.test(repo) && sameArgs(args, pullStandArgs({ repo, number: Number(number) }));
}

/**
 * A base branch's name as a compare read puts it in its path: git's own characters, no `..` (which would split the
 * range), no leading dash or slash, no query or further path part.
 */
export const BASE_BRANCH = /^(?![-/])(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/u;

/**
 * The command line that reads the commits `head` (a full sha) carries over the branch `base` (T5117): GitHub's compare
 * of the two, its commits oldest first and their total, so a reader can tell when GitHub listed only some.
 */
export function pullCompareArgs(repo: string, base: string, head: string): string[] {
  return ['api', `repos/${repo}/compare/${base}...${head}`];
}

/** `repos/<owner>/<name>/compare/<base>...<sha>`: one compare of a branch with one commit. */
const COMPARE_PATH = /^repos\/([^/]+\/[^/]+)\/compare\/(.+)\.\.\.([^.]+)$/u;

/** True for pullCompareArgs's line and nothing more: one compare read, a GET, a branch name to a full sha. */
export function isPullCompareRead(args: readonly string[]): boolean {
  const match = COMPARE_PATH.exec(args[1] ?? '');
  const repo = match?.[1] ?? '';
  const base = match?.[2] ?? '';
  const head = match?.[3] ?? '';
  return REPO_NAME.test(repo) && BASE_BRANCH.test(base) && FULL_SHA.test(head) && sameArgs(args, pullCompareArgs(repo, base, head));
}

/** The command line that reads one commit of `repo` (T5117): its parents, message and each file's patch. */
export function commitReadArgs(repo: string, sha: string): string[] {
  return ['api', `repos/${repo}/commits/${sha}`];
}

/** `repos/<owner>/<name>/commits/<sha>`: one commit, never a list, its statuses or its comments. */
const COMMIT_PATH = /^repos\/([^/]+\/[^/]+)\/commits\/([^/]+)$/u;

/** True for commitReadArgs's line and nothing more: one commit read by its full sha, a GET. */
export function isCommitRead(args: readonly string[]): boolean {
  const match = COMMIT_PATH.exec(args[1] ?? '');
  const repo = match?.[1] ?? '';
  const sha = match?.[2] ?? '';
  return REPO_NAME.test(repo) && FULL_SHA.test(sha) && sameArgs(args, commitReadArgs(repo, sha));
}

/**
 * The body of the review `pr approve` posts: a fixed line saying it is automated and lead-reviewed, naming the head it
 * approves and no session or task (an outside repository shows it), built here and never from a caller's text, so
 * the runner can hold the write to it word for word.
 */
export function approvalBody(head: string): string {
  return `Automated approval by teamrig at ${head}, after the team lead reviewed and approved this head.`;
}

/** `repos/<owner>/<name>/pulls/<number>/` then reviews or merge. */
const PULL_WRITE_PATH = /^repos\/([^/]+\/[^/]+)\/pulls\/([1-9][0-9]{0,9})\/(reviews|merge)$/u;

/** The repository and number a pull request write's path names, for its `tail`; undefined when it names none. */
function pullWriteOf(args: readonly string[], tail: 'reviews' | 'merge'): IssueNumber | undefined {
  const match = PULL_WRITE_PATH.exec(args[1] ?? '');
  const repo = match?.[1];
  return match === null || repo === undefined || match[3] !== tail || !REPO_NAME.test(repo) ? undefined : { repo, number: Number(match[2]) };
}

/** The command line that approves one pull request at `head` (a full sha), with approvalBody as the review's text. */
export function pullApproveArgs(target: IssueNumber, head: string): string[] {
  return ['api', `repos/${target.repo}/pulls/${target.number}/reviews`, '-X', 'POST', RAW_FIELD, `commit_id=${head}`, RAW_FIELD, 'event=APPROVE', RAW_FIELD, `body=${approvalBody(head)}`];
}

/**
 * True for pullApproveArgs's line and nothing more: one APPROVE review of one pull request, pinned to a full sha, its
 * body approvalBody of that sha word for word. A comment or changes-requested review, inline comments, another body
 * or another flag is refused.
 */
export function isPullApprove(args: readonly string[]): boolean {
  const target = pullWriteOf(args, 'reviews');
  const field = args[5] ?? '';
  const head = field.startsWith('commit_id=') ? field.slice('commit_id='.length) : '';
  return target !== undefined && FULL_SHA.test(head) && sameArgs(args, pullApproveArgs(target, head));
}

/** The command line that puts one pull request, by its node id, in its repository's merge queue, pinned to `head`. */
export function pullEnqueueArgs(id: string, head: string): string[] {
  return ['api', 'graphql', RAW_FIELD, `query=${ENQUEUE_MUTATION}`, RAW_FIELD, `id=${id}`, RAW_FIELD, `head=${head}`];
}

/** An issue's GraphQL node id as GitHub writes one: `I_` then a bounded run of base64url characters. */
export const ISSUE_NODE_ID = /^I_[A-Za-z0-9_-]{1,100}$/;

/** A repository's GraphQL node id as GitHub writes one: `R_` then a bounded run of base64url characters. */
export const REPO_NODE_ID = /^R_[A-Za-z0-9_-]{1,100}$/;

/**
 * The move of one issue, by its node id, to a repository, by its node id: GitHub moves only between repositories of
 * one owner, and keeps the comments, labels and assignees it can. Only the issue's number there is read back.
 */
export const TRANSFER_MUTATION = 'mutation($issue:ID!,$repo:ID!){transferIssue(input:{issueId:$issue,repositoryId:$repo}){issue{number}}}';

/** The command line that moves one issue, by its node id, to the repository whose node id is `repoId`. */
export function issueTransferArgs(issueId: string, repoId: string): string[] {
  return ['api', 'graphql', RAW_FIELD, `query=${TRANSFER_MUTATION}`, RAW_FIELD, `issue=${issueId}`, RAW_FIELD, `repo=${repoId}`];
}

/** True for issueTransferArgs's line and nothing more: the one mutation, an issue's node id and a repository's. */
export function isIssueTransfer(args: readonly string[]): boolean {
  const issue = (args[5] ?? '').startsWith('issue=') ? (args[5] ?? '').slice('issue='.length) : '';
  const repo = (args[7] ?? '').startsWith('repo=') ? (args[7] ?? '').slice('repo='.length) : '';
  return ISSUE_NODE_ID.test(issue) && REPO_NODE_ID.test(repo) && sameArgs(args, issueTransferArgs(issue, repo));
}

/** A discussion category's GraphQL node id as GitHub writes one: `DIC_` then a bounded run of base64url characters. */
export const CATEGORY_NODE_ID = /^DIC_[A-Za-z0-9_-]{1,100}$/;

/** The opening of one discussion in a category of a repository, each by its node id. Only its number and page are read back. */
export const DISCUSSION_MUTATION =
  'mutation($repo:ID!,$category:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repo,categoryId:$category,title:$title,body:$body}){discussion{number url}}}';

/** The variables of DISCUSSION_MUTATION: the repository's and the category's node ids, the title and the text. */
export interface DiscussionCreateFields {
  readonly repo: string;
  readonly category: string;
  readonly title: string;
  readonly body: string;
}

/** The run that opens one discussion: the mutation and its variables a JSON body on stdin, so the text can be of any length. */
export function discussionCreateCall({ repo, category, title, body }: DiscussionCreateFields): GhCall {
  return { args: ['api', 'graphql', ...STDIN_BODY], input: JSON.stringify({ query: DISCUSSION_MUTATION, variables: { repo, category, title, body } }) };
}

/** The variables a discussion's opening sends, when its stdin holds DISCUSSION_MUTATION word for word and exactly those, each of its shape; else undefined. */
export function discussionCreateFields(input: string | undefined): DiscussionCreateFields | undefined {
  const sent = bodyFields(input, ['query', 'variables']);
  if (sent?.['query'] !== DISCUSSION_MUTATION) {
    return undefined;
  }
  const variables = exactRecord(sent['variables'], ['repo', 'category', 'title', 'body']);
  const repo = variables?.['repo'];
  const category = variables?.['category'];
  const title = variables?.['title'];
  const body = variables?.['body'];
  return typeof repo === 'string' && REPO_NODE_ID.test(repo) && typeof category === 'string' && CATEGORY_NODE_ID.test(category) && typeof title === 'string' && typeof body === 'string'
    ? { repo, category, title, body }
    : undefined;
}

/**
 * True for discussionCreateCall's run and nothing more: any other query, variable, id shape, flag or field is refused.
 * The stdin is compared as text too, since JSON.parse keeps the last of a repeated key while gh sends them all.
 */
export function isDiscussionCreate(call: GhCall): boolean {
  const fields = discussionCreateFields(call.input);
  if (fields === undefined) {
    return false;
  }
  const built = discussionCreateCall(fields);
  return sameArgs(call.args, built.args) && call.input === built.input;
}

/** True for pullEnqueueArgs's line and nothing more: the one mutation, a pull request's node id, a full sha. */
export function isPullEnqueue(args: readonly string[]): boolean {
  const id = (args[5] ?? '').startsWith('id=') ? (args[5] ?? '').slice('id='.length) : '';
  const head = (args[7] ?? '').startsWith('head=') ? (args[7] ?? '').slice('head='.length) : '';
  return PULL_NODE_ID.test(id) && FULL_SHA.test(head) && sameArgs(args, pullEnqueueArgs(id, head));
}

/**
 * The command line that merges one pull request of a repository with no merge queue, by rebase, pinned to `head`
 * (GitHub refuses the merge when the head moved).
 */
export function pullMergeArgs(target: IssueNumber, head: string): string[] {
  return ['api', `repos/${target.repo}/pulls/${target.number}/merge`, '-X', 'PUT', RAW_FIELD, 'merge_method=rebase', RAW_FIELD, `sha=${head}`];
}

/** True for pullMergeArgs's line and nothing more: one rebase merge pinned to a full sha. A title, message or other method is refused. */
export function isPullMerge(args: readonly string[]): boolean {
  const target = pullWriteOf(args, 'merge');
  const field = args[7] ?? '';
  const head = field.startsWith('sha=') ? field.slice('sha='.length) : '';
  return target !== undefined && FULL_SHA.test(head) && sameArgs(args, pullMergeArgs(target, head));
}

/** A command line the runner will not start: none of a shipped query's page, a watch probe, one issue's creation, comment, body, labels, close, reopen, move, link, type or field, one comment's read or edit, a failed job's log, a CI run's read or re-run, the open security advisories' read, one's collaborators set, a report's accept, or its private thread's read or answer, one discussion's opening, a mention scan's read, or a pull request's changed files, stand read, approval or landing. */
export class GhRefusedError extends Error {
  override readonly name = 'GhRefusedError';

  constructor(args: readonly string[]) {
    super(`teamrig only runs gh for its shipped issue queries, its two watch probes, to open, read, search, comment on, edit the body or a comment of, label, assign, close, reopen, move, link, type or set a field of an issue, to read a failed job's log, to read and re-run one CI run, to read a repository's open security advisories, set who collaborates on one, accept a report as a draft and answer in its private thread, to open a discussion, to read the posts that may mention a user, and to read, approve at its head or land one pull request, with the commits its heads carry and the files it changes: it refuses gh ${args.slice(0, 2).join(' ')} with these arguments`);
  }
}

/**
 * True for each fixed run the runner starts with stdin (isAllowedGh for one without): the four that send an issue's
 * text there, an issue's create, a comment, a body edit and a comment's edit, an advisory's collaborator lists
 * (T7373), a report's accept as a draft (T7616), an answer in its private thread (T8118) and a discussion's opening
 * (T7756), and nothing else.
 */
export function isAllowedGhCall(call: GhCall): boolean {
  if (call.input === undefined) {
    return isAllowedGh(call.args);
  }
  return isIssueCreate(call) || isIssueComment(call) || isIssueBodyEdit(call) || isCommentEdit(call) || isAdvisoryCollaboratorsEdit(call) || isAdvisoryAccept(call) || isAdvisoryComment(call) || isDiscussionCreate(call);
}

/**
 * True for each fixed command line the runner starts with no stdin, an area label's create among them; it also makes a
 * label a read label file named (isFileLabelCreate). An issue's create, comment or body edit is never one: those send
 * their text on stdin (isAllowedGhCall).
 */
export function isAllowedGh(args: readonly string[]): boolean {
  return (
    isIssueQuery(args) ||
    isCommentsRead(args) ||
    isCommentRead(args) ||
    isIssueClose(args) ||
    isIssueReopen(args) ||
    isIssueTransfer(args) ||
    isLabelAdd(args) ||
    isLabelRemove(args) ||
    isLabelRead(args) ||
    isLabelFileRead(args) ||
    isIssueRead(args) ||
    isPullRead(args) ||
    isIssueSearch(args) ||
    isIssueAssign(args) ||
    isIssueUnassign(args) ||
    isAssigneeRead(args) ||
    isIssueAssigneeRead(args) ||
    isUserRead(args) ||
    isViewerRead(args) ||
    isRepoRead(args) ||
    isLabelCreate(args) ||
    isAreaLabelCreate(args) ||
    isLinkAdd(args) ||
    isFieldValueSet(args) ||
    isIssueTypeSet(args) ||
    isSubIssueRemove(args) ||
    isWatchProbe(args) ||
    isJobLogRead(args) ||
    isRunRead(args) ||
    isJobRead(args) ||
    isRunRerun(args) ||
    isAdvisoryList(args) ||
    isAdvisoryThreadRead(args) ||
    isMentionRead(args) ||
    isReviewRead(args) ||
    isPullFilesRead(args) ||
    isPullStandRead(args) ||
    isPullCompareRead(args) ||
    isCommitRead(args) ||
    isPullApprove(args) ||
    isPullEnqueue(args) ||
    isPullMerge(args)
  );
}

/** The lists the mention scan pages through, each changed since a time: comments on issues and pull requests, inline review comments, and the issues and pull requests themselves for their bodies. */
export const MENTION_LISTS = ['issues/comments', 'pulls/comments', 'issues'] as const;
export type MentionList = (typeof MENTION_LISTS)[number];

/** A time as the scan sends it: whole seconds in UTC, which GitHub reads as ISO 8601. */
export const MENTION_SINCE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** `gh api repos/<owner>/<name>/<list>?since=<time>&sort=updated&direction=asc[&state=all]&per_page=100&page=<n>`: one page, oldest change first. */
export function mentionListArgs(repo: string, list: MentionList, since: string, page: number): string[] {
  const state = list === 'issues' ? '&state=all' : '';
  return ['api', `repos/${repo}/${list}?since=${since}&sort=updated&direction=asc${state}&per_page=${MENTION_PAGE_SIZE}&page=${page}`];
}

const MENTION_PATH = /^repos\/([^/]+\/[^/?]+)\/(issues\/comments|pulls\/comments|issues)\?since=([^&]+)&sort=updated&direction=asc(&state=all)?&per_page=100&page=([1-9][0-9]?)$/;

/**
 * True for a page of a mention list as mentionListArgs makes it and nothing more: one GET (no method, field, header
 * or other flag, so gh cannot write or read a file), a repository name, a since time of MENTION_SINCE, `state=all`
 * on the issues list only, and a page from 1 to MENTION_PAGES_MAX.
 */
export function isMentionRead(args: readonly string[]): boolean {
  const match = args.length === 2 && args[0] === 'api' ? MENTION_PATH.exec(args[1] ?? '') : null;
  if (match === null) {
    return false;
  }
  const page = Number(match[5]);
  return REPO_NAME.test(match[1] ?? '') && MENTION_SINCE.test(match[3] ?? '') && (match[4] !== undefined) === (match[2] === 'issues') && page <= MENTION_PAGES_MAX;
}

/** `gh api repos/<owner>/<name>/pulls/<number>/reviews?per_page=100`: one pull request's reviews, for their text. */
export function reviewListArgs(repo: string, number: number): string[] {
  return ['api', `repos/${repo}/pulls/${number}/reviews?per_page=${MENTION_PAGE_SIZE}`];
}

const REVIEW_PATH = /^repos\/([^/]+\/[^/?]+)\/pulls\/([1-9][0-9]{0,9})\/reviews\?per_page=100$/;

/** True for one pull request's reviews read as reviewListArgs makes it and nothing more: one GET, no method, field, header or flag. */
export function isReviewRead(args: readonly string[]): boolean {
  const match = args.length === 2 && args[0] === 'api' ? REVIEW_PATH.exec(args[1] ?? '') : null;
  return match !== null && REPO_NAME.test(match[1] ?? '');
}

/**
 * What gh reads from the environment in place of the host, account and settings teamrig chose: `GH_HOST` sends a run
 * to another host, these tokens stand in for the saved key, and `GH_CONFIG_DIR` names a folder of settings, such as a
 * socket gh sends its requests to. Every repository the connector reaches is on github.com through a saved key, so a
 * session's environment never steers where a run goes or as whom.
 */
const STEERING_VARIABLES: ReadonlySet<string> = new Set(['GH_HOST', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR']);

/**
 * The environment a gh run gets: the request's, less the variables that steer gh elsewhere (matched in any case, as
 * Windows reads them), with the host pinned to github.com and gh told never to prompt, as nobody is there to answer,
 * or to look for an update. `GH_TOKEN`, which carries the saved key, is kept.
 */
function ghRunEnv(env: Env): Env {
  const kept = Object.entries(env).filter(([name]) => !STEERING_VARIABLES.has(name.toUpperCase()));
  return { ...Object.fromEntries(kept), GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };
}

/**
 * The request body as the allow list read it, printed again: JSON.parse keeps the last of two equal keys and nothing
 * says GitHub's reader does, so the caller's own bytes could name one value to the check and another to GitHub.
 */
function checkedBody(input: string): string {
  const parsed: unknown = JSON.parse(input);
  return JSON.stringify(parsed);
}

/**
 * The gh runner over the program runner a connector is handed (plugin-api/connector.ts), which starts the
 * program with no shell, so an issue title or a repository name can never become a command, and holds each run to
 * the connector limits of time and output. This is the one way the GitHub code reaches `gh`: a command line off the
 * allow list is refused with GhRefusedError before `run` is asked, and gh runs in ghRunEnv's environment. It keeps
 * what each repository's label file named when it read one, so it makes only those labels beside its own. A request
 * body goes out as the check read it (checkedBody).
 */
export function ghRunnerOver(run: ProgramRunner): GhRunner {
  const labelFiles = new LabelFileReads();
  return {
    run: async (request) => {
      if (!isAllowedGhCall(request) && (request.input !== undefined || !isFileLabelCreate(request.args, labelFiles.of))) {
        throw new GhRefusedError(request.args);
      }
      const input = request.input === undefined ? {} : { input: checkedBody(request.input) };
      const result = await run({ program: GH_PROGRAM, args: request.args, ...input, env: ghRunEnv(request.env) });
      labelFiles.note(request.args, result);
      return result;
    },
  };
}
