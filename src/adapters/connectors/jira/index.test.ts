import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectorAdapterProblems, stampCredit, type ConnectorPorts } from '../../../plugin-api/index.ts';
import { connectorDeps, portsOf } from '../../../testing/adapter-deps.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import { draftOf, postOf } from '../../../testing/open-post-gate.ts';
import { textAdf } from './adf.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';
import { JiraTracker } from './tracker.ts';

/** The site's cloud id, which its tenant info gives unsigned, and the gateway root the default scoped token signs in at. */
const CLOUD_ID = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const TENANT_INFO = 'https://acme.atlassian.net/_edge/tenant_info';
const API = `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3`;
/** The site's own API root, where a classic token signs in. */
const SITE_API = 'https://acme.atlassian.net/rest/api/3';
const REPO = 'acme/eng';
const TARGET = { repo: REPO, number: 12 };

interface Kit {
  readonly ports: ConnectorPorts;
  readonly http: FakeHttp;
}

/** The ports the adapter builds over a fake Jira API, the credential of site `acme` saved unless `saved` is false. */
function kit(stamp: boolean = true, saved: boolean = true): Kit {
  const http = tenant(new FakeHttp());
  const credentials = saved ? new FakeCredentials().saves('teamrig-jira-acme', 'someone@example.com:the-token') : new FakeCredentials();
  return { ports: portsOf(adapter, connectorDeps({ http, credentials, stamp })), http };
}

/** `http` with the site's tenant info answered, as a scoped sign-in reads it first. */
function tenant(http: FakeHttp): FakeHttp {
  return http.answers('GET', TENANT_INFO, 200, JSON.stringify({ cloudId: CLOUD_ID }));
}

/** The tracker of `ports`; the spec fails when the adapter built none. */
function trackerOf(ports: ConnectorPorts): JiraTracker {
  const { tracker } = ports;
  if (!(tracker instanceof JiraTracker)) {
    assert.fail('the Jira adapter built no Jira tracker');
  }
  return tracker;
}

/** The body of the one request with a body `http` was sent, read as JSON. */
function onlyBody(http: FakeHttp): unknown {
  const [request, ...more] = http.requests.filter((sent) => sent.method !== 'GET');
  if (request === undefined || more.length > 0 || !('body' in request) || request.body === undefined) {
    assert.fail(`expected one request with a body, got ${http.requests.length}`);
  }
  const value: unknown = JSON.parse(request.body);
  return value;
}

describe('the Jira adapter', () => {
  it('enters through defineConnector with its declaration, and builds a tracker and no code host', () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(connectorAdapterProblems(adapter), []);
    const { ports } = kit();
    assert.deepEqual(Object.keys(ports), ['tracker', 'targets', 'refs', 'places']);
    assert.ok(ports.tracker instanceof JiraTracker);
  });

  it("names a target for each project of its section, written as the tracker's repo, and none with no site (T4912)", () => {
    const deps = connectorDeps({ http: new FakeHttp(), credentials: new FakeCredentials(), stamp: true });
    assert.deepEqual(portsOf(adapter, deps, { site: 'acme', projects: ['ENG', 'OPS_2'] }).targets, ['acme/eng', 'acme/ops_2']);
    assert.deepEqual(portsOf(adapter, deps, { site: 'acme' }).targets, []);
    assert.deepEqual(portsOf(adapter, deps, {}).targets, []);
  });

  it("writes refs of its targets' issues under its declaration's prefix, read back to the same issue (T4912)", () => {
    const deps = connectorDeps({ http: new FakeHttp(), credentials: new FakeCredentials(), stamp: true });
    const ports = portsOf(adapter, deps, { site: 'acme', projects: ['ENG'] });
    const ref = ports.refs?.refOf(TARGET);
    if (ref === undefined) {
      assert.fail('the Jira adapter wrote no ref for an issue of its site');
    }
    assert.equal(ref, 'jira:ENG-12');
    assert.ok(ref.startsWith(declaration.refPrefix));
    assert.deepEqual(ports.refs?.parseRef(ref), TARGET);
    assert.equal(portsOf(adapter, deps, {}).refs?.parseRef(ref), undefined);
  });

  it('writes the address of each of its targets, read back to the same place (T7831)', () => {
    const deps = connectorDeps({ http: new FakeHttp(), credentials: new FakeCredentials(), stamp: true });
    const { places, targets } = portsOf(adapter, deps, { site: 'acme', projects: ['ENG', 'OPS_2'] });
    const addresses = targets.map((target) => places.addressOf(target));
    assert.deepEqual(addresses, ['jira:ENG', 'jira:OPS_2']);
    assert.deepEqual(addresses.map((address) => places.parseAddress(address ?? '')), targets);
  });

  it('names targets its own tracker takes as places of the site its config names (T4912)', async () => {
    const http = tenant(new FakeHttp());
    const credentials = new FakeCredentials().saves('teamrig-jira-acme', 'someone@example.com:the-token');
    const ports = portsOf(adapter, connectorDeps({ http, credentials, stamp: true }), { site: 'acme', projects: ['ENG'] });
    const [target] = ports.targets ?? [];
    assert.equal(target, REPO);
    assert.equal((await trackerOf(ports).reach(REPO, 'read')).kind, 'reached');
  });

  it("reads its section of the team config: a project's JQL pick reaches the tracker's search and its list (T5917)", async () => {
    const http = tenant(new FakeHttp());
    const credentials = new FakeCredentials().saves('teamrig-jira-acme', 'someone@example.com:the-token');
    const ports = portsOf(adapter, connectorDeps({ http, credentials, stamp: false }), { site: 'acme', projects: [{ key: 'ENG', pick: { jql: 'status != Done' } }] });
    http.answers('GET', `${SITE_API}/project/ENG`, 404).answers('POST', `${API}/search/jql`, 200, '{"issues":[]}');
    const listed = await trackerOf(ports).list(REPO, '2026-11-10', { scope: { all: false, assigned: 'team', labels: [] }, people: [], held: [] });
    assert.deepEqual(listed, { kind: 'listed', issues: [], notes: [], cut: false, pick: 'jql status != Done' });
    assert.match(JSON.stringify(onlyBody(http)), /AND \(status != Done\)"/);
  });

  it("reads its section of the team config: the issue type it names reaches the tracker (T4766)", async () => {
    const http = tenant(new FakeHttp());
    const credentials = new FakeCredentials().saves('teamrig-jira-acme', 'someone@example.com:the-token');
    const ports = portsOf(adapter, connectorDeps({ http, credentials, stamp: false }), { site: 'acme', projects: ['ENG'], issueType: 'Bug' });
    http.answers('GET', `${API}/issue/createmeta/ENG/issuetypes`, 200, '{"issueTypes":[{"id":"1","name":"Task"},{"id":"2","name":"Bug"}]}').answers('POST', `${API}/issue`, 201, '{"key":"ENG-3"}');
    assert.deepEqual(await trackerOf(ports).open(draftOf({ repo: REPO, title: 'A title', body: '', labels: [] })), { kind: 'opened', target: { repo: REPO, number: 3 } });
    const posted = http.requests.at(-1);
    if (posted === undefined || !('body' in posted) || posted.body === undefined) {
      assert.fail('the issue was not posted');
    }
    const body: unknown = JSON.parse(posted.body);
    assert.deepEqual(body, { fields: { project: { key: 'ENG' }, summary: 'A title', issuetype: { id: '2' } } });
  });

  it('reports a key of its section it does not take, and one it cannot read, each by its name (T4766)', () => {
    const problems: string[] = [];
    adapter.configure({ site: 'acme.atlassian.net', board: 7 }, (key, problem) => problems.push(`${key} ${problem}`));
    assert.deepEqual(problems, [
      `board is no key of the ${declaration.name} connector; it takes site, projects, issueType, people, trust, signIn`,
      'site must be the site\'s name, the part before .atlassian.net (acme for acme.atlassian.net), not "acme.atlassian.net"',
    ]);
  });

  it('reaches Jira through the HTTP client and the credential store it is handed', async () => {
    const signedIn = kit();
    signedIn.http.answers('GET', `${API}/myself`, 200, '{"accountId":"a1"}');
    assert.deepEqual(await trackerOf(signedIn.ports).viewer(REPO), { kind: 'found', login: 'a1' });
    assert.deepEqual(
      signedIn.http.requests.map((request) => [request.method, request.url]),
      [['GET', TENANT_INFO], ['GET', `${API}/myself`]],
    );

    const signedOut = kit(true, false);
    assert.equal((await trackerOf(signedOut.ports).viewer(REPO)).kind, 'failed');
    assert.deepEqual(signedOut.http.requests, []);
  });

  it("ends a comment with the made-with footer only when the team's stamp is on", async () => {
    const stamped = kit(true);
    stamped.http.answers('POST', `${API}/issue/ENG-12/comment`, 201, '{"id":"1"}');
    assert.deepEqual(await trackerOf(stamped.ports).comment(TARGET, postOf('Done.')), { kind: 'done' });
    assert.deepEqual(onlyBody(stamped.http), { body: textAdf('Done.', stampCredit()) });

    const plain = kit(false);
    plain.http.answers('POST', `${API}/issue/ENG-12/comment`, 201, '{"id":"1"}');
    assert.deepEqual(await trackerOf(plain.ports).comment(TARGET, postOf('Done.')), { kind: 'done' });
    assert.deepEqual(onlyBody(plain.http), { body: textAdf('Done.') });
    assert.notDeepEqual(textAdf('Done.', stampCredit()), textAdf('Done.'));
  });

  it('waits out a rate limit on a real timer, then asks again', async () => {
    const { ports, http } = kit();
    http.answers('GET', `${API}/myself`, 429, '', { 'retry-after': '0' }).answers('GET', `${API}/myself`, 200, '{"accountId":"a1"}');
    assert.deepEqual(await trackerOf(ports).viewer(REPO), { kind: 'found', login: 'a1' });
    assert.equal(http.requests.length, 3);
  });

  it("signs in with the way its section picks: a classic token at the site's own host, with no cloud id read (T5922)", async () => {
    const http = new FakeHttp().answers('GET', `${SITE_API}/myself`, 200, '{"accountId":"a1"}');
    const credentials = new FakeCredentials().saves('teamrig-jira-acme', 'someone@example.com:the-token');
    const ports = portsOf(adapter, connectorDeps({ http, credentials, stamp: true }), { site: 'acme', projects: ['ENG'], signIn: 'classic-token' });
    assert.deepEqual(await trackerOf(ports).viewer(REPO), { kind: 'found', login: 'a1' });
    assert.deepEqual(http.requests.map((request) => request.url), [`${SITE_API}/myself`]);
  });
});
