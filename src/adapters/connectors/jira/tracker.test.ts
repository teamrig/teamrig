import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { outsideText, SEARCH_PAGE, stampCredit, type HostIssue, type HttpRequest, type JsonRecord, type SiteTrust } from '../../../plugin-api/index.ts';
import { connectorDeps } from '../../../testing/adapter-deps.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import { assertSameHeld } from '../../../testing/held-texts.ts';
import { heldIssue, type GivenIssue } from '../../../testing/host-issue.ts';
import { draftOf, labelPostOf, postOf } from '../../../testing/open-post-gate.ts';
import { textAdf } from './adf.ts';
import { JiraClient } from './client.ts';
import type { JiraProjectEntry } from './config.ts';
import { NOT_BUILT } from './declaration.ts';
import { CLASSIC_RUN_WARNING, CLASSIC_SAVE_WARNING } from './sign-in.ts';
import { accessLine, BULK_KEYS, COMMENT_PAGE, jiraCommentId, JiraTracker, LISTED_MISSING, LISTED_TYPES, MAX_PAGES, PAGE_SIZE } from './tracker.ts';

const API = 'https://acme.atlassian.net/rest/api/3';
const SEARCH = `${API}/search/jql`;
const REPO = 'acme/eng';
const TARGET = { repo: REPO, number: 12 };
const ISSUE = `${API}/issue/ENG-12`;
const CREDENTIAL = 'teamrig-jira-acme';
const NOT_A_PROJECT = '"acme" is not a Jira project: write it as <site>/<project key>, the site being the name before .atlassian.net';
const NO_ISSUE = 'Jira has no issue ENG-12 on acme (acme/eng#12), or the sign-in may not see it';
const NOT_A_LIST = "Jira's answer to the search of acme/eng did not read as a list of issues";
const LIST_FIELDS = ['summary', 'description', 'status', 'resolution', 'labels', 'assignee', 'reporter', 'updated', 'created', 'resolutiondate', 'statuscategorychangedate', 'comment', 'security'];

interface Kit {
  readonly tracker: JiraTracker;
  readonly http: FakeHttp;
}

/** The public-project guard's read of project ENG, sent with no sign-in. */
const GUARD = `${API}/project/ENG`;

interface KitOptions {
  readonly stamp?: boolean;
  /** Whether the site's credential is saved; it is unless false. */
  readonly saved?: boolean;
  /** The issue type the team's config names. */
  readonly issueType?: string;
  /** The site the team's config names. */
  readonly site?: string;
  /** The account ids the team's config counts as its people. */
  readonly people?: readonly string[];
  /** The team's trust rule; left out, the Jira defaults alone. */
  readonly trust?: SiteTrust;
  /** The projects the team's config names, each with its pick. */
  readonly projects?: readonly JiraProjectEntry[];
  /** The status the guard's unsigned read of ENG gets: 404 (closed) unless set, `failed` for no answer. */
  readonly guard?: number | 'failed';
}

/** A tracker of site `acme`, set up as `options` say. */
function kit(options: KitOptions = {}): Kit {
  const http = new FakeHttp();
  const guard = options.guard ?? 404;
  if (guard === 'failed') {
    http.failsOn('GET', GUARD, 'acme could not be reached');
  } else {
    http.answers('GET', GUARD, guard);
  }
  const credentials = options.saved === false ? new FakeCredentials() : new FakeCredentials().saves(CREDENTIAL, 'someone@example.com:the-token');
  const client = new JiraClient(http, credentials, connectorDeps().scanner, () => Promise.resolve(), () => 0, 'classic-token');
  const config = { site: options.site, issueType: options.issueType, people: options.people ?? [], projects: options.projects ?? [], ...(options.trust === undefined ? {} : { trust: options.trust }) };
  return { tracker: new JiraTracker(client, options.stamp ?? false, config), http };
}

function parsedJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return value;
}

/** The requests sent signed in: every one but the public-project guard's, which a spec of its own asserts. */
function signed(http: FakeHttp): HttpRequest[] {
  return http.requests.filter((request) => request.headers?.['authorization'] !== undefined);
}

/** Each signed request sent: its method, its path under the API root, and its body when it had one. */
function sent(http: FakeHttp): unknown[][] {
  return signed(http).map((request) => {
    const body = 'body' in request ? request.body : undefined;
    return [request.method, request.url.slice(API.length), ...(body === undefined ? [] : [parsedJson(body)])];
  });
}

function failed(reason: string): { kind: 'failed'; reason: string } {
  return { kind: 'failed', reason };
}

/** An issue as Jira's search gives it: open, with a title, no security level and nothing else, then `fields`. */
function jiraIssue(key: string, fields: JsonRecord = {}): JsonRecord {
  return { id: '10001', key, fields: { summary: 'A title', status: { statusCategory: { key: 'new' } }, security: null, ...fields } };
}

/** The line a list prints for project ENG when the guard's read of it was `given` what it names. */
function openLine(given: string): string {
  return `anyone may browse ENG: its read without a sign-in ${given}, so the default inside is not applied; set connectors.jira.trust.projects.ENG.inside`;
}

/** The trust rule's verdict on an issue with no reporter. */
const ANONYMOUS = { trusted: false, why: 'the reporter is anonymous or hidden', failed: undefined } as const;

/** The issue `jiraIssue` reads as, then `over`. */
function hostIssue(number: number, over: Partial<GivenIssue> = {}): HostIssue {
  return heldIssue({
    repo: REPO,
    number,
    title: 'A title',
    body: '',
    state: 'open',
    stateReason: '',
    labels: [],
    assignees: [],
    url: `https://acme.atlassian.net/browse/ENG-${number}`,
    updatedAt: undefined,
    closedAt: undefined,
    lastEditedAt: undefined,
    authorAssociation: '',
    author: '',
    authorName: '',
    authorKind: '',
    labelEvents: [],
    renamedAt: undefined,
    createdAt: undefined,
    comments: [],
    linkedPulls: 0,
    ruled: ANONYMOUS,
    ...over,
  });
}

/** One page of a search: its issues, and the token of the next page when there is one. */
function page(issues: readonly unknown[], next?: string): string {
  return JSON.stringify({ issues, ...(next === undefined ? {} : { nextPageToken: next }) });
}

/** A document of one paragraph of one line. */
function doc(text: string): JsonRecord {
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

const CLOSED = { statusCategory: { key: 'done' } };
const CREDIT = stampCredit();
/** The made-with footer as the paragraph a stamped write ends with. */
const CREDIT_PARAGRAPH = {
  type: 'paragraph',
  content: [
    { type: 'text', text: 'Made with ' },
    { type: 'text', text: CREDIT.name, marks: [{ type: 'link', attrs: { href: CREDIT.link } }] },
    { type: 'text', text: ` ${CREDIT.version}` },
  ],
};

describe('reaching a Jira project', () => {
  it('says which saved sign-in each use goes through, the site as its scope', async () => {
    const { tracker, http } = kit();
    assert.equal(tracker.name, 'Jira');
    assert.deepEqual(await tracker.reach(REPO, 'read'), { kind: 'reached', access: `acme: read with the classic API token saved as ${CREDENTIAL}. ${CLASSIC_RUN_WARNING}`, scope: 'acme' });
    assert.deepEqual(await tracker.reach(REPO, 'open'), { kind: 'reached', access: `acme: opens issues with the classic API token saved as ${CREDENTIAL}. ${CLASSIC_RUN_WARNING}`, scope: 'acme' });
    assert.deepEqual(await tracker.reach(REPO, 'write'), { kind: 'reached', access: `acme: writes with the classic API token saved as ${CREDENTIAL}. ${CLASSIC_RUN_WARNING}`, scope: 'acme' });
    assert.deepEqual(http.requests, []);
  });

  it('is unreachable for a repo that names no project, and for a site with no saved credential', async () => {
    assert.deepEqual(await kit().tracker.reach('acme', 'read'), { kind: 'unreachable', reason: NOT_A_PROJECT });
    assert.deepEqual(await kit({ saved: false }).tracker.reach(REPO, 'read'), {
      kind: 'unreachable',
      reason: `the test store holds no credential ${CREDENTIAL}: ${CLASSIC_SAVE_WARNING}. To keep it, save the account's e-mail, a colon and its classic API token with save ${CREDENTIAL}`,
    });
  });
});

describe('the ACCESS line of a sign-in (T5922)', () => {
  it('names a scoped token plainly, and a classic one with security\x27s warning on every use', () => {
    assert.equal(accessLine('acme', 'read', 'scoped-token'), `acme: read with the scoped API token saved as ${CREDENTIAL}`);
    assert.equal(accessLine('acme', 'write', 'scoped-token'), `acme: writes with the scoped API token saved as ${CREDENTIAL}`);
    for (const use of ['read', 'open', 'write'] as const) {
      assert.ok(accessLine('acme', use, 'classic-token').endsWith(`saved as ${CREDENTIAL}. ${CLASSIC_RUN_WARNING}`), use);
      assert.ok(!accessLine('acme', use, 'scoped-token').includes(CLASSIC_RUN_WARNING), use);
    }
  });
});

describe('listing a Jira project', () => {
  it('asks one search for the open issues and those closed since the day before, and reads each field', async () => {
    const { tracker, http } = kit({ guard: 200 });
    const issue = jiraIssue('ENG-12', {
      summary: 'Fix the login',
      description: doc('It fails.'),
      status: { statusCategory: { key: 'indeterminate' } },
      labels: ['bug', 'p1'],
      assignee: { accountId: 'a-assignee', accountType: 'atlassian' },
      reporter: { accountId: 'a-reporter', accountType: 'atlassian', displayName: 'Dana Reporter' },
      updated: '2026-11-20T15:48:00.000+0200',
      created: '2026-11-18T09:00:00.000+0200',
      comment: {
        comments: [
          { created: '2026-11-19T12:00:00.000+0200', author: { accountId: 'a-app', accountType: 'app' } },
          { created: '2026-11-19T10:00:00.000+0200', author: { accountId: 'a-customer', accountType: 'customer' } },
          { created: 'no time' },
          'not a comment',
          { created: '2026-11-19T11:00:00.000+0200', author: { accountId: 'a-other', accountType: 'something new' } },
          { created: '2026-11-19T13:00:00.000+0200' },
        ],
      },
    });
    http.answers('POST', SEARCH, 200, page([issue]));
    assertSameHeld(await tracker.list(REPO, '2026-11-10'), {
      kind: 'listed',
      cut: false,
      issues: [
        hostIssue(12, {
          title: 'Fix the login',
          body: 'It fails.',
          labels: ['bug', 'p1'],
          assignees: ['a-assignee'],
          updatedAt: '2026-11-20T13:48:00.000Z',
          author: 'a-reporter',
          authorName: 'Dana Reporter',
          authorKind: 'User',
          createdAt: '2026-11-18T07:00:00.000Z',
          comments: [
            { at: '2026-11-19T08:00:00.000Z', login: 'a-customer', authorAssociation: '', authorKind: 'User' },
            { at: '2026-11-19T09:00:00.000Z', login: 'a-other', authorAssociation: '', authorKind: '' },
            { at: '2026-11-19T10:00:00.000Z', login: 'a-app', authorAssociation: '', authorKind: 'Bot' },
            { at: '2026-11-19T11:00:00.000Z', login: '', authorAssociation: '', authorKind: '' },
          ],
          ruled: {
            trusted: false,
            why: 'anyone may browse the project, so the default inside is not applied; set connectors.jira.trust.projects.ENG.inside',
            failed: undefined,
          },
        }),
      ],
      notes: [openLine('was answered 200')],
    });
    assert.deepEqual(sent(http), [
      ['POST', '/search/jql', { jql: 'project = "ENG" AND (statusCategory != Done OR statusCategoryChangedDate >= "2026-11-09")', fields: LIST_FIELDS, maxResults: PAGE_SIZE }],
    ]);
  });

  it('reads an issue as closed by its status category, and keeps the closed ones from the UTC day on', async () => {
    const { tracker, http } = kit();
    http.answers(
      'POST',
      SEARCH,
      200,
      page([
        jiraIssue('ENG-1', { status: CLOSED, statuscategorychangedate: '2026-11-10T01:59:59.000+0200' }),
        jiraIssue('ENG-2', { status: CLOSED, resolution: { name: 'Done' }, statuscategorychangedate: '2026-11-10T02:00:00.000+0200', resolutiondate: '2026-11-11T02:00:00.000+0200' }),
        jiraIssue('ENG-3', { status: CLOSED, resolutiondate: '2026-11-12T10:00:00.000+0000' }),
        jiraIssue('ENG-4', { status: CLOSED, resolution: {} }),
        jiraIssue('ENG-8', { status: CLOSED, resolution: { name: "Won't Do" } }),
        jiraIssue('ENG-9', { status: CLOSED, resolution: { name: 'Shipped' } }),
        jiraIssue('ENG-5', { resolution: { name: 'Done' } }),
        jiraIssue('ENG-6', { status: {} }),
        jiraIssue('ENG-7', { status: 'no status' }),
      ]),
    );
    assertSameHeld(await tracker.list(REPO, '2026-11-10'), {
      kind: 'listed',
      cut: false,
      issues: [
        hostIssue(2, { state: 'closed', stateReason: 'COMPLETED', closedAt: '2026-11-10T00:00:00.000Z' }),
        hostIssue(3, { state: 'closed', closedAt: '2026-11-12T10:00:00.000Z' }),
        hostIssue(4, { state: 'closed' }),
        hostIssue(8, { state: 'closed', stateReason: 'NOT_PLANNED' }),
        hostIssue(9, { state: 'closed', stateReason: 'Shipped' }),
        hostIssue(5),
        hostIssue(6),
        hostIssue(7),
      ],
      notes: [],
    });
  });

  it('reads every page, sending each next page its token', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1')], 't1')).answers('POST', SEARCH, 200, page([jiraIssue('ENG-2')], ''));
    const list = await tracker.list(REPO, '2026-11-10');
    assertSameHeld(list, { kind: 'listed', issues: [hostIssue(1), hostIssue(2)], notes: [], cut: false });
    assert.deepEqual(
      sent(http).map(([, , body]) => (typeof body === 'object' && body !== null && 'nextPageToken' in body ? body.nextPageToken : undefined)),
      [undefined, 't1'],
    );
  });

  it('stops at its page bound and says the list may leave some out', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([], 'more'));
    assert.deepEqual(await tracker.list(REPO, '2026-11-10'), { kind: 'listed', issues: [], notes: [`the list reached ${MAX_PAGES * PAGE_SIZE} issues, so it may leave some out`], cut: true });
    assert.equal(signed(http).length, MAX_PAGES);
  });

  it('leaves out what does not read as an issue of the project, and says how many', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page(['text', { key: 'OPS-3', fields: {} }, { key: 'ENG-7' }, { fields: {} }, jiraIssue('ENG-8')]));
    assertSameHeld(await tracker.list(REPO, '2026-11-10'), {
      kind: 'listed',
      cut: false,
      issues: [hostIssue(8)],
      notes: ['4 item(s) Jira listed did not read as issues of ENG and were left out'],
    });
  });

  it('gives nothing of a project when a page fails or is no list', async () => {
    const later = kit();
    later.http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1')], 't1')).answers('POST', SEARCH, 500);
    assert.deepEqual(await later.tracker.list(REPO, '2026-11-10'), failed('Jira answered 500'));
    for (const [status, body] of [
      [200, '{"total":0}'],
      [200, '[]'],
      [404, ''],
    ] as const) {
      const { tracker, http } = kit();
      http.answers('POST', SEARCH, status, body);
      assert.deepEqual(await tracker.list(REPO, '2026-11-10'), failed(NOT_A_LIST));
    }
  });

  it('refuses a repo that names no project and a day that is none, sending nothing', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.list('acme', '2026-11-10'), failed(NOT_A_PROJECT));
    assert.deepEqual(await tracker.list(REPO, 'yesterday'), failed('"yesterday" is not a day (YYYY-MM-DD)'));
    assert.deepEqual(await tracker.list(REPO, '2026-99-99'), failed('"2026-99-99" is not a day (YYYY-MM-DD)'));
    assert.deepEqual(http.requests, []);
  });
});

describe('listing a Jira project in an import scope (T5013)', () => {
  const MYSELF = `${API}/myself`;
  const BULK = `${API}/issue/bulkfetch`;
  const BASE = 'project = "ENG" AND (statusCategory != Done OR statusCategoryChangedDate >= "2026-11-09")';
  const TEAM = { all: false, assigned: 'team', labels: ['teamrig'] } as const;

  it("asks one search for the signed-in account's, the people's and the labelled issues, and names the people", async () => {
    const { tracker, http } = kit({ people: ['p-config'] });
    http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', SEARCH, 200, page([jiraIssue('ENG-1')]));
    assertSameHeld(await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: ['p-asked'], held: [1] }), {
      kind: 'listed',
      issues: [hostIssue(1)],
      notes: [],
      cut: false,
      people: ['p-asked', 'p-config', 'me'],
    });
    assert.deepEqual(sent(http), [
      ['GET', '/myself'],
      ['POST', '/search/jql', { jql: `${BASE} AND (assignee in (currentUser(), "p-asked", "p-config") OR labels in ("teamrig"))`, fields: LIST_FIELDS, maxResults: PAGE_SIZE }],
    ]);
  });

  it('reads the signed-in account once per site, across lists', async () => {
    const { tracker, http } = kit();
    http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', SEARCH, 200, page([]));
    await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [] });
    await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [] });
    assert.equal(sent(http).filter(([, path]) => path === '/myself').length, 1);
  });

  it('says the list was cut when its search stopped at the page bound, so the adds read "at least"', async () => {
    const { tracker, http } = kit();
    http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', SEARCH, 200, page([], 'more'));
    assert.deepEqual(await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [] }), {
      kind: 'listed',
      issues: [],
      notes: [`the list reached ${MAX_PAGES * PAGE_SIZE} issues, so it may leave some out`],
      cut: true,
      people: ['me'],
    });
    assert.equal(sent(http).filter(([, path]) => path === '/search/jql').length, MAX_PAGES);
  });

  it('reads the held issues the search left out by key, whatever their close day, and names the keys Jira did not give', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', MYSELF, 200, '{"accountId":"me"}')
      .answers('POST', SEARCH, 200, page([jiraIssue('ENG-1')]))
      .answers('POST', BULK, 200, JSON.stringify({ issues: [jiraIssue('ENG-3', { status: CLOSED, statuscategorychangedate: '2026-01-01T00:00:00.000+0000' }), 'text'], issueErrors: [] }));
    assertSameHeld(await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [1, 3, 4, 3] }), {
      kind: 'listed',
      issues: [hostIssue(1), hostIssue(3, { state: 'closed', closedAt: '2026-01-01T00:00:00.000Z' })],
      notes: [
        "Jira gave no issue for 1 held key(s), deleted, moved or out of the sign-in's sight: ENG-4",
        '1 held item(s) Jira gave did not read as issues of ENG and were left out',
      ],
      cut: false,
      people: ['me'],
    });
    assert.deepEqual(sent(http).slice(2), [['POST', '/issue/bulkfetch', { issueIdsOrKeys: ['ENG-3', 'ENG-4'], fields: LIST_FIELDS }]]);
  });

  it('reads held keys in batches of the bulk bound, and counts past the keys a note names', async () => {
    const { tracker, http } = kit();
    http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', SEARCH, 200, page([])).answers('POST', BULK, 200, '{"issues":[]}');
    const held = Array.from({ length: BULK_KEYS + 1 }, (_, index) => index + 1);
    const list = await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held });
    const named = held
      .slice(0, LISTED_MISSING)
      .map((number) => `ENG-${number}`)
      .join(', ');
    assert.deepEqual(list, {
      kind: 'listed',
      issues: [],
      notes: [`Jira gave no issue for ${BULK_KEYS + 1} held key(s), deleted, moved or out of the sign-in's sight: ${named} and ${BULK_KEYS + 1 - LISTED_MISSING} more`],
      cut: false,
      people: ['me'],
    });
    const batches = sent(http)
      .filter(([, path]) => path === '/issue/bulkfetch')
      .map(([, , body]) => (typeof body === 'object' && body !== null && 'issueIdsOrKeys' in body && Array.isArray(body.issueIdsOrKeys) ? body.issueIdsOrKeys.length : 0));
    assert.deepEqual(batches, [BULK_KEYS, 1]);
  });

  it('searches nothing for a scope with no assignee and no label, reading only the held issues', async () => {
    const { tracker, http } = kit();
    http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', BULK, 200, JSON.stringify({ issues: [jiraIssue('ENG-2')] }));
    assertSameHeld(await tracker.list(REPO, '2026-11-10', { scope: { all: false, assigned: 'none', labels: [] }, people: [], held: [2] }), {
      kind: 'listed',
      issues: [hostIssue(2)],
      notes: [],
      cut: false,
      people: ['me'],
    });
    assert.deepEqual(
      sent(http).map(([method, path]) => `${String(method)} ${String(path)}`),
      ['GET /myself', 'POST /issue/bulkfetch'],
    );
  });

  it('lists the whole project, with no read of the account, for a scope of all', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1')]));
    assertSameHeld(await tracker.list(REPO, '2026-11-10', { scope: { ...TEAM, all: true }, people: [], held: [9] }), { kind: 'listed', issues: [hostIssue(1)], notes: [], cut: false });
    assert.deepEqual(sent(http), [['POST', '/search/jql', { jql: BASE, fields: LIST_FIELDS, maxResults: PAGE_SIZE }]]);
  });

  it('gives nothing when the account, a label, the search or the held read fails', async () => {
    const noAccount = kit();
    noAccount.http.answers('GET', MYSELF, 200, '{}');
    assert.deepEqual(await noAccount.tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [] }), failed("Jira's answer on acme names no account for the sign-in"));

    const badLabel = kit();
    badLabel.http.answers('GET', MYSELF, 200, '{"accountId":"me"}');
    assert.deepEqual(
      await badLabel.tracker.list(REPO, '2026-11-10', { scope: { ...TEAM, labels: ['a\nb'] }, people: [], held: [] }),
      failed('the label "a\\nb" cannot be searched in Jira: it holds a control character'),
    );
    assert.equal(signed(badLabel.http).length, 1);

    const badSearch = kit();
    badSearch.http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', SEARCH, 500);
    assert.deepEqual(await badSearch.tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [1] }), failed('Jira answered 500'));

    const NOT_HELD = "Jira's answer to the read of acme/eng's held issues did not read as a list of issues";
    for (const [status, body, reason] of [
      [500, '', 'Jira answered 500'],
      [200, '{"issueErrors":[]}', NOT_HELD],
      [404, '', NOT_HELD],
    ] as const) {
      const { tracker, http } = kit();
      http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', SEARCH, 200, page([])).answers('POST', BULK, status, body);
      assert.deepEqual(await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [1] }), failed(reason), `${status} ${body}`);
    }
  });

  const OPS_JQL = 'component = "Platform (core)" AND status != Done';

  it("searches a project by its JQL pick in place of the scope's people and labels, reads the held ones it left out, and names the pick (T5917)", async () => {
    const { tracker, http } = kit({ projects: [{ key: 'ENG', pick: { jql: OPS_JQL } }] });
    http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1')])).answers('POST', BULK, 200, JSON.stringify({ issues: [jiraIssue('ENG-5')] }));
    assertSameHeld(await tracker.list(REPO, '2026-11-10', { scope: TEAM, people: ['p-asked'], held: [1, 5] }), {
      kind: 'listed',
      issues: [hostIssue(1), hostIssue(5)],
      notes: [],
      cut: false,
      pick: `jql ${OPS_JQL}`,
    });
    assert.deepEqual(sent(http), [
      ['POST', '/search/jql', { jql: `${BASE} AND (${OPS_JQL})`, fields: LIST_FIELDS, maxResults: PAGE_SIZE }],
      ['POST', '/issue/bulkfetch', { issueIdsOrKeys: ['ENG-5'], fields: LIST_FIELDS }],
    ]);
  });

  it("keeps the scope's search for a project with no pick, and the whole project for a scope of all, beside another project's pick (T5917)", async () => {
    const other = kit({ projects: [{ key: 'ENG', pick: undefined }, { key: 'OPS', pick: { jql: OPS_JQL } }] });
    other.http.answers('GET', MYSELF, 200, '{"accountId":"me"}').answers('POST', SEARCH, 200, page([]));
    assert.deepEqual(await other.tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [] }), { kind: 'listed', issues: [], notes: [], cut: false, people: ['me'] });
    assert.deepEqual(sent(other.http).at(-1), ['POST', '/search/jql', { jql: `${BASE} AND (assignee in (currentUser()) OR labels in ("teamrig"))`, fields: LIST_FIELDS, maxResults: PAGE_SIZE }]);

    const all = kit({ projects: [{ key: 'ENG', pick: { jql: OPS_JQL } }] });
    all.http.answers('POST', SEARCH, 200, page([]));
    assert.deepEqual(await all.tracker.list(REPO, '2026-11-10', { scope: { ...TEAM, all: true }, people: [], held: [] }), { kind: 'listed', issues: [], notes: [], cut: false });
    assert.deepEqual(sent(all.http), [['POST', '/search/jql', { jql: BASE, fields: LIST_FIELDS, maxResults: PAGE_SIZE }]]);
  });

  it('gives nothing when the search by a pick fails (T5917)', async () => {
    const badSearch = kit({ projects: [{ key: 'ENG', pick: { jql: OPS_JQL } }] });
    badSearch.http.answers('POST', SEARCH, 500);
    assert.deepEqual(await badSearch.tracker.list(REPO, '2026-11-10', { scope: TEAM, people: [], held: [1] }), failed('Jira answered 500'));
  });
});

describe('searching a Jira project (T4860)', () => {
  const ALL = { words: 'login fails', state: 'all', kind: 'all' } as const;

  it('asks one page of the project for issues whose text holds the words, and reads each one found', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-12', { summary: 'Login fails' }), jiraIssue('ENG-3', { status: CLOSED })]));
    assertSameHeld(await tracker.search.searchIssues(REPO, ALL), {
      kind: 'found',
      issues: [
        { target: { repo: REPO, number: 12 }, title: outsideText('Login fails'), state: 'open', pull: false },
        { target: { repo: REPO, number: 3 }, title: outsideText('A title'), state: 'closed', pull: false },
      ],
      more: false,
    });
    assert.deepEqual(sent(http), [['POST', '/search/jql', { jql: 'project = "ENG" AND text ~ "login fails"', fields: ['summary', 'status', 'security'], maxResults: SEARCH_PAGE }]]);
  });

  it('quotes the words as one JQL string, so a quote or a backslash adds no clause', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([]));
    await tracker.search.searchIssues(REPO, { ...ALL, words: 'a" OR project = "SECRET \\' });
    assert.deepEqual(sent(http), [['POST', '/search/jql', { jql: 'project = "ENG" AND text ~ "a\\" OR project = \\"SECRET \\\\"', fields: ['summary', 'status', 'security'], maxResults: SEARCH_PAGE }]]);
  });

  it('adds the status category of a state', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([])).answers('POST', SEARCH, 200, page([]));
    await tracker.search.searchIssues(REPO, { ...ALL, state: 'open', kind: 'issue' });
    await tracker.search.searchIssues(REPO, { ...ALL, state: 'closed' });
    assert.deepEqual(
      sent(http).map((request) => request[2]),
      [
        { jql: 'project = "ENG" AND text ~ "login fails" AND statusCategory != Done', fields: ['summary', 'status', 'security'], maxResults: SEARCH_PAGE },
        { jql: 'project = "ENG" AND text ~ "login fails" AND statusCategory = Done', fields: ['summary', 'status', 'security'], maxResults: SEARCH_PAGE },
      ],
    );
  });

  it('finds no pull request, since a Jira issue is never one, and sends nothing', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.search.searchIssues(REPO, { ...ALL, kind: 'pull' }), { kind: 'found', issues: [], more: false });
    assert.deepEqual(sent(http), []);
  });

  it('says there is more when a page follows or an item did not read, leaving that item out', async () => {
    const next = kit();
    next.http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1')], 't1'));
    assertSameHeld(await next.tracker.search.searchIssues(REPO, ALL), { kind: 'found', issues: [{ target: { repo: REPO, number: 1 }, title: outsideText('A title'), state: 'open', pull: false }], more: true });
    const odd = kit();
    odd.http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1'), jiraIssue('OTHER-2'), { key: 'ENG-3' }, 'not an issue']));
    assertSameHeld(await odd.tracker.search.searchIssues(REPO, ALL), { kind: 'found', issues: [{ target: { repo: REPO, number: 1 }, title: outsideText('A title'), state: 'open', pull: false }], more: true });
  });

  it('fails on words with a control character, unsent, and on a failed or unreadable answer', async () => {
    const control = kit();
    assert.deepEqual(await control.tracker.search.searchIssues(REPO, { ...ALL, words: 'a\nb' }), failed('the words of a Jira search cannot hold a control character'));
    assert.deepEqual(sent(control.http), []);
    const broken = kit();
    broken.http.answers('POST', SEARCH, 500).answers('POST', SEARCH, 200, '{}');
    assert.deepEqual(await broken.tracker.search.searchIssues(REPO, ALL), failed('Jira answered 500'));
    assert.deepEqual(await broken.tracker.search.searchIssues(REPO, ALL), failed(NOT_A_LIST));
    assert.deepEqual(await kit().tracker.search.searchIssues('acme', ALL), failed(NOT_A_PROJECT));
  });
});

describe("judging a listed Jira issue's trust (T5012)", () => {
  const COLLEAGUE = { accountId: 'colleague', accountType: 'atlassian' };
  const CUSTOMER = { accountId: 'customer-1', accountType: 'customer' };
  const CHANGELOG = `${API}/issue/ENG-1/changelog?startAt=0&maxResults=100`;
  const WRITTEN: SiteTrust = { inside: [{ kind: 'accountType', types: ['atlassian'] }], never: [{ kind: 'accounts', ids: ['banned'] }], edits: undefined, projects: new Map() };

  const HELD_BACK = { trusted: false, why: 'anyone may browse the project, so the default inside is not applied; set connectors.jira.trust.projects.ENG.inside', failed: undefined } as const;

  it('holds the default inside back on a project the guard finds open, with one line naming the key to set and no history read', async () => {
    for (const [guard, given] of [
      [200, 'was answered 200'],
      [302, 'was answered 302'],
      [429, 'was answered 429'],
      [500, 'was answered 500'],
      ['failed', 'got no answer'],
    ] as const) {
      const { tracker, http } = kit({ guard });
      http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1', { reporter: COLLEAGUE })]));
      const listed = await tracker.list(REPO, '2026-11-10');
      assert.deepEqual(listed.kind === 'listed' ? [listed.issues.map((issue) => issue.ruled), listed.notes] : listed, [[HELD_BACK], [openLine(given)]], String(guard));
      assert.deepEqual(sent(http).map(([method, path]) => `${method} ${String(path)}`), ['POST /search/jql'], String(guard));
    }
  });

  it('applies the default inside on a project the unsigned read is turned away from (401, 403, 404), then reads the history', async () => {
    for (const guard of [401, 403, 404]) {
      const { tracker, http } = kit({ guard });
      http
        .answers('POST', SEARCH, 200, page([jiraIssue('ENG-1', { reporter: COLLEAGUE }), jiraIssue('ENG-2', { reporter: CUSTOMER })]))
        .answers('GET', CHANGELOG, 200, JSON.stringify({ values: [], isLast: true }));
      const listed = await tracker.list(REPO, '2026-11-10');
      assert.deepEqual(listed.kind === 'listed' ? [listed.issues.map((issue) => issue.ruled), listed.notes] : listed, [
        [
          { trusted: true, why: 'the reporter matches inside (accountType atlassian)' },
          { trusted: false, why: 'the reporter (customer account) matches no inside', failed: undefined },
        ],
        [],
      ], String(guard));
      assert.deepEqual(sent(http).map(([method, path]) => `${method} ${String(path)}`), ['POST /search/jql', 'GET /issue/ENG-1/changelog?startAt=0&maxResults=100'], String(guard));
    }
  });

  it('sends the guard read with no sign-in, once a run however often the project is listed', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([]));
    await tracker.list(REPO, '2026-11-10');
    await tracker.list(REPO, '2026-11-10');
    assert.deepEqual(http.requests.filter((request) => request.url === GUARD), [{ method: 'GET', url: GUARD, headers: { accept: 'application/json' } }]);
  });

  it('makes no guard read when the team wrote an inside, for the site or the project', async () => {
    const own: SiteTrust = { inside: undefined, never: [], edits: undefined, projects: new Map([['ENG', { inside: [{ kind: 'accounts', ids: ['colleague'] }], never: [], edits: 'any' }]]) };
    for (const trust of [WRITTEN, own]) {
      const { tracker, http } = kit({ trust });
      http.answers('POST', SEARCH, 200, page([])).answers('GET', CHANGELOG, 200, JSON.stringify({ values: [], isLast: true }));
      assert.deepEqual(await tracker.list(REPO, '2026-11-10'), { kind: 'listed', issues: [], notes: [], cut: false });
      assert.deepEqual(http.requests.filter((request) => request.url === GUARD), []);
    }
  });

  it("applies a written inside and never, reading the history of the inside reporters' issues only", async () => {
    const { tracker, http } = kit({ trust: WRITTEN });
    http
      .answers('POST', SEARCH, 200, page([jiraIssue('ENG-1', { reporter: COLLEAGUE }), jiraIssue('ENG-2', { reporter: CUSTOMER }), jiraIssue('ENG-3', { reporter: { accountId: 'banned', accountType: 'atlassian' } })]))
      .answers('GET', CHANGELOG, 200, JSON.stringify({ values: [{ author: COLLEAGUE, items: [{ field: 'summary', fieldId: 'summary' }] }], isLast: true }));
    const listed = await tracker.list(REPO, '2026-11-10');
    assert.deepEqual(listed.kind === 'listed' ? listed.issues.map((issue) => [issue.number, issue.author, issue.ruled]) : listed, [
      [1, 'colleague', { trusted: true, why: 'the reporter matches inside (accountType atlassian)' }],
      [2, 'customer-1', { trusted: false, why: 'the reporter (customer account) matches no inside', failed: undefined }],
      [3, 'banned', { trusted: false, why: 'the reporter matches never (accounts banned)', failed: undefined }],
    ]);
    assert.deepEqual(sent(http).map(([method, path]) => `${method} ${String(path)}`), ['POST /search/jql', 'GET /issue/ENG-1/changelog?startAt=0&maxResults=100']);
  });

  it('judges a held issue read by key the same way', async () => {
    const { tracker, http } = kit({ trust: WRITTEN });
    http
      .answers('GET', `${API}/myself`, 200, '{"accountId":"me"}')
      .answers('POST', SEARCH, 200, page([]))
      .answers('POST', `${API}/issue/bulkfetch`, 200, JSON.stringify({ issues: [jiraIssue('ENG-1', { reporter: COLLEAGUE })] }))
      .answers('GET', CHANGELOG, 500);
    const listed = await tracker.list(REPO, '2026-11-10', { scope: { all: false, assigned: 'team', labels: [] }, people: [], held: [1] });
    const ruled = listed.kind === 'listed' ? listed.issues[0]?.ruled : undefined;
    assert.equal(ruled?.trusted, false);
    assert.match(ruled !== undefined && !ruled.trusted ? (ruled.failed ?? '') : '', /^the edit history read failed: Jira answered 500/);
  });
});

describe('a Jira issue limited by a security level (T7802)', () => {
  const BULK = `${API}/issue/bulkfetch`;
  const LEVEL = { id: '10000', name: 'Leads only' };
  const REQUEST = { scope: { all: false, assigned: 'none', labels: [] }, people: [], held: [3, 4, 5] } as const;
  const ALL = { words: 'login', state: 'all', kind: 'all' } as const;
  const THREAD = `${ISSUE}?fields=summary,description,status,labels,assignee,security`;
  const ID = `${ISSUE}?fields=security`;
  const LIMITED = failed('ENG-12 is limited to some people by its Jira security level, or Jira did not say it has none, so teamrig does not read it');

  /** An issue as a site that leaves the level out of every answer gives it. */
  function unsaid(key: string, more: JsonRecord = {}): JsonRecord {
    return { id: '10001', key, fields: { summary: 'A title', status: { statusCategory: { key: 'new' } }, ...more } };
  }

  /** The search that settles the levels of `keys`, as it is sent. */
  function settling(...keys: string[]): unknown[] {
    return ['POST', '/search/jql', { jql: `key in (${keys.map((key) => `"${key}"`).join(', ')}) AND level is EMPTY`, fields: ['security'], maxResults: PAGE_SIZE }];
  }

  it('is left out of a list, which says how many and names none, its history never read', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1'), jiraIssue('ENG-2', { summary: 'The leak', security: LEVEL, reporter: { accountId: 'a1', accountType: 'atlassian' } })]));
    const list = await tracker.list(REPO, '2026-11-10');
    assertSameHeld(list, { kind: 'listed', issues: [hostIssue(1)], notes: ['1 issue(s) limited by a Jira security level were left out'], cut: false });
    assert.equal(signed(http).length, 1);
  });

  it('is no longer read once restricted after its import, and is counted, not named among the keys Jira did not give', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', `${API}/myself`, 200, '{"accountId":"me"}')
      .answers('POST', BULK, 200, JSON.stringify({ issues: [jiraIssue('ENG-3'), jiraIssue('ENG-4')] }))
      .answers('POST', BULK, 200, JSON.stringify({ issues: [jiraIssue('ENG-3'), jiraIssue('ENG-4', { security: LEVEL })] }));
    const gone = "Jira gave no issue for 1 held key(s), deleted, moved or out of the sign-in's sight: ENG-5";
    assertSameHeld(await tracker.list(REPO, '2026-11-10', REQUEST), { kind: 'listed', issues: [hostIssue(3), hostIssue(4)], notes: [gone], cut: false, people: ['me'] });
    assertSameHeld(await tracker.list(REPO, '2026-11-10', REQUEST), {
      kind: 'listed',
      issues: [hostIssue(3)],
      notes: [gone, '1 issue(s) limited by a Jira security level were left out'],
      cut: false,
      people: ['me'],
    });
  });

  it('is counted once when the search and the held keys both name it, and not read again by key', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', `${API}/myself`, 200, '{"accountId":"me"}')
      .answers('POST', SEARCH, 200, page([jiraIssue('ENG-3', { security: LEVEL })]))
      .answers('POST', BULK, 200, JSON.stringify({ issues: [jiraIssue('ENG-4', { security: LEVEL }), jiraIssue('ENG-5')] }));
    assertSameHeld(await tracker.list(REPO, '2026-11-10', { ...REQUEST, scope: { ...REQUEST.scope, labels: ['teamrig'] } }), {
      kind: 'listed',
      issues: [hostIssue(5)],
      notes: ['2 issue(s) limited by a Jira security level were left out'],
      cut: false,
      people: ['me'],
    });
    assert.deepEqual(sent(http).at(-1), ['POST', '/issue/bulkfetch', { issueIdsOrKeys: ['ENG-4', 'ENG-5'], fields: LIST_FIELDS }]);
  });

  it('is settled by one search of a page\x27s keys when the answer leaves the level out, and left out when that search does not give it back', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([unsaid('ENG-1'), jiraIssue('ENG-2'), unsaid('ENG-3')])).answers('POST', SEARCH, 200, page([{ key: 'ENG-1' }, { key: 'OPS-3' }, 'text']));
    assertSameHeld(await tracker.list(REPO, '2026-11-10'), {
      kind: 'listed',
      issues: [hostIssue(1), hostIssue(2)],
      notes: ['1 issue(s) limited by a Jira security level were left out'],
      cut: false,
    });
    assert.deepEqual(sent(http).slice(1), [settling('ENG-1', 'ENG-3')]);
  });

  it('settles the held keys the same way, over each page of the settling search', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', `${API}/myself`, 200, '{"accountId":"me"}')
      .answers('POST', BULK, 200, JSON.stringify({ issues: [unsaid('ENG-3'), unsaid('ENG-4'), unsaid('ENG-5')] }))
      .answers('POST', SEARCH, 200, page([{ key: 'ENG-3' }], 't1'))
      .answers('POST', SEARCH, 200, page([{ key: 'ENG-5' }]));
    const list = await tracker.list(REPO, '2026-11-10', REQUEST);
    assertSameHeld(list, { kind: 'listed', issues: [hostIssue(3), hostIssue(5)], notes: ['1 issue(s) limited by a Jira security level were left out'], cut: false, people: ['me'] });
  });

  it('gives nothing of a project whose settling search fails, so nothing is judged on a guess', async () => {
    const listed = kit();
    listed.http.answers('POST', SEARCH, 200, page([unsaid('ENG-1')])).answers('POST', SEARCH, 500);
    assert.deepEqual(await listed.tracker.list(REPO, '2026-11-10'), failed('Jira answered 500'));
    const held = kit();
    held.http.answers('GET', `${API}/myself`, 200, '{"accountId":"me"}').answers('POST', BULK, 200, JSON.stringify({ issues: [unsaid('ENG-3')] })).answers('POST', SEARCH, 200, '{}');
    assert.deepEqual(await held.tracker.list(REPO, '2026-11-10', REQUEST), failed(NOT_A_LIST));
  });

  it('is not found by a search, its level said or left out', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([jiraIssue('ENG-1'), jiraIssue('ENG-2', { security: LEVEL }), unsaid('ENG-3'), unsaid('ENG-4')])).answers('POST', SEARCH, 200, page([{ key: 'ENG-4' }]));
    assertSameHeld(await tracker.search.searchIssues(REPO, ALL), {
      kind: 'found',
      issues: [1, 4].map((number) => ({ target: { repo: REPO, number }, title: outsideText('A title'), state: 'open', pull: false })),
      more: false,
    });
    const broken = kit();
    broken.http.answers('POST', SEARCH, 200, page([unsaid('ENG-1')])).answers('POST', SEARCH, 500);
    assert.deepEqual(await broken.tracker.search.searchIssues(REPO, ALL), failed('Jira answered 500'));
  });

  it('is not read by its key, as a thread or for its id, and the failure says why', async () => {
    const { tracker, http } = kit();
    http.answers('GET', THREAD, 200, JSON.stringify(jiraIssue('ENG-12', { labels: [], security: LEVEL }))).answers('GET', ID, 200, JSON.stringify(jiraIssue('ENG-12', { security: LEVEL })));
    assert.deepEqual(await tracker.thread(TARGET), LIMITED);
    assert.deepEqual(await tracker.issueId(TARGET), LIMITED);
    assert.equal(sent(http).length, 2);
  });

  it('never has its comments asked for, its level said, settled by a search or not settled', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', ID, 200, JSON.stringify(jiraIssue('ENG-12', { security: LEVEL })))
      .answers('GET', ID, 200, JSON.stringify(unsaid('ENG-12')))
      .answers('GET', ID, 200, JSON.stringify(unsaid('ENG-12')))
      .answers('POST', SEARCH, 200, page([]))
      .answers('POST', SEARCH, 500);
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), LIMITED);
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), LIMITED);
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), failed('Jira answered 500'));
    const level = ['GET', '/issue/ENG-12?fields=security'];
    assert.deepEqual(sent(http), [level, level, settling('ENG-12'), level, settling('ENG-12')]);
  });

  it('is read by its key when the level is left out and the settling search gives it back, and not otherwise', async () => {
    const { tracker, http } = kit();
    http.answers('GET', THREAD, 200, JSON.stringify(unsaid('ENG-12', { labels: [] }))).answers('GET', ID, 200, '{"id":"10042","key":"ENG-12"}');
    http.answers('POST', SEARCH, 200, page([{ key: 'ENG-12' }])).answers('POST', SEARCH, 200, page([{ key: 'ENG-12' }])).answers('POST', SEARCH, 200, page([])).answers('POST', SEARCH, 200, page([])).answers('POST', SEARCH, 500);
    assert.equal((await tracker.thread(TARGET)).kind, 'read');
    assert.deepEqual(await tracker.issueId(TARGET), { kind: 'found', id: 10042 });
    assert.deepEqual(await tracker.thread(TARGET), LIMITED);
    assert.deepEqual(await tracker.issueId(TARGET), LIMITED);
    assert.deepEqual(await tracker.thread(TARGET), failed('Jira answered 500'));
    assert.deepEqual(sent(http)[1], settling('ENG-12'));
  });
});

describe('watching a Jira project', () => {
  const NEWEST = page([{ id: '10042', key: 'ENG-42', fields: { updated: '2026-11-20T15:48:00.000+0200' } }]);
  const MARK = '10042@2026-11-20T15:48:00.000+0200';

  it('reads empty marks as changed, by one search of the issue changed last', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, NEWEST);
    assert.deepEqual(await tracker.watch(REPO, new Map()), { kind: 'changed', marks: new Map([['newest', MARK]]) });
    assert.deepEqual(sent(http), [['POST', '/search/jql', { jql: 'project = "ENG" ORDER BY updated DESC', fields: ['updated'], maxResults: 1 }]]);
  });

  it('is unchanged while the same issue is the newest at the same time, and changed once either moves', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, NEWEST);
    assert.deepEqual(await tracker.watch(REPO, new Map([['newest', MARK]])), { kind: 'unchanged' });
    assert.deepEqual(await tracker.watch(REPO, new Map([['newest', '10042@2026-11-20T15:00:00.000+0200']])), { kind: 'changed', marks: new Map([['newest', MARK]]) });
    assert.deepEqual(await tracker.watch(REPO, new Map([['newest', 'none']])), { kind: 'changed', marks: new Map([['newest', MARK]]) });
  });

  it('marks a project with no issue, so its first issue is a change', async () => {
    const { tracker, http } = kit();
    http.answers('POST', SEARCH, 200, page([]));
    assert.deepEqual(await tracker.watch(REPO, new Map([['newest', 'none']])), { kind: 'unchanged' });
    assert.deepEqual(await tracker.watch(REPO, new Map([['newest', MARK]])), { kind: 'changed', marks: new Map([['newest', 'none']]) });
  });

  it('fails when the look fails or names no newest issue', async () => {
    const NO_TIME = failed("Jira's answer for acme/eng names no time for the issue changed last");
    for (const newest of ['text', { fields: { updated: 'now' } }, { id: '10042' }, { id: '10042', fields: {} }]) {
      const { tracker, http } = kit();
      http.answers('POST', SEARCH, 200, page([newest]));
      assert.deepEqual(await tracker.watch(REPO, new Map()), NO_TIME);
    }
    const { tracker, http } = kit();
    http.failsOn('POST', SEARCH, 'the network is down');
    assert.deepEqual(await tracker.watch(REPO, new Map()), failed('Jira gave no answer: the network is down'));
    assert.deepEqual(await tracker.watch('acme', new Map()), failed(NOT_A_PROJECT));
  });
});

describe('writing text on a Jira issue', () => {
  it('posts a comment as plain paragraphs', async () => {
    const { tracker, http } = kit();
    http.answers('POST', `${ISSUE}/comment`, 201, '{"id":"1"}');
    assert.deepEqual(await tracker.comment(TARGET, postOf('First line\nsecond\n\nNext part')), { kind: 'done' });
    assert.deepEqual(sent(http), [
      [
        'POST',
        '/issue/ENG-12/comment',
        {
          body: {
            type: 'doc',
            version: 1,
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'First line' }, { type: 'hardBreak' }, { type: 'text', text: 'second' }] },
              { type: 'paragraph', content: [{ type: 'text', text: 'Next part' }] },
            ],
          },
        },
      ],
    ]);
  });

  it('ends a comment and a description with the made-with footer when the stamp is on', async () => {
    const { tracker, http } = kit({ stamp: true });
    http.answers('POST', `${ISSUE}/comment`, 201, '{"id":"1"}').answers('PUT', ISSUE, 204);
    assert.deepEqual(await tracker.comment(TARGET, postOf('Done.')), { kind: 'done' });
    assert.deepEqual(await tracker.editBody(TARGET, postOf('The plan.', 'issue')), { kind: 'done' });
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: 'Done.' }] };
    const plan = { type: 'paragraph', content: [{ type: 'text', text: 'The plan.' }] };
    assert.deepEqual(sent(http), [
      ['POST', '/issue/ENG-12/comment', { body: { type: 'doc', version: 1, content: [paragraph, CREDIT_PARAGRAPH] } }],
      ['PUT', '/issue/ENG-12', { fields: { description: { type: 'doc', version: 1, content: [plan, CREDIT_PARAGRAPH] } } }],
    ]);
  });

  it('refuses an empty comment before any request, stamped or not', async () => {
    for (const stamp of [false, true]) {
      const { tracker, http } = kit({ stamp });
      // The gate passes no blank comment, so the blank text is one of the kind that may be empty.
      assert.deepEqual(await tracker.comment(TARGET, postOf(' \n\n', 'label-description')), failed('an empty comment is not posted'));
      assert.deepEqual(http.requests, []);
    }
  });

  it('replaces a description, an empty one too', async () => {
    const { tracker, http } = kit();
    http.answers('PUT', ISSUE, 204);
    assert.deepEqual(await tracker.editBody(TARGET, postOf('The plan.', 'issue')), { kind: 'done' });
    // The gate passes no blank body, so the empty text is one of the kind that may be empty.
    assert.deepEqual(await tracker.editBody(TARGET, postOf('', 'label-description')), { kind: 'done' });
    assert.deepEqual(sent(http), [
      ['PUT', '/issue/ENG-12', { fields: { description: doc('The plan.') } }],
      ['PUT', '/issue/ENG-12', { fields: { description: { type: 'doc', version: 1, content: [] } } }],
    ]);
  });

  it('fails a write on an issue Jira does not show, naming it, and passes on why another write failed', async () => {
    const { tracker, http } = kit();
    http.answers('POST', `${ISSUE}/comment`, 404).answers('PUT', ISSUE, 403, '{"errorMessages":["You may not edit this issue."]}');
    assert.deepEqual(await tracker.comment(TARGET, postOf('Done.')), failed(NO_ISSUE));
    assert.deepEqual(await tracker.editBody(TARGET, postOf('The plan.', 'issue')), failed('Jira answered 403: You may not edit this issue.'));
    assert.deepEqual(await tracker.comment({ repo: 'acme', number: 12 }, postOf('Done.')), failed(NOT_A_PROJECT));
    assert.equal(http.requests.length, 2);
  });
});

describe('editing a posted comment of a Jira issue (T5081)', () => {
  const COMMENT = `${ISSUE}/comment/10041`;

  it('reads a comment id from its digits or a Jira comment link, and nothing else', () => {
    assert.equal(jiraCommentId(' 10041 '), '10041');
    assert.equal(jiraCommentId('https://acme.atlassian.net/browse/ENG-12?focusedCommentId=10041'), '10041');
    assert.equal(jiraCommentId('https://acme.atlassian.net/browse/ENG-12?focusedCommentId=10041&page=x#comment-10041'), '10041');
    for (const text of ['0041', 'x', '', 'https://acme.atlassian.net/browse/ENG-12', 'http://acme.atlassian.net/browse/ENG-12?focusedCommentId=1', 'https://acme.atlassian.net/jira/ENG-12?focusedCommentId=1', 'https://acme.atlassian.net/browse/ENG-12?focusedCommentId=1x']) {
      assert.equal(jiraCommentId(text), undefined, text);
    }
  });

  it("reads a comment on the issue's own comment path for its author's account and text, missing when Jira does not show it", async () => {
    const { tracker, http } = kit();
    http.answers('GET', COMMENT, 200, JSON.stringify({ id: '10041', author: { accountId: 'acc-1' }, body: doc('Old text') })).answers('GET', `${ISSUE}/comment/10042`, 404);
    assertSameHeld(await tracker.commentEdits.commentOf(TARGET, '10041'), { kind: 'read', author: 'acc-1', body: outsideText('Old text') });
    assert.deepEqual(await tracker.commentEdits.commentOf(TARGET, '10042'), { kind: 'missing' });
    assert.deepEqual(await tracker.commentEdits.commentOf(TARGET, '1/../2'), { kind: 'missing' });
    assert.deepEqual(sent(http), [['GET', '/issue/ENG-12/comment/10041'], ['GET', '/issue/ENG-12/comment/10042']]);
  });

  it('reads a stamped comment as the text the team wrote, its credit paragraph left out', async () => {
    const { tracker, http } = kit();
    http.answers('GET', COMMENT, 200, JSON.stringify({ id: '10041', author: { accountId: 'acc-1' }, body: textAdf('Done.\n\nMade with care', stampCredit('0.1.0')) }));
    assertSameHeld(await tracker.commentEdits.commentOf(TARGET, '10041'), { kind: 'read', author: 'acc-1', body: outsideText('Done.\n\nMade with care') });
  });

  it('fails a comment read whose answer names no author, and one of no project', async () => {
    const { tracker, http } = kit();
    http.answers('GET', COMMENT, 200, JSON.stringify({ id: '10041', body: doc('Old text') }));
    assert.deepEqual(await tracker.commentEdits.commentOf(TARGET, '10041'), failed("Jira's answer for the comment 10041 of ENG-12 names no author"));
    assert.deepEqual(await tracker.commentEdits.commentOf({ repo: 'acme', number: 12 }, '10041'), failed(NOT_A_PROJECT));
  });

  it('replaces the text stamped, refuses an empty text or an id of more than digits before any request, and names a comment Jira does not show', async () => {
    const { tracker, http } = kit({ stamp: true });
    http.answers('PUT', COMMENT, 200, '{"id":"10041"}').answers('PUT', `${ISSUE}/comment/10042`, 404);
    const post = postOf('New text');
    assert.deepEqual(await tracker.commentEdits.editComment(TARGET, '10041', post), { kind: 'done' });
    assert.deepEqual(await tracker.commentEdits.editComment(TARGET, '10041', postOf(' \n', 'label-description')), failed('a comment is not emptied: Jira takes no empty comment'));
    assert.deepEqual(await tracker.commentEdits.editComment(TARGET, '1/2', post), failed('"1/2" is no Jira comment id: one is digits'));
    assert.deepEqual(await tracker.commentEdits.editComment(TARGET, '10042', post), failed('Jira shows no comment 10042 of ENG-12 the sign-in can see'));
    const text = { type: 'paragraph', content: [{ type: 'text', text: 'New text' }] };
    assert.deepEqual(sent(http), [
      ['PUT', '/issue/ENG-12/comment/10041', { body: { type: 'doc', version: 1, content: [text, CREDIT_PARAGRAPH] } }],
      ['PUT', '/issue/ENG-12/comment/10042', { body: { type: 'doc', version: 1, content: [text, CREDIT_PARAGRAPH] } }],
    ]);
  });
});

describe("reading a Jira issue's comments with their text", () => {
  const COMMENTS = `${ISSUE}/comment?orderBy=created&maxResults=${COMMENT_PAGE}`;
  const LEVEL = `${ISSUE}?fields=security`;
  const OPEN_TO_ALL = JSON.stringify(jiraIssue('ENG-12'));
  const ada = { accountId: 'a1', accountType: 'atlassian' };
  const app = { accountId: 'a3', accountType: 'app' };
  const at = '2026-11-20T09:00:00.000+0000';
  const later = '2026-11-20T11:00:00.000+0000';
  const read = { at: '2026-11-20T09:00:00.000Z', login: 'a1', authorAssociation: '', authorKind: 'User', body: outsideText('Words') };
  const edited = { at: '2026-11-20T11:00:00.000Z', login: '', authorAssociation: '', authorKind: '' };

  it('gives them oldest first, each text held, and names who changed one when that is not its author', async () => {
    const { tracker, http } = kit();
    const comments = [
      { created: later, updated: later, author: app, updateAuthor: app, body: doc('Words') },
      { created: at, updated: later, author: ada, updateAuthor: ada, body: doc('Words') },
      { created: at, updated: later, author: ada, updateAuthor: app, body: doc('Words') },
      { created: at, updated: later, author: ada, updateAuthor: { displayName: 'Gone' }, body: doc('Words') },
      { created: at, updated: later, author: ada, body: doc('Words') },
      { created: at, updated: at, author: ada, body: doc('Words') },
      'not a comment',
    ];
    http.answers('GET', LEVEL, 200, OPEN_TO_ALL).answers('GET', COMMENTS, 200, JSON.stringify({ comments }));
    assertSameHeld(await tracker.commentReads.threadComments(TARGET), {
      kind: 'read',
      comments: [
        read,
        { ...read, editor: { ...edited, login: 'a3', authorKind: 'Bot' } },
        { ...read, editor: edited },
        { ...read, editor: edited },
        read,
        { ...read, at: '2026-11-20T11:00:00.000Z', login: 'a3', authorKind: 'Bot' },
      ],
      more: false,
    });
    assert.deepEqual(sent(http), [
      ['GET', '/issue/ENG-12?fields=security'],
      ['GET', `/issue/ENG-12/comment?orderBy=created&maxResults=${COMMENT_PAGE}`],
    ]);
  });

  it('says when a page came full, counting a comment it leaves out', async () => {
    const { tracker, http } = kit();
    const comment = { created: at, author: ada, body: doc('Words') };
    http.answers('GET', LEVEL, 200, OPEN_TO_ALL).answers('GET', COMMENTS, 200, JSON.stringify({ comments: ['not a comment', ...Array.from({ length: COMMENT_PAGE - 1 }, () => comment)] }));
    const got = await tracker.commentReads.threadComments(TARGET);
    assert.ok(got.kind === 'read' && got.more && got.comments.length === COMMENT_PAGE - 1);
  });

  it('says an issue Jira does not show is missing, and fails when the read fails or the answer is no list', async () => {
    const { tracker, http } = kit();
    // Queued in one go: the last answer of a route repeats, so one queued after it was read would come behind the 500.
    http.answers('GET', LEVEL, 404).answers('GET', LEVEL, 500).answers('GET', LEVEL, 200, OPEN_TO_ALL);
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), { kind: 'missing' });
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), failed('Jira answered 500'));
    http.answers('GET', COMMENTS, 404).answers('GET', COMMENTS, 500).answers('GET', COMMENTS, 200, '{"total":0}');
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), { kind: 'missing' });
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), failed('Jira answered 500'));
    assert.deepEqual(await tracker.commentReads.threadComments(TARGET), failed("Jira's answer for the comments of ENG-12 did not read as a list of comments"));
  });
});

describe('reading the new comments of a Jira issue', () => {
  const COMMENTS = `${ISSUE}/comment?orderBy=-created&maxResults=${COMMENT_PAGE}`;
  const SINCE = Date.parse('2026-11-20T10:00:00.000Z');

  it('keeps those posted or edited since, oldest first, each text matched for a claim line and dropped', async () => {
    const { tracker, http } = kit();
    const person = { accountId: 'a1', accountType: 'atlassian' };
    http.answers(
      'GET',
      COMMENTS,
      200,
      JSON.stringify({
        comments: [
          { created: '2026-11-20T12:00:00.000+0000', updated: '2026-11-20T12:00:00.000+0000', author: { accountId: 'a2', accountType: 'atlassian' }, body: doc("I'll take this") },
          { created: '2026-11-20T09:00:00.000+0000', updated: '2026-11-20T11:00:00.000+0000', author: person, body: doc('Edited later') },
          { created: '2026-11-20T08:00:00.000+0000', updated: '2026-11-20T09:59:59.000+0000', author: person, body: doc('/take') },
          { created: '2026-11-20T10:00:00.000+0000', author: { accountId: 'a3', accountType: 'app' }, body: doc('/take') },
          'not a comment',
          { updated: '2026-11-20T12:00:00.000+0000', body: doc('/take') },
        ],
      }),
    );
    assert.deepEqual(await tracker.newComments(TARGET, SINCE), {
      kind: 'read',
      comments: [
        { at: '2026-11-20T09:00:00.000Z', login: 'a1', authorAssociation: '', authorKind: 'User', claims: false },
        { at: '2026-11-20T10:00:00.000Z', login: 'a3', authorAssociation: '', authorKind: 'Bot', claims: true },
        { at: '2026-11-20T12:00:00.000Z', login: 'a2', authorAssociation: '', authorKind: 'User', claims: true },
      ],
    });
    assert.deepEqual(sent(http), [['GET', `/issue/ENG-12/comment?orderBy=-created&maxResults=${COMMENT_PAGE}`]]);
  });

  it('fails when the issue is not shown, the read fails or the answer is no list of comments', async () => {
    const { tracker, http } = kit();
    http.answers('GET', COMMENTS, 404).answers('GET', COMMENTS, 500).answers('GET', COMMENTS, 200, '{"total":0}').answers('GET', COMMENTS, 200, '[]');
    const notAList = failed("Jira's answer for the comments of ENG-12 did not read as a list of comments");
    assert.deepEqual(await tracker.newComments(TARGET, SINCE), failed(NO_ISSUE));
    assert.deepEqual(await tracker.newComments(TARGET, SINCE), failed('Jira answered 500'));
    assert.deepEqual(await tracker.newComments(TARGET, SINCE), notAList);
    assert.deepEqual(await tracker.newComments(TARGET, SINCE), notAList);
    assert.deepEqual(await tracker.newComments({ repo: 'acme', number: 12 }, SINCE), failed(NOT_A_PROJECT));
  });
});

describe('labels on a Jira issue', () => {
  const SPACED = failed('"needs info" cannot be a Jira label: one holds no space');

  it('finds and makes any label Jira can hold with no request, and refuses a name it cannot', async () => {
    const { tracker, http } = kit();
    const spec = { name: 'bug', color: 'ff0000', description: 'A defect' };
    assert.deepEqual(await tracker.labelExists(REPO, 'bug'), { kind: 'found' });
    assert.deepEqual(await tracker.labelExists(REPO, 'needs info'), SPACED);
    assert.deepEqual(await tracker.labelExists(REPO, ''), failed('"" cannot be a Jira label: one holds no space'));
    assert.deepEqual(await tracker.labelExists('acme', 'bug'), failed(NOT_A_PROJECT));
    assert.deepEqual(await tracker.createLabel(REPO, labelPostOf(spec)), { kind: 'done' });
    assert.deepEqual(await tracker.createLabel(REPO, labelPostOf({ ...spec, name: 'needs info' })), SPACED);
    assert.deepEqual(await tracker.createLabel('acme', labelPostOf(spec)), failed(NOT_A_PROJECT));
    assert.deepEqual(http.requests, []);
  });

  it("names a label by what Jira can hold, each run of white space as one hyphen, so core's status labels are found and added (T4754)", async () => {
    const { tracker, http } = kit();
    assert.equal(tracker.labelName('status:in progress'), 'status:in-progress');
    assert.equal(tracker.labelName('needs  more\tinfo'), 'needs-more-info');
    assert.equal(tracker.labelName('bug'), 'bug');
    const named = ['status:open', 'status:claimed', 'status:in progress', 'status:waiting', 'status:in review'].map((label) => tracker.labelName(label));
    for (const label of named) {
      assert.deepEqual(await tracker.labelExists(REPO, label), { kind: 'found' }, label);
    }
    http.answers('PUT', ISSUE, 204);
    assert.deepEqual(await tracker.addLabels(TARGET, named), { kind: 'done' });
    const held = ['status:open', 'status:claimed', 'status:in-progress', 'status:waiting', 'status:in-review'];
    assert.deepEqual(sent(http), [['PUT', '/issue/ENG-12', { update: { labels: held.map((add) => ({ add })) } }]]);
  });

  it('adds labels in one write, and takes one off', async () => {
    const { tracker, http } = kit();
    http.answers('PUT', ISSUE, 204);
    assert.deepEqual(await tracker.addLabels(TARGET, ['bug', 'p1']), { kind: 'done' });
    assert.deepEqual(await tracker.removeLabel(TARGET, 'bug'), { kind: 'done' });
    assert.deepEqual(sent(http), [
      ['PUT', '/issue/ENG-12', { update: { labels: [{ add: 'bug' }, { add: 'p1' }] } }],
      ['PUT', '/issue/ENG-12', { update: { labels: [{ remove: 'bug' }] } }],
    ]);
  });

  it('sends nothing for no label, refuses to add a name Jira cannot hold, and has none such to take off', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.addLabels(TARGET, []), { kind: 'done' });
    assert.deepEqual(await tracker.addLabels({ repo: 'acme', number: 12 }, []), failed(NOT_A_PROJECT));
    assert.deepEqual(await tracker.addLabels(TARGET, ['bug', 'needs info']), SPACED);
    assert.deepEqual(await tracker.removeLabel(TARGET, 'needs info'), { kind: 'done' });
    assert.deepEqual(await tracker.removeLabel({ repo: 'acme', number: 12 }, 'needs info'), failed(NOT_A_PROJECT));
    assert.deepEqual(http.requests, []);
  });

  it('reads the labels an issue carries', async () => {
    const { tracker, http } = kit();
    const LABELS = `${ISSUE}?fields=labels`;
    http
      .answers('GET', LABELS, 200, '{"key":"ENG-12","fields":{"labels":["bug","p1"]}}')
      .answers('GET', LABELS, 404)
      .answers('GET', LABELS, 500)
      .answers('GET', LABELS, 200, '{"key":"ENG-12"}')
      .answers('GET', LABELS, 200, '[]');
    const notAList = failed("Jira's answer for the labels of ENG-12 did not read as a list of labels");
    assert.deepEqual(await tracker.issueLabels(TARGET), { kind: 'read', labels: ['bug', 'p1'] });
    assert.deepEqual(await tracker.issueLabels(TARGET), { kind: 'missing' });
    assert.deepEqual(await tracker.issueLabels(TARGET), failed('Jira answered 500'));
    assert.deepEqual(await tracker.issueLabels(TARGET), notAList);
    assert.deepEqual(await tracker.issueLabels(TARGET), notAList);
    assert.deepEqual(await tracker.issueLabels({ repo: 'acme', number: 12 }), failed(NOT_A_PROJECT));
  });
});

describe('whose sign-in a Jira site has', () => {
  it('gives the account id of the sign-in', async () => {
    const { tracker, http } = kit();
    http.answers('GET', `${API}/myself`, 200, '{"accountId":"a1","accountType":"atlassian"}');
    assert.deepEqual(await tracker.viewer(REPO), { kind: 'found', login: 'a1' });
  });

  it('fails when Jira names no account, or the read fails', async () => {
    const { tracker, http } = kit();
    const MYSELF = `${API}/myself`;
    http.answers('GET', MYSELF, 200, '{}').answers('GET', MYSELF, 200, '[]').answers('GET', MYSELF, 404).answers('GET', MYSELF, 500);
    const noAccount = failed("Jira's answer on acme names no account for the sign-in");
    assert.deepEqual(await tracker.viewer(REPO), noAccount);
    assert.deepEqual(await tracker.viewer(REPO), noAccount);
    assert.deepEqual(await tracker.viewer(REPO), failed('Jira on acme does not say whose sign-in it is'));
    assert.deepEqual(await tracker.viewer(REPO), failed('Jira answered 500'));
    assert.deepEqual(await tracker.viewer('acme'), failed(NOT_A_PROJECT));
  });
});

describe('closing a Jira issue (T4754)', () => {
  const STATUS = `${ISSUE}?fields=status`;
  const OFFERED = `${ISSUE}/transitions?expand=transitions.fields`;
  const OPEN_ISSUE = JSON.stringify({ fields: { status: { statusCategory: { key: 'new' } } } });
  const DONE_STEP = { id: '31', to: { name: 'Done', ...CLOSED }, fields: { resolution: { required: true, allowedValues: [{ id: 'r1', name: 'Done' }, { id: 'r2', name: "Won't Do" }] } } };

  it('makes the transition to a closed status, with the resolution named for the reason', async () => {
    const { tracker, http } = kit();
    http.answers('GET', STATUS, 200, OPEN_ISSUE).answers('GET', OFFERED, 200, JSON.stringify({ transitions: [DONE_STEP] })).answers('POST', `${ISSUE}/transitions`, 204);
    assert.deepEqual(await tracker.close(TARGET, 'not-planned'), { kind: 'done' });
    assert.deepEqual(sent(http), [
      ['GET', '/issue/ENG-12?fields=status'],
      ['GET', '/issue/ENG-12/transitions?expand=transitions.fields'],
      ['POST', '/issue/ENG-12/transitions', { transition: { id: '31' }, fields: { resolution: { id: 'r2' } } }],
    ]);
  });

  it('closes as completed when no reason is given, and sends no resolution to a screen that takes none', async () => {
    const { tracker, http } = kit();
    const plain = { transitions: [{ id: '21', to: { name: "Won't Do", ...CLOSED } }, { id: '31', to: { name: 'Done', ...CLOSED } }] };
    http.answers('GET', STATUS, 200, OPEN_ISSUE).answers('GET', OFFERED, 200, JSON.stringify(plain)).answers('POST', `${ISSUE}/transitions`, 204);
    assert.deepEqual(await tracker.close(TARGET), { kind: 'done' });
    assert.deepEqual(sent(http)[2], ['POST', '/issue/ENG-12/transitions', { transition: { id: '31' } }]);
  });

  it('leaves an issue already closed as it is, asking for no transition', async () => {
    const { tracker, http } = kit();
    http.answers('GET', STATUS, 200, JSON.stringify({ fields: { status: CLOSED } }));
    assert.deepEqual(await tracker.close(TARGET, 'completed'), { kind: 'done' });
    assert.deepEqual(sent(http), [['GET', '/issue/ENG-12?fields=status']]);
  });

  it('fails, writing nothing, when the workflow offers no transition to a closed status', async () => {
    const { tracker, http } = kit();
    http.answers('GET', STATUS, 200, OPEN_ISSUE).answers('GET', OFFERED, 200, JSON.stringify({ transitions: [{ id: '11', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }] }));
    assert.deepEqual(await tracker.close(TARGET, 'completed'), failed("Jira offers no transition that closes ENG-12: its workflow has none from the issue's status that the sign-in may make"));
    assert.equal(http.requests.length, 2);
  });

  it('fails on an issue Jira does not show, and passes on why a read or the transition failed', async () => {
    const { tracker, http } = kit();
    http.answers('GET', STATUS, 404).answers('GET', STATUS, 200, OPEN_ISSUE);
    http.answers('GET', OFFERED, 500).answers('GET', OFFERED, 200, JSON.stringify({ transitions: [DONE_STEP] }));
    http.answers('POST', `${ISSUE}/transitions`, 400, '{"errorMessages":["The resolution is not valid."]}');
    assert.deepEqual(await tracker.close(TARGET, 'completed'), failed(NO_ISSUE));
    assert.deepEqual(await tracker.close(TARGET, 'completed'), failed('Jira answered 500'));
    assert.deepEqual(await tracker.close(TARGET, 'completed'), failed('Jira answered 400: The resolution is not valid.'));
    assert.deepEqual(await tracker.close({ repo: 'acme', number: 12 }, 'completed'), failed(NOT_A_PROJECT));
    assert.equal(http.requests.length, 6);
  });
});

describe("Jira's own id of an issue (T4754)", () => {
  const READ = `${ISSUE}?fields=security`;

  it('reads the id as a number, and finds none for an issue Jira does not show', async () => {
    const { tracker, http } = kit();
    http.answers('GET', READ, 200, '{"id":"10042","key":"ENG-12","fields":{"security":null}}').answers('GET', READ, 404);
    assert.deepEqual(await tracker.issueId(TARGET), { kind: 'found', id: 10042 });
    assert.deepEqual(await tracker.issueId(TARGET), { kind: 'missing' });
    assert.deepEqual(sent(http), [['GET', '/issue/ENG-12?fields=security'], ['GET', '/issue/ENG-12?fields=security']]);
  });

  it('fails on an answer that names no id it can hold, and passes on why a read failed', async () => {
    const { tracker, http } = kit();
    const noId = failed("Jira's answer for ENG-12 names no id for the issue");
    http
      .answers('GET', READ, 200, '{"key":"ENG-12"}')
      .answers('GET', READ, 200, '{"id":10042}')
      .answers('GET', READ, 200, '{"id":"1e3"}')
      .answers('GET', READ, 200, '{"id":"1234567890123456"}')
      .answers('GET', READ, 200, '[]')
      .answers('GET', READ, 500);
    assert.deepEqual(await tracker.issueId(TARGET), noId);
    assert.deepEqual(await tracker.issueId(TARGET), noId);
    assert.deepEqual(await tracker.issueId(TARGET), noId);
    assert.deepEqual(await tracker.issueId(TARGET), noId);
    assert.deepEqual(await tracker.issueId(TARGET), noId);
    assert.deepEqual(await tracker.issueId(TARGET), failed('Jira answered 500'));
    assert.deepEqual(await tracker.issueId({ repo: 'acme', number: 12 }), failed(NOT_A_PROJECT));
    assert.equal(http.requests.length, 6);
  });
});

describe('a Jira issue as it is now (T4754)', () => {
  const READ = `${ISSUE}?fields=summary,description,status,labels,assignee,security`;
  const NOT_AN_ISSUE = failed("Jira's answer for ENG-12 did not read as an issue");

  it('reads an open issue with its labels, the account holding it and its description as text', async () => {
    const { tracker, http } = kit();
    const fields = { description: doc('What is wrong.'), labels: ['bug', 'status:in-review'], assignee: { accountId: '712020:0a1b2c3d' } };
    http.answers('GET', READ, 200, JSON.stringify(jiraIssue('ENG-12', fields)));
    assertSameHeld(await tracker.thread(TARGET), {
      kind: 'read',
      thread: { state: 'open', labels: ['bug', 'status:in-review'], assignees: ['712020:0a1b2c3d'], pull: false, body: outsideText('What is wrong.'), title: outsideText('A title') },
    });
    assert.deepEqual(sent(http), [['GET', '/issue/ENG-12?fields=summary,description,status,labels,assignee,security']]);
  });

  it('reads a closed issue by its status, and one nobody holds with no description, leaving out a summary that is no text', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', READ, 200, JSON.stringify(jiraIssue('ENG-12', { status: CLOSED, labels: [], assignee: null, description: null })))
      .answers('GET', READ, 200, JSON.stringify(jiraIssue('ENG-12', { labels: ['bug'], assignee: { displayName: 'No id' }, summary: 7 })));
    assertSameHeld(await tracker.thread(TARGET), { kind: 'read', thread: { state: 'closed', labels: [], assignees: [], pull: false, body: outsideText(''), title: outsideText('A title') } });
    assertSameHeld(await tracker.thread(TARGET), { kind: 'read', thread: { state: 'open', labels: ['bug'], assignees: [], pull: false, body: outsideText('') } });
  });

  it('is missing for an issue Jira does not show', async () => {
    const { tracker, http } = kit();
    http.answers('GET', READ, 404);
    assert.deepEqual(await tracker.thread(TARGET), { kind: 'missing' });
  });

  it('fails on an answer with no status or no list of labels, never reading it as an open issue with no label', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', READ, 200, '{"key":"ENG-12","fields":{"labels":[]}}')
      .answers('GET', READ, 200, '{"key":"ENG-12","fields":{"status":"Done","labels":[]}}')
      .answers('GET', READ, 200, JSON.stringify(jiraIssue('ENG-12')))
      .answers('GET', READ, 200, JSON.stringify(jiraIssue('ENG-12', { labels: ['bug', 7] })))
      .answers('GET', READ, 200, '{"key":"ENG-12"}')
      .answers('GET', READ, 200, '[]');
    for (let read = 0; read < 6; read += 1) {
      assert.deepEqual(await tracker.thread(TARGET), NOT_AN_ISSUE);
    }
    assert.equal(http.requests.length, 6);
  });

  it('passes on why a read failed, and asks nothing for a repo that names no project', async () => {
    const { tracker, http } = kit();
    http.answers('GET', READ, 500);
    assert.deepEqual(await tracker.thread(TARGET), failed('Jira answered 500'));
    assert.deepEqual(await tracker.thread({ repo: 'acme', number: 12 }), failed(NOT_A_PROJECT));
    assert.equal(http.requests.length, 1);
  });
});

describe('who holds a Jira issue (T4754)', () => {
  const ACCOUNT = '712020:0a1b2c3d';
  const ASKED = 'accountId=712020%3A0a1b2c3d';
  const IN_PROJECT = `${API}/user/assignable/search?project=ENG&${ASKED}`;
  const ON_ISSUE = `${API}/user/assignable/search?issueKey=ENG-12&${ASKED}`;
  const ASSIGNEE = `${ISSUE}/assignee`;
  const HELD = `${ISSUE}?fields=assignee`;
  const NOT_ACCOUNTS = failed("Jira's answer on who may be assigned on acme did not read as a list of accounts");

  it('finds an account that may be assigned in the project, by its account id, and misses any other', async () => {
    const { tracker, http } = kit();
    http.answers('GET', IN_PROJECT, 200, JSON.stringify([{ accountId: ACCOUNT, accountType: 'atlassian' }])).answers('GET', IN_PROJECT, 200, '[]').answers('GET', IN_PROJECT, 200, '[{"accountId":"another"},7]');
    assert.deepEqual(await tracker.assigneeExists(REPO, ACCOUNT), { kind: 'found', login: ACCOUNT });
    assert.deepEqual(await tracker.assigneeExists(REPO, ACCOUNT), { kind: 'missing' });
    assert.deepEqual(await tracker.assigneeExists(REPO, ACCOUNT), { kind: 'missing' });
    assert.deepEqual(sent(http)[0], ['GET', `/user/assignable/search?project=ENG&${ASKED}`]);
  });

  it('asks nothing for an empty account id, and fails when the project does not show or the answer is no list', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.assigneeExists(REPO, ''), { kind: 'missing' });
    assert.deepEqual(await tracker.assigneeExists('acme', ACCOUNT), failed(NOT_A_PROJECT));
    assert.deepEqual(http.requests, []);
    http.answers('GET', IN_PROJECT, 404).answers('GET', IN_PROJECT, 200, '{}').answers('GET', IN_PROJECT, 500);
    assert.deepEqual(await tracker.assigneeExists(REPO, ACCOUNT), failed('Jira has no project ENG on acme, or the sign-in may not see it'));
    assert.deepEqual(await tracker.assigneeExists(REPO, ACCOUNT), NOT_ACCOUNTS);
    assert.deepEqual(await tracker.assigneeExists(REPO, ACCOUNT), failed('Jira answered 500'));
  });

  it('says whether an account may be assigned to one issue', async () => {
    const { tracker, http } = kit();
    http.answers('GET', ON_ISSUE, 200, JSON.stringify([{ accountId: ACCOUNT }])).answers('GET', ON_ISSUE, 200, '[]').answers('GET', ON_ISSUE, 404).answers('GET', ON_ISSUE, 200, '"no"');
    assert.deepEqual(await tracker.assignableOn(TARGET, ACCOUNT), { kind: 'found', login: ACCOUNT });
    assert.deepEqual(await tracker.assignableOn(TARGET, ACCOUNT), { kind: 'missing' });
    assert.deepEqual(await tracker.assignableOn(TARGET, ACCOUNT), failed(NO_ISSUE));
    assert.deepEqual(await tracker.assignableOn(TARGET, ACCOUNT), NOT_ACCOUNTS);
    assert.deepEqual(await tracker.assignableOn(TARGET, ''), { kind: 'missing' });
    assert.deepEqual(await tracker.assignableOn({ repo: 'acme', number: 12 }, ACCOUNT), failed(NOT_A_PROJECT));
    assert.equal(http.requests.length, 4);
  });

  it('gives the issue to one account, which replaces who held it', async () => {
    const { tracker, http } = kit();
    http.answers('PUT', ASSIGNEE, 204);
    assert.deepEqual(await tracker.assign(TARGET, [ACCOUNT]), { kind: 'done' });
    assert.deepEqual(await tracker.assign(TARGET, [ACCOUNT, ACCOUNT]), { kind: 'done' });
    assert.deepEqual(sent(http), [
      ['PUT', '/issue/ENG-12/assignee', { accountId: ACCOUNT }],
      ['PUT', '/issue/ENG-12/assignee', { accountId: ACCOUNT }],
    ]);
  });

  it('sends nothing for no account, and refuses a second one or an empty id', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.assign(TARGET, []), { kind: 'done' });
    assert.deepEqual(await tracker.assign({ repo: 'acme', number: 12 }, []), failed(NOT_A_PROJECT));
    assert.deepEqual(await tracker.assign(TARGET, [ACCOUNT, 'another']), failed('a Jira issue holds one assignee, so it cannot take 2 at once: name one account'));
    assert.deepEqual(await tracker.assign(TARGET, ['']), failed('an empty account id names no one to assign'));
    assert.deepEqual(http.requests, []);
  });

  it('fails an assign on an issue Jira does not show, and passes on why Jira refused one', async () => {
    const { tracker, http } = kit();
    http.answers('PUT', ASSIGNEE, 404).answers('PUT', ASSIGNEE, 400, '{"errors":{"assignee":"The user cannot be assigned issues."}}');
    assert.deepEqual(await tracker.assign(TARGET, [ACCOUNT]), failed(NO_ISSUE));
    assert.deepEqual(await tracker.assign(TARGET, [ACCOUNT]), failed('Jira answered 400: assignee: The user cannot be assigned issues.'));
    assert.deepEqual(await tracker.assign({ repo: 'acme', number: 12 }, [ACCOUNT]), failed(NOT_A_PROJECT));
  });

  it('takes an account off only when it holds the issue', async () => {
    const { tracker, http } = kit();
    http
      .answers('GET', HELD, 200, JSON.stringify({ fields: { assignee: { accountId: ACCOUNT } } }))
      .answers('GET', HELD, 200, '{"fields":{"assignee":{"accountId":"another"}}}')
      .answers('GET', HELD, 200, '{"fields":{"assignee":null}}');
    http.answers('PUT', ASSIGNEE, 204);
    assert.deepEqual(await tracker.unassign(TARGET, ACCOUNT), { kind: 'done' });
    assert.deepEqual(await tracker.unassign(TARGET, ACCOUNT), { kind: 'done' });
    assert.deepEqual(await tracker.unassign(TARGET, ACCOUNT), { kind: 'done' });
    assert.deepEqual(sent(http), [
      ['GET', '/issue/ENG-12?fields=assignee'],
      ['PUT', '/issue/ENG-12/assignee', { accountId: null }],
      ['GET', '/issue/ENG-12?fields=assignee'],
      ['GET', '/issue/ENG-12?fields=assignee'],
    ]);
  });

  it('takes no one off for an empty id, and fails when the issue does not show or a request fails', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.unassign(TARGET, ''), { kind: 'done' });
    assert.deepEqual(await tracker.unassign({ repo: 'acme', number: 12 }, ACCOUNT), failed(NOT_A_PROJECT));
    assert.deepEqual(http.requests, []);
    http.answers('GET', HELD, 404).answers('GET', HELD, 500).answers('GET', HELD, 200, JSON.stringify({ fields: { assignee: { accountId: ACCOUNT } } }));
    http.answers('PUT', ASSIGNEE, 403, '{"errorMessages":["You may not assign issues."]}');
    assert.deepEqual(await tracker.unassign(TARGET, ACCOUNT), failed(NO_ISSUE));
    assert.deepEqual(await tracker.unassign(TARGET, ACCOUNT), failed('Jira answered 500'));
    assert.deepEqual(await tracker.unassign(TARGET, ACCOUNT), failed('Jira answered 403: You may not assign issues.'));
  });
});

describe('opening a Jira issue (T4754)', () => {
  const TYPES = `${API}/issue/createmeta/ENG/issuetypes`;
  const CREATE = `${API}/issue`;
  const PROJECT_TYPES = JSON.stringify({ issueTypes: [{ id: '10000', name: 'Epic', subtask: false }, { id: '10002', name: 'Task', subtask: false }] });
  const OPENED = '{"id":"10042","key":"ENG-24","self":"https://acme.atlassian.net/rest/api/3/issue/10042"}';
  const DRAFT = draftOf({ repo: REPO, title: 'Fix the list', body: 'First line\n\nSecond paragraph', labels: ['bug', 'status:open'] });
  const BARE = draftOf({ repo: REPO, title: 'Fix the list', body: '', labels: [] });
  const BARE_FIELDS = { project: { key: 'ENG' }, summary: 'Fix the list', issuetype: { id: '10002' } };
  const NO_PROJECT = failed('Jira has no project ENG on acme, or the sign-in may not see it');

  it("opens the issue as the project's Task, its body as plain paragraphs, and names it by its number", async () => {
    const { tracker, http } = kit();
    http.answers('GET', TYPES, 200, PROJECT_TYPES).answers('POST', CREATE, 201, OPENED);
    assert.deepEqual(await tracker.open(DRAFT), { kind: 'opened', target: { repo: REPO, number: 24 } });
    const paragraphs = ['First line', 'Second paragraph'].map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
    const description = { type: 'doc', version: 1, content: paragraphs };
    assert.deepEqual(sent(http), [
      ['GET', '/issue/createmeta/ENG/issuetypes'],
      ['POST', '/issue', { fields: { ...BARE_FIELDS, labels: ['bug', 'status:open'], description } }],
    ]);
  });

  it('leaves out a description with no line and labels when there are none, and stamps one when the stamp is on', async () => {
    const plain = kit();
    plain.http.answers('GET', TYPES, 200, PROJECT_TYPES).answers('POST', CREATE, 201, OPENED);
    assert.deepEqual(await plain.tracker.open(BARE), { kind: 'opened', target: { repo: REPO, number: 24 } });
    assert.deepEqual(sent(plain.http)[1], ['POST', '/issue', { fields: BARE_FIELDS }]);
    const stamped = kit({ stamp: true });
    stamped.http.answers('GET', TYPES, 200, PROJECT_TYPES).answers('POST', CREATE, 201, OPENED);
    await stamped.tracker.open(BARE);
    assert.deepEqual(sent(stamped.http)[1], ['POST', '/issue', { fields: { ...BARE_FIELDS, description: { type: 'doc', version: 1, content: [CREDIT_PARAGRAPH] } } }]);
  });

  it("asks a project's types once for all the issues one tracker opens, and again after a read that failed", async () => {
    const { tracker, http } = kit();
    http.answers('GET', TYPES, 500).answers('GET', TYPES, 200, PROJECT_TYPES);
    http.answers('POST', CREATE, 201, OPENED);
    assert.deepEqual(await tracker.open(BARE), failed('Jira answered 500'));
    await tracker.open(BARE);
    await tracker.open(BARE);
    assert.deepEqual(sent(http).map(([method]) => method), ['GET', 'GET', 'POST', 'POST']);
  });

  it('refuses, asking nothing, a place that is no project, a blank title and a label Jira cannot hold', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.open({ ...BARE, repo: 'acme' }), failed(NOT_A_PROJECT));
    assert.deepEqual(await tracker.open({ ...BARE, title: postOf(' \t', 'label-description') }), failed('an issue with no title is not opened'));
    assert.deepEqual(await tracker.open({ ...BARE, labels: ['bug', 'needs info'] }), failed('"needs info" cannot be a Jira label: one holds no space'));
    assert.deepEqual(http.requests, []);
  });

  it('opens nothing when the project does not show or names no type an issue can open as', async () => {
    const { tracker, http } = kit();
    http.answers('GET', TYPES, 404).answers('GET', TYPES, 200, '{"issueTypes":[{"id":"10003","name":"Sub-task","subtask":true}]}');
    assert.deepEqual(await tracker.open(BARE), NO_PROJECT);
    assert.deepEqual(await tracker.open(BARE), failed('Jira names no issue type the sign-in may open an issue of ENG as'));
    assert.equal(http.requests.length, 2);
  });

  it("opens the issue as the type the team's config names, and opens none when the project lacks it, naming those it has (T4766)", async () => {
    const named = kit({ issueType: 'epic' });
    named.http.answers('GET', TYPES, 200, PROJECT_TYPES).answers('POST', CREATE, 201, OPENED);
    assert.deepEqual(await named.tracker.open(BARE), { kind: 'opened', target: { repo: REPO, number: 24 } });
    assert.deepEqual(sent(named.http), [
      ['GET', '/issue/createmeta/ENG/issuetypes'],
      ['POST', '/issue', { fields: { ...BARE_FIELDS, issuetype: { id: '10000' } } }],
    ]);

    const lacking = kit({ issueType: 'Bug' });
    lacking.http.answers('GET', TYPES, 200, PROJECT_TYPES).answers('GET', TYPES, 200, '{"issueTypes":[]}');
    assert.deepEqual(
      await lacking.tracker.open(BARE),
      failed('ENG has no issue type "Bug" the sign-in may open an issue as (it has Epic, Task): name one of them in connectors.jira.issueType'),
    );
    assert.deepEqual(
      await lacking.tracker.open(BARE),
      failed('ENG has no issue type "Bug" the sign-in may open an issue as (it has none): name one of them in connectors.jira.issueType'),
    );
    assert.equal(lacking.http.requests.length, 2);
  });

  it("makes Jira's type names plain lines and lists at most LISTED_TYPES of them when the named type is missing", async () => {
    const lacking = kit({ issueType: 'Bug' });
    const many = Array.from({ length: LISTED_TYPES + 3 }, (_, at) => ({ id: `${20000 + at}`, name: at === 0 ? 'Ta\nsk\u0007' : `T${at}` }));
    lacking.http.answers('GET', TYPES, 200, JSON.stringify({ issueTypes: many }));
    const listed = ['Ta sk', ...Array.from({ length: LISTED_TYPES - 1 }, (_, at) => `T${at + 1}`)].join(', ');
    assert.deepEqual(
      await lacking.tracker.open(BARE),
      failed(`ENG has no issue type "Bug" the sign-in may open an issue as (it has ${listed} and 3 more): name one of them in connectors.jira.issueType`),
    );
  });

  it('passes on why Jira opened none, and fails on an answer that names no issue of the project', async () => {
    const { tracker, http } = kit();
    http.answers('GET', TYPES, 200, PROJECT_TYPES);
    http
      .answers('POST', CREATE, 400, '{"errorMessages":[],"errors":{"summary":"Summary must be less than 255 characters."}}')
      .answers('POST', CREATE, 404)
      .answers('POST', CREATE, 201, '{"id":"10042","key":"OPS-3"}')
      .answers('POST', CREATE, 201);
    const unnamed = failed('Jira opened an issue of acme/eng and its answer names no issue of ENG: find it on the site before opening another');
    assert.deepEqual(await tracker.open(BARE), failed('Jira answered 400: summary: Summary must be less than 255 characters.'));
    assert.deepEqual(await tracker.open(BARE), NO_PROJECT);
    assert.deepEqual(await tracker.open(BARE), unnamed);
    assert.deepEqual(await tracker.open(BARE), unnamed);
  });
});

describe('what the Jira tracker does not do yet', () => {
  it('answers each method of a later slice with its line, and sends nothing', async () => {
    const { tracker, http } = kit();
    assert.deepEqual(await tracker.links(), failed(NOT_BUILT.links));
    assert.deepEqual(await tracker.addSubIssue(), failed(NOT_BUILT.links));
    assert.deepEqual(await tracker.removeSubIssue(), failed(NOT_BUILT.links));
    assert.deepEqual(await tracker.addBlockedBy(), failed(NOT_BUILT.links));
    assert.equal('fields' in tracker, false);
    assert.deepEqual(http.requests, []);
  });
});

describe("the site the team's config names (T4912, security N1 of T4806)", () => {
  const OTHER = 'other/eng';
  const OTHER_SITE = '"other/eng" is on the site other, but connectors.jira.site names acme: a project of another site is not reached';

  it('refuses every use of a project on another site, with no request sent', async () => {
    const { tracker, http } = kit({ site: 'acme' });
    const target = { repo: OTHER, number: 12 };
    assert.deepEqual(await tracker.reach(OTHER, 'read'), { kind: 'unreachable', reason: OTHER_SITE });
    assert.deepEqual(await tracker.list(OTHER, '2026-11-01'), failed(OTHER_SITE));
    assert.deepEqual(await tracker.watch(OTHER, new Map()), failed(OTHER_SITE));
    assert.deepEqual(await tracker.open(draftOf({ repo: OTHER, title: 'A title', body: '', labels: [] })), failed(OTHER_SITE));
    assert.deepEqual(await tracker.labelExists(OTHER, 'p1'), failed(OTHER_SITE));
    assert.deepEqual(await tracker.createLabel(OTHER, labelPostOf({ name: 'p1', color: 'ffffff', description: '' })), failed(OTHER_SITE));
    assert.deepEqual(await tracker.assigneeExists(OTHER, 'abc'), failed(OTHER_SITE));
    assert.deepEqual(await tracker.viewer(OTHER), failed(OTHER_SITE));
    assert.deepEqual(await tracker.assign(target, ['abc']), failed(OTHER_SITE));
    assert.deepEqual(await tracker.addLabels(target, []), failed(OTHER_SITE));
    assert.deepEqual(await tracker.issueLabels(target), failed(OTHER_SITE));
    assert.deepEqual(http.requests, []);
  });

  it('reaches a project on the named site as before', async () => {
    const { tracker } = kit({ site: 'acme' });
    assert.deepEqual(await tracker.reach(REPO, 'read'), { kind: 'reached', access: `acme: read with the classic API token saved as ${CREDENTIAL}. ${CLASSIC_RUN_WARNING}`, scope: 'acme' });
  });

  it("lets a task's ref name its site while the config names none", async () => {
    const credentials = new FakeCredentials().saves('teamrig-jira-other', 'someone@example.com:the-token');
    const client = new JiraClient(new FakeHttp(), credentials, connectorDeps().scanner, () => Promise.resolve(), () => 0, 'classic-token');
    const tracker = new JiraTracker(client, false);
    assert.deepEqual(await tracker.reach(OTHER, 'read'), { kind: 'reached', access: `other: read with the classic API token saved as teamrig-jira-other. ${CLASSIC_RUN_WARNING}`, scope: 'other' });
  });
});
