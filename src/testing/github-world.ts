import type { CloseReason, IssueTarget } from '../plugin-api/index.ts';
import type { Filing, ImportListWorld, Listing, Remark, TrackerReadsWorld, TrackerWorld, WorldIssue } from '../conformance/index.ts';
import type { GhRequest, GhResult, GhRunner } from '../adapters/connectors/github/gh.ts';
import { LIST_PAGE_SIZE, LIST_QUERIES } from '../adapters/connectors/github/queries.ts';

/** One issue as the GitHub REST API holds it. */
interface GitHubIssue {
  readonly title: string;
  body: string;
  state: 'open' | 'closed';
  /** GitHub's own word (`completed`, `not_planned`, `duplicate`); null while open. */
  stateReason: string | null;
  labels: string[];
  assignees: string[];
  readonly comments: Remark[];
  /** When it closed, an ISO time; null while open. GitHub's closed list reads it, and its last change with it. */
  closedAt: string | null;
}

/** The login the fake is signed in as, which the comments the tracker posts are by. */
const VIEWER = 'the-signed-in-login';

/** When the comment at `at` of an issue was posted: a minute after the one before it. */
function postedAt(at: number): string {
  return new Date(Date.UTC(2026, 0, 1, 9, at)).toISOString();
}

/** The port's word for each `state_reason` GitHub keeps on a closed issue. */
const REASON_OF: ReadonlyMap<string, CloseReason> = new Map([
  ['completed', 'completed'],
  ['not_planned', 'not-planned'],
  ['duplicate', 'duplicate'],
]);

const NOT_FOUND: GhResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };

function ok(body: unknown = {}): GhResult {
  return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(body), stderr: '' };
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * The fields a JSON request body on stdin holds, as `gh api --input -` sends it: a string as one field, a list of
 * strings as one `key[]` field per item, as `-f key[]=` would name them; undefined for any other value or no JSON object.
 */
function inputFieldsOf(input: string | undefined): [string, string][] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input ?? '');
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const entries: readonly [string, unknown][] = Object.entries(parsed);
  const pairs: [string, string][] = [];
  for (const [key, value] of entries) {
    if (typeof value === 'string') {
      pairs.push([key, value]);
    } else if (isStringList(value)) {
      value.forEach((item) => pairs.push([`${key}[]`, item]));
    } else {
      return undefined;
    }
  }
  return pairs;
}

/**
 * The fields of a command line after its method, in order: its `-f`/`-F` pairs, or the JSON body on stdin when the
 * line is `--input -` alone; undefined when a pair is not `key=value` or the body is not one this fake reads.
 */
function fieldsOf(args: readonly string[], input: string | undefined): [string, string][] | undefined {
  if (args.length === 2 && args[0] === '--input' && args[1] === '-') {
    return inputFieldsOf(input);
  }
  const pairs: [string, string][] = [];
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at];
    const pair = args[at + 1];
    const equals = pair?.indexOf('=') ?? -1;
    if ((flag !== '-f' && flag !== '-F') || pair === undefined || equals < 1) {
      return undefined;
    }
    pairs.push([pair.slice(0, equals), pair.slice(equals + 1)]);
  }
  return pairs;
}

function valuesOf(fields: readonly [string, string][], key: string): string[] {
  return fields.filter(([name]) => name === key).map(([, value]) => value);
}

/** A search's query as the GitHub connector sends it: `repo:<r> "<term>"... is:issue|is:pr[ is:open|is:closed]`. */
const SEARCH_QUERY = /^repo:(\S+)((?: "[^"\s]+")+) is:(issue|pr)(?: is:(open|closed))?$/u;

interface SearchAsked {
  readonly repo: string;
  readonly terms: readonly string[];
  readonly pull: boolean;
  readonly state: 'open' | 'closed' | undefined;
  readonly perPage: number;
}

/** The search a `-f q=... -f per_page=N` pair asks for; undefined for a query this fake does not read. */
function searchAsked(fields: readonly [string, string][]): SearchAsked | undefined {
  const [q] = valuesOf(fields, 'q');
  const [perPage] = valuesOf(fields, 'per_page');
  const parts = SEARCH_QUERY.exec(q ?? '');
  if (parts === null || perPage === undefined || fields.length !== 2) {
    return undefined;
  }
  const [, repo = '', quoted = '', kind, state] = parts;
  return {
    repo,
    terms: quoted
      .trim()
      .split(' ')
      .map((term) => term.slice(1, -1).toLowerCase()),
    pull: kind === 'pr',
    state: state === 'open' || state === 'closed' ? state : undefined,
    perPage: Number(perPage),
  };
}

/**
 * One repository on GitHub, faked behind `gh api` as the GitHub connector calls it: the REST lines that open an issue,
 * comment on it, read its comments, replace its body (their text a JSON body on stdin, or `-f` fields), close it, add and take off its labels and assignees, and read a label;
 * and the GraphQL pages of its open and closed issues the import lists. It holds
 * what those lines change, as GitHub does, so the tracker contract reads the result past the port. GitHub's own
 * answers are kept where the contract can see them: a write on an issue it does not hold, and a label taken off an
 * issue that does not carry it, answer Not Found; a login that may not be assigned is left out with no error. Any
 * other line fails, so a spec sees a call this fake does not know.
 */
export class GitHubWorld implements GhRunner {
  /** Every command line run, in order. */
  readonly ran: (readonly string[])[] = [];
  private readonly issues = new Map<number, GitHubIssue>();
  private readonly labels = new Set<string>();
  private readonly people = new Set<string>();
  private last = 0;

  readonly repo: string;

  constructor(repo: string) {
    this.repo = repo;
  }

  run(request: GhRequest): Promise<GhResult> {
    this.ran.push(request.args);
    return Promise.resolve(this.answer(request.args, request.input));
  }

  /** The tracker contract's view of this repository. */
  world(): TrackerWorld {
    return {
      repo: this.repo,
      fileByHand: (title, body) => this.file(title, body, []),
      makeLabel: (name) => {
        this.labels.add(name);
      },
      addPerson: (login) => {
        this.people.add(login);
      },
      issue: (target): WorldIssue | undefined => {
        const held = target.repo === this.repo ? this.issues.get(target.number) : undefined;
        if (held === undefined) {
          return undefined;
        }
        const reason = held.stateReason === null ? undefined : REASON_OF.get(held.stateReason);
        return { title: held.title, body: held.body, state: held.state, reason, labels: [...held.labels], assignees: [...held.assignees], comments: held.comments.map(({ body }) => body) };
      },
    };
  }

  /** The tracker reads contract's view of this repository: issues a person files by hand, in any state, and comments. */
  readsWorld(): TrackerReadsWorld {
    return {
      repo: this.repo,
      file: (filing: Filing) => {
        const target = this.file(filing.title, filing.body, filing.labels ?? []);
        const held = this.issues.get(target.number);
        if (held !== undefined) {
          held.assignees = [...(filing.assignees ?? [])];
          if (filing.state === 'closed') {
            held.state = 'closed';
            held.stateReason = 'completed';
          }
        }
        return target;
      },
      remark: (target, comment) => {
        this.issues.get(target.number)?.comments.push(comment);
      },
    };
  }

  /**
   * The import list contract's view of this repository: issues a person files by hand, a closed one on its day
   * (closed at noon UTC, its last change then too), read back a GraphQL page of LIST_PAGE_SIZE at a time.
   */
  importWorld(): ImportListWorld {
    return {
      repo: this.repo,
      pageSize: LIST_PAGE_SIZE,
      file: (listing: Listing) => {
        const target = this.file(listing.title, listing.body, listing.labels ?? []);
        const held = this.issues.get(target.number);
        if (held !== undefined) {
          held.assignees = [...(listing.assignees ?? [])];
          if (listing.state === 'closed') {
            held.state = 'closed';
            held.stateReason = 'completed';
            held.closedAt = `${listing.closedOn ?? '2026-01-01'}T12:00:00Z`;
          }
        }
        return target;
      },
    };
  }

  private file(title: string, body: string, labels: readonly string[]): IssueTarget {
    this.last += 1;
    for (const label of labels) {
      // GitHub makes a label an issue is opened with when the repository lacks it.
      this.labels.add(label);
    }
    this.issues.set(this.last, { title, body, state: 'open', stateReason: null, labels: [...labels], assignees: [], comments: [], closedAt: null });
    return { repo: this.repo, number: this.last };
  }

  /**
   * One page of GitHub's issue search: the issues holding every term in their title or body, case aside, oldest first;
   * none for a search of pull requests, which this repository holds none of. `total_count` counts every match.
   */
  private search(asked: SearchAsked): GhResult {
    const matches =
      asked.repo !== this.repo || asked.pull
        ? []
        : [...this.issues].filter(([, issue]) => (asked.state === undefined || issue.state === asked.state) && asked.terms.every((term) => `${issue.title}\n${issue.body}`.toLowerCase().includes(term)));
    return ok({
      total_count: matches.length,
      items: matches.slice(0, asked.perPage).map(([number, issue]) => ({ number, title: issue.title, state: issue.state, repository_url: `https://api.github.com/repos/${this.repo}` })),
    });
  }

  /**
   * One page of the open or closed issue read (queries.ts), as `gh api graphql` prints it: the open ones oldest first,
   * the closed ones changed on or after `since` newest first, from the cursor `after` names. Another repository
   * answers as GitHub does, that it could not resolve it.
   */
  private issuePage(fields: readonly [string, string][], args: readonly string[]): GhResult {
    const [query] = valuesOf(fields, 'query');
    const [owner = '', name = '', after, since] = ['owner', 'name', 'after', 'since'].map((key) => valuesOf(fields, key)[0]);
    const list = LIST_QUERIES.find(({ text }) => text === query);
    if (list === undefined) {
      return this.unknown(args);
    }
    if (`${owner}/${name}` !== this.repo) {
      return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `GraphQL: Could not resolve to a Repository with the name '${owner}/${name}'. (repository)` };
    }
    const open = list.state === 'open';
    const wanted = [...this.issues].filter(([, issue]) => (open ? issue.state === 'open' : issue.state === 'closed' && (since === undefined || (issue.closedAt ?? '') >= since)));
    const ordered = open ? wanted : wanted.sort(([, a], [, b]) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''));
    const start = after === undefined ? 0 : Number(after);
    const end = start + list.size;
    const more = end < ordered.length;
    return ok({
      data: {
        repository: {
          issues: {
            pageInfo: { hasNextPage: more, endCursor: more ? String(end) : null },
            nodes: ordered.slice(start, end).map(([number, issue]) => this.issueNode(number, issue)),
          },
        },
      },
    });
  }

  /** One issue as the issue read's fields name it (queries.ts ISSUE_FIELDS), with no timeline, comment or linked pull. */
  private issueNode(number: number, issue: GitHubIssue): Record<string, unknown> {
    return {
      number,
      title: issue.title,
      body: issue.body,
      state: issue.state.toUpperCase(),
      stateReason: issue.stateReason?.toUpperCase() ?? null,
      url: `https://github.com/${this.repo}/issues/${String(number)}`,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: issue.closedAt ?? '2026-01-01T00:00:00Z',
      closedAt: issue.closedAt,
      lastEditedAt: null,
      authorAssociation: 'MEMBER',
      author: { __typename: 'User', login: 'ana' },
      labels: { nodes: issue.labels.map((label) => ({ name: label })) },
      assignees: { nodes: issue.assignees.map((login) => ({ login })) },
      timelineItems: { totalCount: 0, nodes: [] },
      comments: { nodes: [] },
      closedByPullRequestsReferences: { totalCount: 0 },
    };
  }

  private answer(args: readonly string[], input: string | undefined): GhResult {
    const [verb, path, xFlag, method, ...rest] = args;
    if (verb === 'api' && path === 'graphql') {
      const fields = fieldsOf(args.slice(2), input);
      return fields === undefined ? this.unknown(args) : this.issuePage(fields, args);
    }
    const fields = fieldsOf(rest, input);
    if (verb === 'api' && path === 'search/issues' && xFlag === '-X' && method === 'GET' && fields !== undefined) {
      const asked = searchAsked(fields);
      return asked === undefined ? this.unknown(args) : this.search(asked);
    }
    const base = `repos/${this.repo}/`;
    if (verb !== 'api' || path === undefined || !path.startsWith(base)) {
      return this.unknown(args);
    }
    const route = path.slice(base.length).split('/');
    if (route[0] === 'labels' && route.length === 2 && xFlag === undefined) {
      return this.labels.has(decodeURIComponent(route[1] ?? '')) ? ok({ name: route[1] }) : NOT_FOUND;
    }
    if (route[0] !== 'issues' || xFlag !== '-X' || method === undefined || fields === undefined) {
      return this.unknown(args);
    }
    if (route.length === 1 && method === 'POST') {
      const [title] = valuesOf(fields, 'title');
      const [body] = valuesOf(fields, 'body');
      return title === undefined || body === undefined ? this.unknown(args) : ok({ number: this.file(title, body, valuesOf(fields, 'labels[]')).number });
    }
    const issue = this.issues.get(Number(route[1]));
    if (issue === undefined) {
      return NOT_FOUND;
    }
    return this.onIssue(issue, route.slice(2), method, fields) ?? this.unknown(args);
  }

  /** A line on one held issue, by the rest of its path; undefined for one this fake does not know. */
  private onIssue(issue: GitHubIssue, route: readonly string[], method: string, fields: readonly [string, string][]): GhResult | undefined {
    const [what, item] = route;
    if (what === undefined && method === 'GET') {
      return ok({
        title: issue.title,
        body: issue.body === '' ? null : issue.body,
        state: issue.state,
        labels: issue.labels.map((name) => ({ name })),
        assignees: issue.assignees.map((login) => ({ login })),
      });
    }
    if (what === undefined && method === 'PATCH') {
      const [body] = valuesOf(fields, 'body');
      issue.body = body ?? issue.body;
      if (valuesOf(fields, 'state').includes('closed')) {
        issue.state = 'closed';
        issue.stateReason = valuesOf(fields, 'state_reason')[0] ?? 'completed';
        issue.closedAt = new Date().toISOString();
      }
      return ok();
    }
    if (what === 'comments' && item === undefined && method === 'GET') {
      const [since = ''] = valuesOf(fields, 'since');
      const [perPage = '30'] = valuesOf(fields, 'per_page');
      const listed = issue.comments.map(({ by, body }, at) => ({ body, created_at: postedAt(at), author_association: 'NONE', user: { login: by, type: 'User' } }));
      return ok(listed.filter((comment) => Date.parse(comment.created_at) >= Date.parse(since)).slice(0, Number(perPage)));
    }
    if (what === 'comments' && method === 'POST') {
      const [body] = valuesOf(fields, 'body');
      if (body === undefined) {
        return undefined;
      }
      issue.comments.push({ by: VIEWER, body });
      return ok();
    }
    if (what === 'labels' && item === undefined && method === 'POST') {
      const given = valuesOf(fields, 'labels[]');
      given.forEach((label) => this.labels.add(label));
      issue.labels = [...new Set([...issue.labels, ...given])];
      return ok();
    }
    if (what === 'labels' && item !== undefined && method === 'DELETE') {
      const label = decodeURIComponent(item);
      if (!issue.labels.includes(label)) {
        return NOT_FOUND;
      }
      issue.labels = issue.labels.filter((each) => each !== label);
      return ok();
    }
    if (what === 'assignees' && method === 'POST') {
      const may = valuesOf(fields, 'assignees[]').filter((login) => this.people.has(login));
      issue.assignees = [...new Set([...issue.assignees, ...may])];
      return ok();
    }
    if (what === 'assignees' && method === 'DELETE') {
      const off = valuesOf(fields, 'assignees[]');
      issue.assignees = issue.assignees.filter((login) => !off.includes(login));
      return ok();
    }
    return undefined;
  }

  private unknown(args: readonly string[]): GhResult {
    return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `the fake GitHub does not know: gh ${args.join(' ')}` };
  }
}
