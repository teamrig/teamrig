import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Advisories, OpenAdvisory } from '../../issues/host.ts';
import { FakeIssueHost } from '../../testing/fake-issue-host.ts';
import { testTask } from '../../testing/task.ts';
import { addRefusal, collaboratorsOn, type CollaboratorRun } from './advisory.ts';

const REPO = 'acme/web';
const OPEN: OpenAdvisory = { id: 'GHSA-aaaa-aaaa-aaaa', summary: 'A report\u001b[2J', state: 'triage', collaborators: { users: ['ann'], teams: ['core'] } };
const DRAFT: OpenAdvisory = { id: 'GHSA-bbbb-bbbb-bbbb', summary: 'A draft', state: 'draft', collaborators: { users: ['dave'], teams: [] } };

function advisoriesOf(host: FakeIssueHost): Advisories {
  const advisories = host.advisories;
  assert.ok(advisories !== undefined);
  return advisories;
}

function runOn(host: FakeIssueHost, overrides: Partial<CollaboratorRun> = {}): { run: CollaboratorRun; said: string[] } {
  const said: string[] = [];
  const run: CollaboratorRun = { advisories: advisoriesOf(host), repo: REPO, change: { kind: 'add', login: 'dave' }, only: undefined, write: true, say: (line) => said.push(line), ...overrides };
  return { run, said };
}

describe('advisory collaborators: one repository (T7373)', () => {
  it('previews the advisories to change, the summary escaped, and writes nothing', async () => {
    const host = new FakeIssueHost().holdsAdvisory(REPO, OPEN).holdsAdvisory(REPO, DRAFT);
    const { run, said } = runOn(host, { write: false });
    assert.deepEqual(await collaboratorsOn(run), { changed: 0, failed: false });
    assert.deepEqual(said, ['REPO acme/web: 1 open advisory(ies) to change, 1 already as asked', 'ADD dave GHSA-aaaa-aaaa-aaaa (triage): A report\\x1b[2J']);
    assert.deepEqual(host.calls, []);
  });

  it('adds the login with every other user and team kept, and leaves an advisory that has it', async () => {
    const host = new FakeIssueHost().holdsAdvisory(REPO, OPEN).holdsAdvisory(REPO, DRAFT);
    assert.deepEqual(await collaboratorsOn(runOn(host).run), { changed: 1, failed: false });
    assert.deepEqual(host.advisoryOf(REPO, OPEN.id)?.collaborators, { users: ['ann', 'dave'], teams: ['core'] });
    assert.equal(host.calls.length, 1);
  });

  it('removes the login only from the one advisory --advisory names, case aside', async () => {
    const host = new FakeIssueHost().holdsAdvisory(REPO, DRAFT).holdsAdvisory(REPO, { ...OPEN, collaborators: { users: ['dave'], teams: [] } });
    const { run } = runOn(host, { change: { kind: 'remove', login: 'Dave' }, only: 'ghsa-bbbb-bbbb-bbbb' });
    assert.deepEqual(await collaboratorsOn(run), { changed: 1, failed: false });
    assert.deepEqual(host.advisoryOf(REPO, DRAFT.id)?.collaborators.users, []);
    assert.deepEqual(host.advisoryOf(REPO, OPEN.id)?.collaborators.users, ['dave']);
  });

  it('fails an --advisory that is no open one, a failed read and a failed write, naming what was done', async () => {
    const missing = runOn(new FakeIssueHost().holdsAdvisory(REPO, OPEN), { only: 'GHSA-cccc-cccc-cccc' });
    assert.deepEqual(await collaboratorsOn(missing.run), { changed: 0, failed: true });
    assert.deepEqual(missing.said, ['FAILED acme/web: no open advisory GHSA-cccc-cccc-cccc (in triage or a draft) that this access can see']);
    const unread = runOn(new FakeIssueHost().failsAdvisoryRead('no token'));
    assert.deepEqual(await collaboratorsOn(unread.run), { changed: 0, failed: true });
    assert.deepEqual(unread.said, ['FAILED acme/web: no token']);
    const host = new FakeIssueHost().holdsAdvisory(REPO, OPEN).failsAdvisoryEdit('rate limited');
    const refused = runOn(host);
    assert.deepEqual(await collaboratorsOn(refused.run), { changed: 0, failed: true });
    assert.equal(refused.said.at(-1), 'FAILED acme/web: 0 of 1 advisory(ies) changed, then: rate limited; a rerun changes the rest');
    assert.deepEqual(host.advisoryOf(REPO, OPEN.id)?.collaborators.users, ['ann']);
  });
});

describe('advisory collaborators: the approval an add needs (T7373)', () => {
  const approved = testTask({
    id: 'T9',
    owner: 'gh',
    status: 'waiting',
    waits: [{ kind: 'approval', who: 'lead' }],
    answer: { verdict: 'approved', by: 'lead', at: '2030-01-07T11:00:00.000Z', note: 'ok to add Dave on the open advisories' },
  });
  const check = { id: 'T9', task: approved, caller: 'gh', approvers: ['lead'], login: 'dave' };

  it('lets an add go on the caller task its leader approved naming the login, and a leaderless caller alone', () => {
    assert.equal(addRefusal(check), undefined);
    assert.equal(addRefusal({ ...check, task: undefined, approvers: [] }), undefined);
  });

  it('refuses a missing task, another session task, no approval and an approval naming another login', () => {
    assert.equal(addRefusal({ ...check, task: undefined }), 'T9 is no task in the register: give --task a task of yours approved to add dave');
    assert.equal(addRefusal({ ...check, caller: 'other' }), "T9 is gh's task, not other's: give --task one of your own");
    assert.equal(addRefusal({ ...check, task: { ...approved, answer: null } }), 'T9 has no approval of lead: set it waiting approval:lead with a note naming dave');
    assert.equal(addRefusal({ ...check, login: 'eve' }), 'the approval of T9 does not name eve: ask for an approval naming that login');
  });
});
