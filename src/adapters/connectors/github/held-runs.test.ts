import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { secretScanner } from '../../../testing/adapter-deps.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { FakeGh } from '../../../testing/fake-gh.ts';
import { isHeldRunsRead, isPullFilesRead, isPullRead, isRunApprove, type GhRunner } from './gh.ts';
import { GITHUB_FILES_MAX, heldRunPullIn, heldRunsIn } from './held-runs.ts';
import { GitHubIssueHost } from './host.ts';
import { RepoTokens } from './tokens.ts';

const HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TARGET = { repo: 'acme/web', number: 7 };

function hostWith(gh: GhRunner, credentials = new FakeCredentials().saves('teamrig-gh-acme', 'acme-token')): GitHubIssueHost {
  return new GitHubIssueHost(gh, new RepoTokens(credentials, { HOME: '/u' }), secretScanner(['tok_[a-z0-9]{8}']), true);
}

function pull(more: Record<string, unknown> = {}): Record<string, unknown> {
  return { state: 'open', changed_files: 2, head: { sha: HEAD, repo: { full_name: 'Someone/Web' } }, ...more };
}

function run(id: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: 'ci', event: 'pull_request', status: 'action_required', head_sha: HEAD, head_repository: { full_name: 'Someone/Web' }, ...more };
}

describe('GitHub held runs (T3200)', () => {
  it("reads a pull request's state, head, head repository in lowercase and file count, and nothing of another shape", () => {
    assert.deepEqual(heldRunPullIn(JSON.stringify(pull())), { open: true, head: HEAD, headRepo: 'someone/web', changedFiles: 2 });
    assert.deepEqual(heldRunPullIn(JSON.stringify(pull({ state: 'closed', head: { sha: HEAD, repo: null } }))), { open: false, head: HEAD, headRepo: undefined, changedFiles: 2 });
    assert.equal(heldRunPullIn(JSON.stringify(pull({ head: { sha: 'abc' } }))), undefined);
    assert.equal(heldRunPullIn(JSON.stringify(pull({ changed_files: -1 }))), undefined);
    assert.equal(heldRunPullIn('not json'), undefined);
  });

  it('keeps only the runs that wait for approval, any event but pull_request privileged, and refuses a list of another shape', () => {
    const page = { workflow_runs: [run(1), run(2, { event: 'pull_request_target' }), run(3, { status: 'completed' }), run(4, { head_repository: null })] };
    assert.deepEqual(heldRunsIn(JSON.stringify(page)), [
      { id: 1, name: 'ci', head: HEAD, headRepo: 'someone/web', privileged: false },
      { id: 2, name: 'ci', head: HEAD, headRepo: 'someone/web', privileged: true },
      { id: 4, name: 'ci', head: HEAD, headRepo: undefined, privileged: false },
    ]);
    assert.equal(heldRunsIn(JSON.stringify({ workflow_runs: [{ id: 'x' }] })), undefined);
    assert.equal(heldRunsIn(JSON.stringify({})), undefined);
  });

  it('reads the pull request through its one REST read, missing for one GitHub does not show', async () => {
    const gh = new FakeGh().holdsPullRecord('acme/web', 7, pull());
    const approvals = hostWith(gh).runApprovals;
    assert.deepEqual(await approvals.heldRunPull(TARGET), { kind: 'read', pull: { open: true, head: HEAD, headRepo: 'someone/web', changedFiles: 2 } });
    assert.deepEqual(await approvals.heldRunPull({ repo: 'acme/web', number: 8 }), { kind: 'missing' });
    assert.ok(gh.ran.every((request) => isPullRead(request.args)));
    assert.equal(approvals.filesMax, GITHUB_FILES_MAX);
    assert.deepEqual(approvals.ciPaths, ['.github/**']);
  });

  it('reads as many file pages as the count needs, stopping at a short page, a rename by both paths', async () => {
    const files = [...Array.from({ length: 249 }, (_, at) => `src/f${String(at)}.ts`), { filename: 'docs/b.md', from: 'src/b.md' }];
    const gh = new FakeGh().pullFiles('acme/web#7', files);
    const read = await hostWith(gh).runApprovals.allPullFiles(TARGET, 400);
    assert.equal(read.kind, 'read');
    assert.equal(read.kind === 'read' ? read.listed : 0, 250);
    assert.equal(read.kind === 'read' ? read.paths.length : 0, 251);
    assert.equal(gh.ran.length, 3);
    assert.ok(gh.ran.every((request) => isPullFilesRead(request.args)));
    const one = new FakeGh().pullFiles('acme/web#7', ['a.ts']);
    assert.deepEqual(await hostWith(one).runApprovals.allPullFiles(TARGET, 1), { kind: 'read', paths: ['a.ts'], leftOut: 0, listed: 1, perRead: 100 });
    assert.deepEqual(await hostWith(new FakeGh()).runApprovals.allPullFiles(TARGET, 1), { kind: 'failed', reason: 'GitHub shows no pull request acme/web#7: it is an issue, or one this access cannot see' });
  });

  it('reads the held runs of one full sha only, and runs nothing for another commit id', async () => {
    const gh = new FakeGh().holdsHeldRuns('acme/web', HEAD, [run(9)]);
    const approvals = hostWith(gh).runApprovals;
    assert.deepEqual(await approvals.heldRuns('acme/web', HEAD), { kind: 'read', runs: [{ id: 9, name: 'ci', head: HEAD, headRepo: 'someone/web', privileged: false }] });
    assert.ok(gh.ran.every((request) => isHeldRunsRead(request.args)));
    gh.forget();
    assert.deepEqual(await approvals.heldRuns('acme/web', 'abc1234'), { kind: 'failed', reason: '"abc1234" is no full commit sha' });
    assert.equal(gh.ran.length, 0);
  });

  it("approves one run with the owner's token, and says how to give a token without Actions write the approval", async () => {
    const gh = new FakeGh();
    assert.deepEqual(await hostWith(gh).runApprovals.approveRun('acme/web', 9), { kind: 'done' });
    assert.ok(gh.ran.every((request) => isRunApprove(request.args)));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-token']);
    const refused = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    const end = await hostWith(refused).runApprovals.approveRun('acme/web', 9);
    assert.equal(end.kind, 'failed');
    assert.match(end.kind === 'failed' ? end.reason : '', /set Actions to Read and write/u);
    const stopped = new FakeGh().failsWrite({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(stopped).runApprovals.approveRun('acme/web', 9), { kind: 'failed', reason: 'gh was stopped (SIGTERM) on its way to approve run 9 of acme/web: look on GitHub before a rerun' });
  });
});
