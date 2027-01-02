/**
 * The only GraphQL texts teamrig sends to GitHub: reads of a repository's issues, their lists in one text per page
 * size (LIST_QUERIES), of its pull requests, a page at a time, and of its discussion categories. gh.ts refuses a `gh api graphql` run whose query is not one of these word for word, so a query never writes (no
 * mutation) and never reads past the fields below.
 */

/** Issues one page of the links and fields reads holds: GitHub's largest page. */
export const ISSUE_PAGE_SIZE = 100;

/**
 * Issues one page of the open and closed lists holds, largest first. GitHub gives a response about 310 timeline events
 * over all its issues (measured, not documented) and silently leaves out the rest, so a list reads fewer issues a page
 * than the other reads, and a page that came back cut is read again at the next size down (issues.ts readWhole).
 */
export const LIST_PAGE_SIZES = [50, 10, 1] as const;
export type ListPageSize = (typeof LIST_PAGE_SIZES)[number];

/** The page size a list starts at, and goes back to after a cut page. */
export const LIST_PAGE_SIZE: ListPageSize = LIST_PAGE_SIZES[0];

/** Label and title-change events kept per issue, newest last: enough to find who last put a label on. */
export const TIMELINE_EVENTS = 30;

/**
 * The flag for a raw string field. Never `-F`: gh reads a `-F` value starting with `@` from a file and turns
 * `true` or a number into JSON, so an outside value could change what gets sent.
 */
export const RAW_FIELD = '-f';

/** Comments kept per issue, newest last: enough to see who spoke last for the response clock (src/sync/clock.ts). */
export const COMMENTS_READ = 20;

/**
 * One issue: what the task is made from, and who wrote it, labelled it and edited it, which decides trust; when it
 * was opened and when each newest comment was posted by whom, which runs the response clock and points the claim
 * pass at the issues to read; and how many open pull requests close it, which keeps a claim from running out. Never
 * a comment's text: only the claim pass reads it, one bounded page per issue (gh.ts commentsReadArgs). The timeline's
 * `totalCount` tells a page whose events GitHub cut (issues.ts timelinesCut).
 */
const ISSUE_FIELDS = `number title body state stateReason url createdAt updatedAt closedAt lastEditedAt authorAssociation
        author { __typename login }
        labels(first: 100) { nodes { name } }
        assignees(first: 100) { nodes { login } }
        timelineItems(itemTypes: [LABELED_EVENT, RENAMED_TITLE_EVENT], last: ${TIMELINE_EVENTS}) {
          totalCount
          nodes { __typename ... on LabeledEvent { createdAt actor { __typename login } label { name } } ... on RenamedTitleEvent { createdAt } }
        }
        comments(last: ${COMMENTS_READ}) { nodes { createdAt authorAssociation author { __typename login } } }
        closedByPullRequestsReferences(first: 1) { totalCount }`;

/** Every open issue, oldest first, `size` a page. */
function openIssuesQuery(size: ListPageSize): string {
  return `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(states: [OPEN], first: ${size}, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ${ISSUE_FIELDS}
      }
    }
  }
}`;
}

/** Closed issues changed on or after `$since`, newest change first, `size` a page; the reader keeps those closed since then. */
function closedIssuesQuery(size: ListPageSize): string {
  return `query($owner: String!, $name: String!, $after: String, $since: DateTime) {
  repository(owner: $owner, name: $name) {
    issues(states: [CLOSED], first: ${size}, after: $after, filterBy: {since: $since}, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ${ISSUE_FIELDS}
      }
    }
  }
}`;
}

/** One text of an issue list: which issues it reads, and how many a page. */
export interface ListQuery {
  readonly state: 'open' | 'closed';
  readonly size: ListPageSize;
  readonly text: string;
}

/** Every text of the two issue lists: one per page size, as the size is part of the text gh.ts matches. */
export const LIST_QUERIES: readonly ListQuery[] = LIST_PAGE_SIZES.flatMap((size): ListQuery[] => [
  { state: 'open', size, text: openIssuesQuery(size) },
  { state: 'closed', size, text: closedIssuesQuery(size) },
]);

/** The two lists at the page size they start at. */
export const OPEN_ISSUES_QUERY = openIssuesQuery(LIST_PAGE_SIZE);
export const CLOSED_ISSUES_QUERY = closedIssuesQuery(LIST_PAGE_SIZE);

/** Blockers read per issue: past this many, a link already there may be added again, which GitHub refuses. */
export const BLOCKERS_PER_ISSUE = 50;

/**
 * Every issue in any state, oldest first, with what issue links need: its number, the id a link write names, its
 * parent and the issues it is blocked by, each with its repository. The id is `fullDatabaseId`, a string: issue ids
 * passed 2^31, past the 32-bit Int that GraphQL's `databaseId` is typed as.
 */
export const ISSUE_LINKS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: ${ISSUE_PAGE_SIZE}, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number fullDatabaseId
        parent { number repository { nameWithOwner } }
        blockedBy(first: ${BLOCKERS_PER_ISSUE}) { nodes { number repository { nameWithOwner } } }
      }
    }
  }
}`;

/** Issue fields and issue types one read names, and field values per issue: past any organization's few. */
export const FIELDS_READ = 25;

/**
 * Every open issue, oldest first, with what the field push compares (issues/field-push.ts): its type and the value
 * of each of its fields; and with each page, the repository's fields (each one's kind by its type name, its id a
 * write names, a single-select's options) and its issue types. No text of an issue beside its fields.
 * `numberValue` is an alias: a number value's `value` is a Float where the others' are a String.
 */
export const ISSUE_FIELDS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issueTypes(first: ${FIELDS_READ}) { nodes { name isEnabled } }
    issueFields(first: ${FIELDS_READ}) {
      nodes { __typename ... on IssueFieldCommon { name fullDatabaseId } ... on IssueFieldSingleSelect { options { name } } }
    }
    issues(states: [OPEN], first: ${ISSUE_PAGE_SIZE}, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        issueType { name }
        issueFieldValues(first: ${FIELDS_READ}) {
          nodes {
            __typename
            ... on IssueFieldValueCommon { field { ... on IssueFieldCommon { name } } }
            ... on IssueFieldDateValue { value }
            ... on IssueFieldNumberValue { numberValue: value }
            ... on IssueFieldTextValue { value }
            ... on IssueFieldSingleSelectValue { value }
          }
        }
      }
    }
  }
}`;

/** Pull requests one page reads: fewer than issues, as each also reads its last commit's check rollup. */
export const PULL_PAGE_SIZE = 50;
/** Checks of a pull request's last commit one read names: enough for a CI matrix, few enough to keep a page small. */
export const CHECK_CONTEXTS = 20;
/** Issues a pull request closes that one read names: a change rarely closes more, and each adds to the page's cost. */
export const CLOSING_REFS = 5;

/**
 * What both pull request reads get of one: no body and no comment text, only what tells a monitor that something
 * happened to it, and who opened it from where (`isCrossRepository`: a fork). Its last commit gives its sha, so a
 * failure is told once for it (sync/pull-news.ts), and each check run of that commit gives its name, how it ended and
 * its id (an Actions job's id), so a failed one's log can be read (pulls.ts). When each ran, a status context's state
 * and whether the list was cut tell a head whose only failures are cancelled jobs (pulls.ts cancelledOnlyOf). The
 * issues it closes once merged route its news to the tasks holding them, whatever its branch is named. With `open`
 * (the open read only: the changed read also pages merged and closed ones, which never become threads), its newest
 * comments and reviews give only when and by whom, so the response clock sees who spoke last (clock.ts). The open read
 * also asks whether it stands in the merge queue and who switched auto-merge on, as only an open one can still land.
 */
function pullNode(open: boolean): string {
  const openFields = open
    ? `
        comments(last: ${COMMENTS_READ}) { nodes { createdAt authorAssociation author { __typename login } } }
        reviews(last: ${COMMENTS_READ}) { nodes { submittedAt authorAssociation author { __typename login } } }
        mergeQueueEntry { enqueuedAt } autoMergeRequest { enabledAt enabledBy { __typename login } }`
    : '';
  return `nodes {
        number title url state isDraft createdAt updatedAt closedAt mergedAt authorAssociation
        author { __typename login }${openFields}
        headRefName isCrossRepository mergeable reviewDecision
        closingIssuesReferences(first: ${CLOSING_REFS}) { nodes { number repository { nameWithOwner } } }
        commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: ${CHECK_CONTEXTS}) { pageInfo { hasNextPage } nodes { __typename ... on CheckRun { name conclusion databaseId startedAt completedAt } ... on StatusContext { state } } } } } } }
      }`;
}

/**
 * Pull requests in any state, the most recently changed first, so a reader stops at the first one changed before
 * the last read: what opened, merged or closed since then.
 */
export const PULL_REQUESTS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: ${PULL_PAGE_SIZE}, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      ${pullNode(false)}
    }
  }
}`;

/**
 * Every open pull request, the most recently changed first. Read in full at each run: GitHub does not move
 * `updatedAt` when a pull request starts to conflict because its base moved, so only reading each open one again
 * sees that, and a finished check run with it.
 */
export const OPEN_PULLS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: ${PULL_PAGE_SIZE}, after: $after, states: [OPEN], orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      ${pullNode(true)}
    }
  }
}`;

/** Branches one read of the pull requests branches head names (T6932): each one aliased connection of the query. */
export const BRANCH_PULLS_BATCH = 25;

/** Pull requests one branch's read lists: a branch heads few; one heading more reads as having an open one (branch-pulls.ts). */
export const PULLS_PER_HEAD = 20;

/** The variable each branch of a branch-pulls read goes in: `h0` to `h24`. */
export const HEAD_VARIABLES: readonly string[] = Array.from({ length: BRANCH_PULLS_BATCH }, (_, index) => `h${String(index)}`);

/**
 * The pull requests in any state each of up to BRANCH_PULLS_BATCH branches heads, as `branch prune` reads them before
 * it deletes a branch on the remote: only each one's state and whether it comes from a fork, the newest change first.
 * Every variable is required, so a read of fewer branches repeats its last one rather than leave one out, which GitHub
 * would read as no head at all: every pull request of the repository.
 */
export const BRANCH_PULLS_QUERY = `query($owner: String!, $name: String!, ${HEAD_VARIABLES.map((head) => `$${head}: String!`).join(', ')}) {
  repository(owner: $owner, name: $name) {
${HEAD_VARIABLES.map((head) => `    ${head}: pullRequests(headRefName: $${head}, first: ${PULLS_PER_HEAD}, states: [OPEN, MERGED, CLOSED], orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { state isCrossRepository } }`).join('\n')}
  }
}`;

/** The arguments for one read of the pull requests `heads` head in `owner/name`; `heads` holds BRANCH_PULLS_BATCH names. */
export function branchPullsArgs(owner: string, name: string, heads: readonly string[]): string[] {
  return ['api', 'graphql', ...field('query', BRANCH_PULLS_QUERY), ...field('owner', owner), ...field('name', name), ...HEAD_VARIABLES.flatMap((head, index) => field(head, heads[index] ?? ''))];
}

/**
 * A repository's node id, whether its discussions are on, and their categories, as a discussion's opening reads them.
 * One page holds them all: GitHub keeps at most 25 categories in a repository.
 */
export const DISCUSSION_CATEGORIES_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    id
    hasDiscussionsEnabled
    discussionCategories(first: 100) { nodes { id name } }
  }
}`;

/** The arguments for the read of the discussion categories of `owner/name`. */
export function discussionCategoriesArgs(owner: string, name: string): string[] {
  return ['api', 'graphql', ...field('query', DISCUSSION_CATEGORIES_QUERY), ...field('owner', owner), ...field('name', name)];
}

/** Each shipped text with the variables it declares: gh.ts runs a query only with these, each at most once. */
export const QUERY_VARIABLES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [DISCUSSION_CATEGORIES_QUERY, new Set(['owner', 'name'])],
  [BRANCH_PULLS_QUERY, new Set(['owner', 'name', ...HEAD_VARIABLES])],
  ...LIST_QUERIES.map(({ state, text }): [string, ReadonlySet<string>] => [text, new Set(['owner', 'name', 'after', ...(state === 'closed' ? ['since'] : [])])]),
  [ISSUE_LINKS_QUERY, new Set(['owner', 'name', 'after'])],
  [ISSUE_FIELDS_QUERY, new Set(['owner', 'name', 'after'])],
  [PULL_REQUESTS_QUERY, new Set(['owner', 'name', 'after'])],
  [OPEN_PULLS_QUERY, new Set(['owner', 'name', 'after'])],
]);

/** Which page of which repository a read asks for: `after` is the cursor the page before ended on. */
export interface PageVariables {
  readonly owner: string;
  readonly name: string;
  readonly after: string | undefined;
}

/** The arguments for one page of open issues, `size` of them. */
export function openPageArgs(page: PageVariables, size: ListPageSize = LIST_PAGE_SIZE): string[] {
  return pageArgs(openIssuesQuery(size), page, []);
}

/** The arguments for one page of every issue's links. */
export function linksPageArgs(page: PageVariables): string[] {
  return pageArgs(ISSUE_LINKS_QUERY, page, []);
}

/** The arguments for one page of open issues with their fields and type, and the repository's fields and types. */
export function fieldsPageArgs(page: PageVariables): string[] {
  return pageArgs(ISSUE_FIELDS_QUERY, page, []);
}

/** The arguments for one page of closed issues changed on or after `since`, an ISO time, `size` of them. */
export function closedPageArgs(page: PageVariables, since: string, size: ListPageSize = LIST_PAGE_SIZE): string[] {
  return pageArgs(closedIssuesQuery(size), page, field('since', since));
}

/** The arguments for one page of pull requests in any state (`changed`) or of the open ones, the most recently changed first. */
export function pullPageArgs(page: PageVariables, read: PullRead): string[] {
  return pageArgs(read === 'open' ? OPEN_PULLS_QUERY : PULL_REQUESTS_QUERY, page, []);
}

/** Which pull requests a read takes: the open ones, or those in any state changed since a time. */
export type PullRead = 'open' | 'changed';

function pageArgs(query: string, page: PageVariables, extra: readonly string[]): string[] {
  const after = page.after === undefined ? [] : field('after', page.after);
  return ['api', 'graphql', ...field('query', query), ...field('owner', page.owner), ...field('name', page.name), ...after, ...extra];
}

function field(key: string, value: string): string[] {
  return [RAW_FIELD, `${key}=${value}`];
}
