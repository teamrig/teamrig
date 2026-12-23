import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { OpenAdvisory } from '../issues/advisories.ts';
import {
  formatSecurityReadState,
  parseSecurityReadState,
  quietLine,
  reportsLine,
  reportsOutcome,
  reportsPageText,
  securityReadDue,
  sightProbe,
  type NewReport,
  type RepoRead,
  type SecurityReadState,
} from './security-reports.ts';

const REPO = 'acme/web';
const T0 = 1_000_000;
const NONE = { users: [], teams: [] };
const TRIAGED: OpenAdvisory = { id: 'GHSA-2222-3333-4444', summary: 'Path escape in the loader', state: 'triage', collaborators: NONE };
const DRAFT: OpenAdvisory = { id: 'GHSA-4444-5555-6666', summary: 'Token leak', state: 'draft', collaborators: NONE };
const ALERT_URL = `https://github.com/${REPO}/security/secret-scanning/3`;

function readOf(advisories: readonly OpenAdvisory[], alerts: readonly number[] = []): RepoRead {
  return {
    repo: REPO,
    advisories: { kind: 'read', advisories },
    sight: undefined,
    alerts: { kind: 'read', alerts: alerts.map((number) => ({ number, url: `https://github.com/${REPO}/security/secret-scanning/${String(number)}` })) },
  };
}

describe('reportsOutcome (T7083)', () => {
  it('tells every open advisory and alert of a first read, then none of them again', () => {
    const first = reportsOutcome(undefined, [readOf([TRIAGED], [3])], T0);
    assert.deepEqual(first.news, [
      { kind: 'advisory', repo: REPO, id: TRIAGED.id, state: 'triage' },
      { kind: 'alert', repo: REPO, number: 3, url: ALERT_URL },
    ]);
    const second = reportsOutcome(first.next, [readOf([TRIAGED, DRAFT], [3, 5])], T0 + 1);
    assert.deepEqual(
      second.news.map((report) => (report.kind === 'advisory' ? report.id : report.number)),
      [DRAFT.id, 5],
    );
  });

  it("records a first read's drafts without telling them, so a backlog never pages as new; triage reports are told", () => {
    const first = reportsOutcome(undefined, [readOf([TRIAGED, DRAFT])], T0);
    assert.deepEqual(first.news, [{ kind: 'advisory', repo: REPO, id: TRIAGED.id, state: 'triage' }]);
    assert.deepEqual(first.next.repos.get(REPO)?.told, [TRIAGED.id, DRAFT.id]);
    const draftsOnly = reportsOutcome(undefined, [readOf([DRAFT])], T0);
    assert.deepEqual(draftsOnly.news, []);
    assert.deepEqual(reportsOutcome(draftsOnly.next, [readOf([DRAFT])], T0 + 1).news, []);
  });

  it('never tells one twice: an advisory closed and reopened, an alert resolved and reopened', () => {
    const first = reportsOutcome(undefined, [readOf([TRIAGED], [3])], T0);
    const gone = reportsOutcome(first.next, [readOf([], [])], T0 + 1);
    const back = reportsOutcome(gone.next, [readOf([TRIAGED], [3])], T0 + 2);
    assert.deepEqual(back.news, []);
  });

  it('keeps what a repository not read this run had seen', () => {
    const first = reportsOutcome(undefined, [readOf([TRIAGED])], T0);
    const other = reportsOutcome(first.next, [{ ...readOf([]), repo: 'acme/api' }], T0 + 1);
    assert.deepEqual(other.next.repos.get(REPO)?.told, [TRIAGED.id]);
  });

  it('tells a read gone blind or failed once, and again only after it read in between', () => {
    const first = reportsOutcome(undefined, [readOf([TRIAGED])], T0);
    const blind: RepoRead = { ...readOf([]), sight: { kind: 'hidden' }, alerts: { kind: 'blind', reason: 'no Secret scanning alerts read' } };
    const once = reportsOutcome(first.next, [blind], T0 + 1);
    assert.deepEqual(
      once.quiet.map((part) => [part.part, part.kind]),
      [
        ['advisories', 'blind'],
        ['alerts', 'blind'],
      ],
    );
    assert.deepEqual(once.next.repos.get(REPO)?.open, [TRIAGED.id], 'the probe keeps its id until the token sees it again');
    const twice = reportsOutcome(once.next, [blind], T0 + 2);
    assert.deepEqual(twice.quiet, []);
    const readAgain = reportsOutcome(twice.next, [readOf([TRIAGED])], T0 + 3);
    assert.deepEqual(readAgain.quiet, []);
    const failed: RepoRead = { ...readOf([]), advisories: { kind: 'failed', reason: 'GitHub is down' } };
    assert.deepEqual(
      reportsOutcome(readAgain.next, [failed], T0 + 4).quiet.map((part) => [part.part, part.kind, part.reason]),
      [['advisories', 'failed', 'GitHub is down']],
    );
  });

  it('reads an empty list beside a visible probe as closed reports, not blind', () => {
    const first = reportsOutcome(undefined, [readOf([TRIAGED])], T0);
    const closed = reportsOutcome(first.next, [{ ...readOf([]), sight: { kind: 'visible', state: 'closed' } }], T0 + 1);
    assert.deepEqual(closed.quiet, []);
    assert.deepEqual(closed.next.repos.get(REPO)?.open, []);
  });

  it('leaves the alerts alone where the tracker keeps none', () => {
    const outcome = reportsOutcome(undefined, [{ ...readOf([TRIAGED]), alerts: undefined }], T0);
    assert.deepEqual(outcome.quiet, []);
    assert.deepEqual(outcome.next.repos.get(REPO)?.alerts, []);
  });
});

describe('sightProbe', () => {
  it('asks for one known open advisory only when the list comes back empty', () => {
    const seen = reportsOutcome(undefined, [readOf([TRIAGED, DRAFT])], T0).next.repos.get(REPO);
    assert.equal(sightProbe(seen, { kind: 'read', advisories: [] }), TRIAGED.id);
    assert.equal(sightProbe(seen, { kind: 'read', advisories: [DRAFT] }), undefined);
    assert.equal(sightProbe(seen, { kind: 'failed', reason: 'down' }), undefined);
    assert.equal(sightProbe(undefined, { kind: 'read', advisories: [] }), undefined, 'a first read with none known cannot tell');
  });
});

describe('securityReadDue', () => {
  const state: SecurityReadState = { at: T0, repos: new Map() };
  it('is due on a first read, once the minutes passed, and when the clock went back; never at 0 minutes', () => {
    assert.equal(securityReadDue(undefined, T0, 30), true);
    assert.equal(securityReadDue(state, T0 + 29 * 60_000, 30), false);
    assert.equal(securityReadDue(state, T0 + 30 * 60_000, 30), true);
    assert.equal(securityReadDue(state, T0 - 1, 30), true);
    assert.equal(securityReadDue(undefined, T0, 0), false);
  });
});

describe('the lines and the page', () => {
  const news: NewReport[] = [
    { kind: 'advisory', repo: REPO, id: TRIAGED.id, state: 'triage' },
    { kind: 'alert', repo: REPO, number: 3, url: ALERT_URL },
  ];

  it("name each report by id or number, never the report's own text", () => {
    const line = reportsLine(news);
    assert.ok(line.startsWith('2 new private security report(s) on GitHub: '), line);
    assert.ok(line.includes(`${TRIAGED.id} of ${REPO} (triage)`) && line.includes(ALERT_URL), line);
    assert.ok(!line.includes(TRIAGED.summary), line);
    const page = reportsPageText(news, 'team-a', 'sec', '04:00 IST');
    assert.ok(page.includes('told to team-a/sec at 04:00 IST') && !page.includes(TRIAGED.summary), page);
  });

  it('name ten reports at most and count the rest', () => {
    const many = Array.from({ length: 12 }, (_, index): NewReport => ({ kind: 'alert', repo: REPO, number: index + 1, url: ALERT_URL }));
    assert.ok(reportsLine(many).includes(', and 2 more;'), reportsLine(many));
  });

  it('say which read went quiet, of which repository, and why', () => {
    const line = quietLine({ repo: REPO, part: 'alerts', kind: 'blind', reason: 'set Secret scanning alerts to Read' });
    assert.ok(line.startsWith(`The secret-scanning alerts of ${REPO} are hidden from `) && line.endsWith(': set Secret scanning alerts to Read'), line);
  });
});

describe('the state file', () => {
  it('reads back what it wrote', () => {
    const blind: RepoRead = { ...readOf([TRIAGED], [3]), alerts: { kind: 'blind', reason: 'off' } };
    const { next } = reportsOutcome(undefined, [blind], T0);
    assert.deepEqual(parseSecurityReadState(formatSecurityReadState(next)), next);
  });

  it('reads nothing from a damaged file or another format', () => {
    assert.equal(parseSecurityReadState(''), undefined);
    assert.equal(parseSecurityReadState('{"v":2,"at":1,"repos":{}}'), undefined);
    assert.equal(parseSecurityReadState('{"v":1,"at":"x","repos":{}}'), undefined);
    assert.equal(parseSecurityReadState('{"v":1,"at":1,"repos":{"a/b":{"told":[1],"open":[],"alerts":[],"quiet":[]}}}'), undefined);
    assert.equal(parseSecurityReadState('{"v":1,"at":1,"repos":{"a/b":{"told":[],"open":[],"alerts":[1.5],"quiet":[]}}}'), undefined);
  });
});
