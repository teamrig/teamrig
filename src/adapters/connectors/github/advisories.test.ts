import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { secretScanner } from '../../../testing/adapter-deps.ts';
import { outsideText } from '../../../plugin-api/index.ts';
import { FakeCredentials, TEST_OWNERS } from '../../../testing/fake-credentials.ts';
import { FakeGh, restAdvisory, sentOf, type FakeAdvisory } from '../../../testing/fake-gh.ts';
import { assertSameHeld } from '../../../testing/held-texts.ts';
import { postOf } from '../../../testing/open-post-gate.ts';
import { advisoriesIn, commentsIn, GitHubAdvisories } from './advisories.ts';
import { advisoryListArgs, isAdvisoryAccept, isAdvisoryCollaboratorsEdit, isAdvisoryComment, isAdvisoryList, isAdvisoryThreadRead, type GhResult, type GhRunner } from './gh.ts';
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

describe("GitHubAdvisories in an advisory's private thread (T8118)", () => {
  const TEXT = 'Thanks for the report.\n\nIt is confirmed; a fix is on its way.';
  const POST = postOf(TEXT);
  const ended = (code: number, stderr: string, stdout = ''): GhResult => ({ end: { kind: 'exited', code }, stdout, stderr });

  it("posts the text as given through the allowlisted line, with the owner's token, and reads it back by the id GitHub gave", async () => {
    const gh = new FakeGh().holdsAdvisories(REPO, [TRIAGED]).holdsAdvisoryThread(REPO, TRIAGED.id, ['Any news?']);
    const advisories = advisoriesWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-advisory-token'));
    assert.deepEqual(await advisories.postAnswer(REPO, TRIAGED.id, POST), { kind: 'posted', commentId: 2 });
    assert.deepEqual(gh.ran.map(sentOf), [{ args: ['api', `repos/${REPO}/security-advisories/${TRIAGED.id}/comments`, '-X', 'POST', '--input', '-'], input: JSON.stringify({ body: TEXT }) }]);
    assert.ok(isAdvisoryComment(gh.ran[0] ?? { args: [] }));
    assertSameHeld(await advisories.readAnswer(REPO, TRIAGED.id, 2), { kind: 'read', comment: { id: 2, body: outsideText(TEXT) } });
    assertSameHeld(await advisories.readThread(REPO, TRIAGED.id), { kind: 'read', comments: [{ id: 1, body: outsideText('Any news?') }, { id: 2, body: outsideText(TEXT) }] });
    assert.ok(gh.ran.slice(1).every((request) => isAdvisoryThreadRead(request.args) && request.input === undefined));
    assert.ok(gh.ran.every((request) => request.env['GH_TOKEN'] === 'acme-advisory-token'));
  });

  it('calls a post refused only when nothing can have been posted: a bad id, no token, no gh, or a request GitHub turned down', async () => {
    const untouched = new FakeGh();
    assert.equal((await advisoriesWith(untouched).postAnswer(REPO, '../../issues/7', POST)).kind, 'refused');
    assert.equal((await advisoriesWith(untouched, new FakeCredentials()).postAnswer(REPO, TRIAGED.id, POST)).kind, 'refused');
    assert.deepEqual(untouched.ran, []);
    const notInstalled: GhRunner = { run: () => Promise.reject(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })) };
    assert.equal((await advisoriesWith(notInstalled).postAnswer(REPO, TRIAGED.id, POST)).kind, 'refused');
    for (const stderr of ['gh: Resource not accessible by personal access token (HTTP 403)\n', 'gh: Not Found (HTTP 404)\n', 'gh: Validation Failed (HTTP 422)\n', 'gh: Bad credentials (HTTP 401)\n']) {
      assert.equal((await advisoriesWith({ run: () => Promise.resolve(ended(1, stderr)) }).postAnswer(REPO, TRIAGED.id, POST)).kind, 'refused', stderr);
    }
  });

  it('calls a post unsure whenever it may have reached GitHub', async () => {
    const ends: readonly GhResult[] = [
      { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' },
      ended(1, 'gh: Server Error (HTTP 502)\n'),
      ended(1, 'gh: Request Timeout (HTTP 408)\n'),
      ended(1, 'read tcp: i/o timeout\n'),
      ended(0, '', 'not json'),
      ended(0, '', JSON.stringify({ body: TEXT })),
    ];
    for (const end of ends) {
      const posted = await advisoriesWith({ run: () => Promise.resolve(end) }).postAnswer(REPO, TRIAGED.id, POST);
      assert.equal(posted.kind, 'unsure', JSON.stringify(end));
    }
    const cut = await advisoriesWith({ run: () => Promise.reject(new Error('the pipe broke')) }).postAnswer(REPO, TRIAGED.id, POST);
    assert.equal(cut.kind, 'unsure');
  });

  it('fails a thread it cannot read whole: a bad id, a missing advisory, a page that is no list of comments, or a full page', async () => {
    const gh = new FakeGh().holdsAdvisories(REPO, [TRIAGED]).holdsAdvisoryThread(REPO, TRIAGED.id, Array.from({ length: 100 }, (_, index) => `note ${String(index)}`));
    const full = await advisoriesWith(gh).readThread(REPO, TRIAGED.id);
    assert.ok(full.kind === 'failed' && full.reason.includes('100 or more comments'), JSON.stringify(full));
    const missing = await advisoriesWith(gh).readThread(REPO, DRAFT.id);
    assert.ok(missing.kind === 'failed' && missing.reason.includes('is not there'), JSON.stringify(missing));
    assert.equal((await advisoriesWith(gh).readThread(REPO, 'GHSA-1')).kind, 'failed');
    assert.equal((await advisoriesWith({ run: () => Promise.resolve(ended(0, '', '{}')) }).readThread(REPO, TRIAGED.id)).kind, 'failed');
  });

  it('fails a read back that is missing, or answers with another comment', async () => {
    const gh = new FakeGh().holdsAdvisories(REPO, [TRIAGED]).holdsAdvisoryThread(REPO, TRIAGED.id, [TEXT]);
    assert.equal((await advisoriesWith(gh).readAnswer(REPO, TRIAGED.id, 9)).kind, 'failed');
    assert.equal((await advisoriesWith(gh).readAnswer(REPO, 'GHSA-1', 1)).kind, 'failed');
    const other = await advisoriesWith({ run: () => Promise.resolve(ended(0, '', JSON.stringify({ id: 3, body: TEXT }))) }).readAnswer(REPO, TRIAGED.id, 1);
    assert.ok(other.kind === 'failed' && other.reason.includes('other than the comment 1'), JSON.stringify(other));
  });
});

describe('commentsIn (T8118)', () => {
  it('reads nothing from a page it cannot trust whole: no list, or an entry with no id or no text', () => {
    assert.deepEqual(commentsIn('[]'), []);
    for (const page of ['not json', '{}', '[1]', JSON.stringify([{ id: 0, body: 'a' }]), JSON.stringify([{ id: '1', body: 'a' }]), JSON.stringify([{ id: 1, body: null }])]) {
      assert.equal(commentsIn(page), undefined, page);
    }
  });
});

describe('advisoriesIn', () => {
  it('names the reporter GitHub gives as the author, and none when it gives none (T8118)', () => {
    const page = JSON.stringify([restAdvisory({ ...DRAFT, reporter: 'finder-1' }), restAdvisory(DRAFT)]);
    assert.deepEqual(advisoriesIn(page, 'draft')?.map((advisory) => advisory.reporter), ['finder-1', undefined]);
  });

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
