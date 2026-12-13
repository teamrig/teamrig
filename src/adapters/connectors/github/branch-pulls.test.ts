import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGh, ghPull } from '../../../testing/fake-gh.ts';
import { branchPullsIn, readBranchPulls } from './branch-pulls.ts';
import { isIssueQuery } from './gh.ts';
import { BRANCH_PULLS_BATCH, branchPullsArgs, HEAD_VARIABLES } from './queries.ts';
import type { RepoAccess } from './tokens.ts';

const TOKEN: RepoAccess = { env: { HOME: '/u', GH_TOKEN: 'read-token' }, owner: 'acme', scope: 'acme', credential: 'teamrig-gh-acme', save: 'save teamrig-gh-acme' };

describe('readBranchPulls (codehost.branch-pulls, T6932)', () => {
  it("maps each branch to the states of the pull requests it heads, a fork's left out and a branch heading none to none", async () => {
    const gh = new FakeGh().holdsPulls('acme/web', [
      ghPull('acme/web', 1, { head: 't1-merged', state: 'MERGED' }),
      ghPull('acme/web', 2, { head: 't2-open', state: 'OPEN' }),
      ghPull('acme/web', 3, { head: 't2-open', state: 'CLOSED' }),
      ghPull('acme/web', 4, { head: 't3-fork', state: 'OPEN', fork: true }),
    ]);
    const read = await readBranchPulls(gh, TOKEN, 'acme/web', ['t1-merged', 't2-open', 't3-fork', 't4-none']);
    assert.equal(read.kind, 'read');
    assert.deepEqual(read.kind === 'read' ? Object.fromEntries(read.states) : {}, { 't1-merged': ['merged'], 't2-open': ['open', 'closed'], 't3-fork': [], 't4-none': [] });
    assert.equal(gh.ran.length, 1);
  });

  it('reads a batch at a time, each a query gh.ts lets through, the last batch filled with its last name', async () => {
    const gh = new FakeGh().holdsPulls('acme/web', []);
    const branches = Array.from({ length: BRANCH_PULLS_BATCH + 2 }, (_, index) => `t${String(index)}-x`);
    const read = await readBranchPulls(gh, TOKEN, 'acme/web', branches);
    assert.equal(read.kind === 'read' ? read.states.size : 0, branches.length);
    assert.equal(gh.ran.length, 2);
    assert.ok(gh.ran.every((request) => isIssueQuery(request.args)));
    const last = gh.ran[1]?.args ?? [];
    assert.ok(last.includes(`${HEAD_VARIABLES.at(-1) ?? ''}=${branches.at(-1) ?? ''}`), last.join(' '));
  });

  it('fails as one line when gh fails, and on a repository that is not owner/name', async () => {
    const gh = new FakeGh().failsPulls('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 502\n' });
    assert.equal((await readBranchPulls(gh, TOKEN, 'acme/web', ['t1'])).kind, 'failed');
    assert.deepEqual(await readBranchPulls(new FakeGh(), TOKEN, 'acme', ['t1']), { kind: 'failed', reason: 'acme is not owner/name: check github.repos' });
  });

  it('fails as one line when gh answers with no repository', async () => {
    const gh = new FakeGh().failsPulls('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{"data":{"repository":null}}', stderr: '' });
    assert.deepEqual(await readBranchPulls(gh, TOKEN, 'acme/web', ['t1']), { kind: 'failed', reason: 'gh printed no answer of the pull requests the branches of acme/web head' });
  });
});

describe('branchPullsIn', () => {
  const answer = (connection: unknown): string => JSON.stringify({ data: { repository: { [HEAD_VARIABLES[0] ?? '']: connection } } });

  it('reads a branch heading more pull requests than the read lists as heading an open one, so it is kept', () => {
    assert.deepEqual(Object.fromEntries(branchPullsIn(answer({ totalCount: 21, nodes: [{ state: 'MERGED', isCrossRepository: false }] }), ['t1']) ?? []), { t1: ['merged', 'open'] });
  });

  it('reads no answer of another shape: no JSON, a missing connection, or a state it does not know', () => {
    assert.equal(branchPullsIn('not json', ['t1']), undefined);
    assert.equal(branchPullsIn(JSON.stringify({ data: { repository: {} } }), ['t1']), undefined);
    assert.equal(branchPullsIn(answer({ totalCount: 1, nodes: [{ state: 'DRAFT', isCrossRepository: false }] }), ['t1']), undefined);
  });

  it('reads no answer from an answer with no data, a connection that is no record, or nodes or a count of the wrong type', () => {
    assert.equal(branchPullsIn('[]', ['t1']), undefined);
    assert.equal(branchPullsIn(JSON.stringify({ data: null }), ['t1']), undefined);
    assert.equal(branchPullsIn(answer('open'), ['t1']), undefined);
    assert.equal(branchPullsIn(answer({ totalCount: 1, nodes: 'none' }), ['t1']), undefined);
    assert.equal(branchPullsIn(answer({ totalCount: '1', nodes: [] }), ['t1']), undefined);
    assert.equal(branchPullsIn(answer({ totalCount: 1, nodes: ['MERGED'] }), ['t1']), undefined);
  });

  it('reads a branch heading no pull request, and one heading only a closed one', () => {
    const two = JSON.stringify({ data: { repository: { [HEAD_VARIABLES[0] ?? '']: { totalCount: 0, nodes: [] }, [HEAD_VARIABLES[1] ?? '']: { totalCount: 1, nodes: [{ state: 'CLOSED' }] } } } });
    assert.deepEqual(Object.fromEntries(branchPullsIn(two, ['t1', 't2']) ?? []), { t1: [], t2: ['closed'] });
  });
});

describe('branchPullsArgs', () => {
  it('names every head variable once, each a raw field', () => {
    const args = branchPullsArgs('acme', 'web', HEAD_VARIABLES.map(() => 'b'));
    assert.ok(isIssueQuery(args));
    assert.equal(args.filter((arg) => arg === '-F').length, 0);
  });
});
