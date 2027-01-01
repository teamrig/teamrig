import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { secretScanner } from '../../../testing/adapter-deps.ts';
import { outsideText } from '../../../plugin-api/index.ts';
import { FakeCredentials, TEST_OWNERS } from '../../../testing/fake-credentials.ts';
import { FakeGh, restAdvisory, sentOf, type FakeAdvisory } from '../../../testing/fake-gh.ts';
import { assertSameHeld } from '../../../testing/held-texts.ts';
import { advisoriesIn, GitHubAdvisories } from './advisories.ts';
import { advisoryListArgs, advisoryReadArgs, isAdvisoryAccept, isAdvisoryCollaboratorsEdit, isAdvisoryList, isAdvisoryRead, type GhRunner } from './gh.ts';
import { RepoTokens } from './tokens.ts';

const ENV = { HOME: '/u' };
const REPO = 'acme/web';
const TRIAGED: FakeAdvisory = { id: 'GHSA-2222-3333-4444', state: 'triage', summary: 'Path escape', users: ['reporter-1'], teams: [] };
const DRAFT: FakeAdvisory = { id: 'GHSA-4444-5555-6666', state: 'draft', summary: 'Token leak', users: [], teams: ['security'] };
const PUBLISHED: FakeAdvisory = { id: 'GHSA-6666-7777-8888', state: 'published', summary: 'Old one', users: ['someone'], teams: [] };

function advisoriesWith(gh: GhRunner, credentials: FakeCredentials = new FakeCredentials().savesTokensFor(TEST_OWNERS)): GitHubAdvisories {
  return new GitHubAdvisories(gh, new RepoTokens(credentials, ENV), secretScanner(['tok_[a-z0-9]{8}']));
}

describe('GitHubAdvisories (T7373)', () => {
  it('reads the triage and draft advisories through the allowlisted reads, with who collaborates on each, and leaves out a published one', async () => {
    const gh = new FakeGh().holdsAdvisories(REPO, [TRIAGED, DRAFT, PUBLISHED]);
    assertSameHeld(await advisoriesWith(gh).openAdvisories(REPO), {
      kind: 'read',
      advisories: [
        { id: TRIAGED.id, summary: outsideText('Path escape'), state: 'triage', collaborators: { users: ['reporter-1'], teams: [] } },
        { id: DRAFT.id, summary: outsideText('Token leak'), state: 'draft', collaborators: { users: [], teams: ['security'] } },
      ],
    });
    assert.deepEqual(
      gh.ran.map((request) => request.args),
      [advisoryListArgs(REPO, 'triage'), advisoryListArgs(REPO, 'draft')],
    );
    assert.ok(gh.ran.every((request) => isAdvisoryList(request.args) && request.input === undefined));
  });

  it("sets both lists whole through the allowlisted edit, with the owner's token", async () => {
    const gh = new FakeGh().holdsAdvisories(REPO, [TRIAGED]);
    const credentials = new FakeCredentials().saves('teamrig-gh-acme', 'acme-advisory-token');
    const end = await advisoriesWith(gh, credentials).setCollaborators(REPO, TRIAGED.id, { users: ['reporter-1', 'new-helper'], teams: [] });
    assert.deepEqual(end, { kind: 'done' });
    assert.deepEqual(gh.ran.map(sentOf), [
      {
        args: ['api', `repos/${REPO}/security-advisories/${TRIAGED.id}`, '-X', 'PATCH', '--input', '-'],
        input: JSON.stringify({ collaborating_users: ['reporter-1', 'new-helper'], collaborating_teams: [] }),
      },
    ]);
    assert.ok(isAdvisoryCollaboratorsEdit(gh.ran[0] ?? { args: [] }));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-advisory-token']);
    assert.deepEqual(gh.advisoriesOf(REPO)[0]?.users, ['reporter-1', 'new-helper']);
  });

  it('refuses an id that is no GHSA id before gh runs', async () => {
    const gh = new FakeGh();
    const end = await advisoriesWith(gh).setCollaborators(REPO, '../../issues/7', { users: [], teams: [] });
    assert.equal(end.kind, 'failed');
    assert.deepEqual(gh.ran, []);
  });

  it('says what to give the token when GitHub refuses it the advisories, and a missing advisory as not there', async () => {
    const refused = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' }).holdsAdvisories(REPO, [TRIAGED]);
    const noRight = await advisoriesWith(refused).setCollaborators(REPO, TRIAGED.id, { users: ['a-user'], teams: [] });
    assert.ok(noRight.kind === 'failed' && noRight.reason.includes('set Repository security advisories to Read and write'), JSON.stringify(noRight));
    const missing = await advisoriesWith(new FakeGh().holdsAdvisories(REPO, [])).setCollaborators(REPO, TRIAGED.id, { users: [], teams: [] });
    assert.ok(missing.kind === 'failed' && missing.reason.startsWith(`the advisory ${TRIAGED.id} of ${REPO} is not there`), JSON.stringify(missing));
    const readRefused = new FakeGh().answers(REPO, { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by integration (HTTP 403)\n' });
    const read = await advisoriesWith(readRefused).openAdvisories(REPO);
    assert.ok(read.kind === 'failed' && read.reason.includes(`may not read the triage security advisories of ${REPO}`), JSON.stringify(read));
  });

  it("accepts a report in triage as a draft through the allowlisted edit, with the owner's token (T7616)", async () => {
    const gh = new FakeGh().holdsAdvisories(REPO, [TRIAGED, DRAFT]);
    const credentials = new FakeCredentials().saves('teamrig-gh-acme', 'acme-advisory-token');
    assert.deepEqual(await advisoriesWith(gh, credentials).acceptReport(REPO, TRIAGED.id), { kind: 'done' });
    assert.deepEqual(gh.ran.map(sentOf), [{ args: ['api', `repos/${REPO}/security-advisories/${TRIAGED.id}`, '-X', 'PATCH', '--input', '-'], input: JSON.stringify({ state: 'draft' }) }]);
    assert.ok(isAdvisoryAccept(gh.ran[0] ?? { args: [] }));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-advisory-token']);
    assert.deepEqual(gh.advisoriesOf(REPO).map((advisory) => advisory.state), ['draft', 'draft']);
  });

  it('refuses an accept of an id that is no GHSA id before gh runs, and says why GitHub refused one', async () => {
    const gh = new FakeGh();
    const bad = await advisoriesWith(gh).acceptReport(REPO, '../../issues/7');
    assert.equal(bad.kind, 'failed');
    assert.deepEqual(gh.ran, []);
    const missing = await advisoriesWith(new FakeGh().holdsAdvisories(REPO, [])).acceptReport(REPO, TRIAGED.id);
    assert.ok(missing.kind === 'failed' && missing.reason.startsWith(`the report ${TRIAGED.id} of ${REPO} is not there`), JSON.stringify(missing));
    const refused = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    const noRight = await advisoriesWith(refused).acceptReport(REPO, TRIAGED.id);
    assert.ok(noRight.kind === 'failed' && noRight.reason.includes(`may not accept the report ${TRIAGED.id}`), JSON.stringify(noRight));
  });

  it('fails a read when a page is full, so a grant over every open advisory never misses one', async () => {
    const many = Array.from({ length: 100 }, (_, index): FakeAdvisory => ({ ...TRIAGED, id: `GHSA-2222-3333-${String(index).padStart(4, '2').replace(/[01]/gu, 'c')}` }));
    const read = await advisoriesWith(new FakeGh().holdsAdvisories(REPO, many)).openAdvisories(REPO);
    assert.ok(read.kind === 'failed' && read.reason.includes('100 or more triage advisories'), JSON.stringify(read));
  });
});

describe('GitHubAdvisories.advisorySight (T7083)', () => {
  it('reads one advisory through the allowlisted read and gives its state', async () => {
    const gh = new FakeGh().holdsAdvisories(REPO, [TRIAGED]);
    assert.deepEqual(await advisoriesWith(gh).advisorySight(REPO, TRIAGED.id), { kind: 'visible', state: 'triage' });
    assert.deepEqual(
      gh.ran.map((request) => request.args),
      [advisoryReadArgs(REPO, TRIAGED.id)],
    );
    assert.ok(gh.ran.every((request) => isAdvisoryRead(request.args) && request.input === undefined));
  });

  it('calls an advisory GitHub answers Not Found for hidden, as a token that lost its read sees it', async () => {
    assert.deepEqual(await advisoriesWith(new FakeGh().holdsAdvisories(REPO, [])).advisorySight(REPO, TRIAGED.id), { kind: 'hidden' });
  });

  it('fails on an id that is no GHSA id before gh runs, on another refusal, and on an answer with no state', async () => {
    const gh = new FakeGh();
    const badId = await advisoriesWith(gh).advisorySight(REPO, '../../issues/7');
    assert.equal(badId.kind, 'failed');
    assert.deepEqual(gh.ran, []);
    const refused = new FakeGh().answers(REPO, { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by integration (HTTP 403)\n' });
    const noRight = await advisoriesWith(refused).advisorySight(REPO, TRIAGED.id);
    assert.ok(noRight.kind === 'failed' && noRight.reason.includes(`may not read the advisory ${TRIAGED.id} of ${REPO}`), JSON.stringify(noRight));
    const stateless = new FakeGh().answers(REPO, { end: { kind: 'exited', code: 0 }, stdout: '{"ghsa_id":"x"}', stderr: '' });
    assert.deepEqual(await advisoriesWith(stateless).advisorySight(REPO, TRIAGED.id), { kind: 'failed', reason: `gh printed no advisory state for the advisory ${TRIAGED.id} of ${REPO}` });
  });
});

describe('advisoriesIn', () => {
  it('reads null collaborator lists as none, and the summary as given', () => {
    assertSameHeld(advisoriesIn(JSON.stringify([restAdvisory({ ...DRAFT, teams: [] })]), 'draft'), [{ id: DRAFT.id, summary: outsideText('Token leak'), state: 'draft', collaborators: { users: [], teams: [] } }]);
  });

  it('reads nothing from a page it cannot trust whole: no list, a bad id, another state, a nameless collaborator', () => {
    const good = restAdvisory(TRIAGED);
    for (const page of ['not json', '{}', JSON.stringify([{ ...good, ghsa_id: 'CVE-1' }]), JSON.stringify([{ ...good, state: 'draft' }]), JSON.stringify([{ ...good, collaborating_users: [{ type: 'User' }] }]), JSON.stringify([{ ...good, collaborating_teams: 'security' }])]) {
      assert.equal(advisoriesIn(page, 'triage'), undefined, page);
    }
  });
});
