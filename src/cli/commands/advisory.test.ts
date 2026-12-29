import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OpenAdvisory } from '../../issues/advisories.ts';
import { outsideText } from '../../outside-text/outside-text.ts';
import { FakeAdvisories } from '../../testing/fake-advisories.ts';
import { testTask } from '../../testing/task.ts';
import { acceptOn, approvalRefusal, collaboratorsOn, type AcceptRun, type CollaboratorRun } from './advisory.ts';

const REPO = 'acme/web';
const OPEN: OpenAdvisory = { id: 'GHSA-aaaa-aaaa-aaaa', summary: outsideText('A report\u001b[2J'), state: 'triage', collaborators: { users: ['ann'], teams: ['core'] } };
const DRAFT: OpenAdvisory = { id: 'GHSA-bbbb-bbbb-bbbb', summary: outsideText('A draft'), state: 'draft', collaborators: { users: ['dave'], teams: [] } };

function runOn(host: FakeAdvisories, overrides: Partial<CollaboratorRun> = {}): { run: CollaboratorRun; said: string[] } {
  const said: string[] = [];
  const run: CollaboratorRun = { advisories: host, repo: REPO, change: { kind: 'add', login: 'dave' }, only: undefined, write: true, say: (line) => said.push(line), ...overrides };
  return { run, said };
}

describe('github advisory collaborators: one repository (T7373)', () => {
  it('previews the advisories to change, the summary escaped, and writes nothing', async () => {
    const host = new FakeAdvisories().holds(REPO, OPEN).holds(REPO, DRAFT);
    const { run, said } = runOn(host, { write: false });
    assert.deepEqual(await collaboratorsOn(run), { changed: 0, failed: false });
    assert.deepEqual(said, ['REPO acme/web: 1 open advisory(ies) to change, 1 already as asked', 'ADD dave GHSA-aaaa-aaaa-aaaa (triage): A report\\x1b[2J']);
    assert.deepEqual(host.calls, []);
  });

  it('adds the login with every other user and team kept, and leaves an advisory that has it', async () => {
    const host = new FakeAdvisories().holds(REPO, OPEN).holds(REPO, DRAFT);
    assert.deepEqual(await collaboratorsOn(runOn(host).run), { changed: 1, failed: false });
    assert.deepEqual(host.of(REPO, OPEN.id)?.collaborators, { users: ['ann', 'dave'], teams: ['core'] });
    assert.equal(host.calls.length, 1);
  });

  it('removes the login only from the one advisory --advisory names, case aside', async () => {
    const host = new FakeAdvisories().holds(REPO, DRAFT).holds(REPO, { ...OPEN, collaborators: { users: ['dave'], teams: [] } });
    const { run } = runOn(host, { change: { kind: 'remove', login: 'Dave' }, only: 'ghsa-bbbb-bbbb-bbbb' });
    assert.deepEqual(await collaboratorsOn(run), { changed: 1, failed: false });
    assert.deepEqual(host.of(REPO, DRAFT.id)?.collaborators.users, []);
    assert.deepEqual(host.of(REPO, OPEN.id)?.collaborators.users, ['dave']);
  });

  it('fails an --advisory that is no open one, a failed read and a failed write, naming what was done', async () => {
    const missing = runOn(new FakeAdvisories().holds(REPO, OPEN), { only: 'GHSA-cccc-cccc-cccc' });
    assert.deepEqual(await collaboratorsOn(missing.run), { changed: 0, failed: true });
    assert.deepEqual(missing.said, ['FAILED acme/web: no open advisory GHSA-cccc-cccc-cccc (in triage or a draft) that this access can see']);
    const unread = runOn(new FakeAdvisories().failsRead('no token'));
    assert.deepEqual(await collaboratorsOn(unread.run), { changed: 0, failed: true });
    assert.deepEqual(unread.said, ['FAILED acme/web: no token']);
    const host = new FakeAdvisories().holds(REPO, OPEN).failsEdit('rate limited');
    const refused = runOn(host);
    assert.deepEqual(await collaboratorsOn(refused.run), { changed: 0, failed: true });
    assert.equal(refused.said.at(-1), 'FAILED acme/web: 0 of 1 advisory(ies) changed, then: rate limited; a rerun changes the rest');
    assert.deepEqual(host.of(REPO, OPEN.id)?.collaborators.users, ['ann']);
  });
});

describe('github advisory collaborators: the approval an add needs (T7373)', () => {
  const approved = testTask({
    id: 'T9',
    owner: 'gh',
    status: 'waiting',
    waits: [{ kind: 'approval', who: 'lead' }],
    answer: { verdict: 'approved', by: 'lead', at: '2030-01-07T11:00:00.000Z', note: 'ok to add Dave on the open advisories' },
  });
  const check = { id: 'T9', task: approved, caller: 'gh', approvers: ['lead'], named: 'dave', act: 'add dave' };

  it('lets an add go on the caller task its leader approved naming the login, and a leaderless caller alone', () => {
    assert.equal(approvalRefusal(check), undefined);
    assert.equal(approvalRefusal({ ...check, task: undefined, approvers: [] }), undefined);
  });

  it('refuses a missing task, another session task, no approval and an approval naming another login', () => {
    assert.equal(approvalRefusal({ ...check, task: undefined }), 'T9 is no task in the register: give --task a task of yours approved to add dave');
    assert.equal(approvalRefusal({ ...check, caller: 'other' }), "T9 is gh's task, not other's: give --task one of your own");
    assert.equal(approvalRefusal({ ...check, task: { ...approved, answer: null } }), 'T9 has no approval of lead: set it waiting approval:lead with a note naming dave');
    assert.equal(approvalRefusal({ ...check, named: 'eve', act: 'add eve' }), 'the approval of T9 does not name eve: ask for an approval naming eve');
  });
});

describe('github advisory accept: one repository (T7616)', () => {
  function acceptRun(host: FakeAdvisories, overrides: Partial<AcceptRun> = {}): { run: AcceptRun; said: string[] } {
    const said: string[] = [];
    return { run: { advisories: host, repo: REPO, id: OPEN.id, write: true, say: (line) => said.push(line), ...overrides }, said };
  }

  it('previews the report to accept, its summary escaped, and writes nothing', async () => {
    const host = new FakeAdvisories().holds(REPO, OPEN);
    const { run, said } = acceptRun(host, { write: false });
    assert.equal(await acceptOn(run), 'accepted');
    assert.deepEqual(said, ['ACCEPT acme/web GHSA-aaaa-aaaa-aaaa (triage to draft): A report\\x1b[2J']);
    assert.deepEqual(host.accepts, []);
    assert.equal(host.of(REPO, OPEN.id)?.state, 'triage');
  });

  it('accepts the report the id names, case aside, as a draft', async () => {
    const host = new FakeAdvisories().holds(REPO, OPEN).holds(REPO, DRAFT);
    assert.equal(await acceptOn(acceptRun(host, { id: 'ghsa-aaaa-aaaa-aaaa' }).run), 'accepted');
    assert.deepEqual(host.accepts, [`${REPO} ${OPEN.id}`]);
    assert.equal(host.of(REPO, OPEN.id)?.state, 'draft');
  });

  it('leaves a draft as it is, so a rerun after an accept changes nothing', async () => {
    const host = new FakeAdvisories().holds(REPO, DRAFT);
    const { run, said } = acceptRun(host, { id: DRAFT.id });
    assert.equal(await acceptOn(run), 'draft');
    assert.deepEqual(said, ['UNCHANGED acme/web GHSA-bbbb-bbbb-bbbb: already a draft: A draft']);
    assert.deepEqual(host.accepts, []);
  });

  it('says absent for an id the repository does not hold open, and fails a failed read or accept', async () => {
    const absent = acceptRun(new FakeAdvisories().holds(REPO, DRAFT));
    assert.equal(await acceptOn(absent.run), 'absent');
    assert.deepEqual(absent.said, []);
    const unread = acceptRun(new FakeAdvisories().failsRead('no token'));
    assert.equal(await acceptOn(unread.run), 'failed');
    assert.deepEqual(unread.said, ['FAILED acme/web: no token']);
    const host = new FakeAdvisories().holds(REPO, OPEN).failsAccept('rate limited');
    const refused = acceptRun(host);
    assert.equal(await acceptOn(refused.run), 'failed');
    assert.equal(refused.said.at(-1), 'FAILED acme/web: rate limited');
    assert.equal(host.of(REPO, OPEN.id)?.state, 'triage');
  });
});

describe('github advisory accept: the approval it needs (T7616)', () => {
  const approved = testTask({
    id: 'T9',
    owner: 'gh',
    status: 'waiting',
    waits: [{ kind: 'approval', who: 'lead' }],
    answer: { verdict: 'approved', by: 'lead', at: '2030-01-07T11:00:00.000Z', note: 'accept GHSA-aaaa-aaaa-aaaa, a real path escape' },
  });
  const check = { id: 'T9', task: approved, caller: 'gh', approvers: ['lead'], named: OPEN.id, act: `accept ${OPEN.id}` };

  it('lets an accept go on an approval naming the advisory id, and refuses one naming another', () => {
    assert.equal(approvalRefusal(check), undefined);
    assert.equal(approvalRefusal({ ...check, named: DRAFT.id, act: `accept ${DRAFT.id}` }), `the approval of T9 does not name ${DRAFT.id}: ask for an approval naming ${DRAFT.id}`);
    assert.equal(approvalRefusal({ ...check, task: undefined }), `T9 is no task in the register: give --task a task of yours approved to accept ${OPEN.id}`);
  });
});
