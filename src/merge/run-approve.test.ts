import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HeldRun, HeldRunApproval, HostPullFiles } from '../issues/host.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { approveHeldRuns, refusedFiles } from './run-approve.ts';

const REPO = 'acme/app';
const PULL = 'acme/app#7';
const TARGET = { repo: REPO, number: 7 } as const;
const HEAD = 'c'.repeat(40);
const FORK = 'outsider/app';

const run = (id: number, over: Partial<HeldRun> = {}): HeldRun => ({ id, name: 'CI', head: HEAD, headRepo: FORK, privileged: false, ...over });
const filesOf = (paths: readonly string[], over: Partial<{ leftOut: number; listed: number }> = {}): HostPullFiles => ({ kind: 'read', paths, leftOut: 0, listed: paths.length, perRead: 100, ...over });

/** A fake host holding PR #7 open at HEAD from FORK, changing `paths`, with `runs` held at HEAD. */
function hostWith(paths: readonly string[], runs: readonly HeldRun[], files: HostPullFiles = filesOf(paths)): FakeIssueHost {
  return new FakeIssueHost()
    .holdsPull(PULL, { kind: 'read', pull: { open: true, head: HEAD, headRepo: FORK, changedFiles: paths.length } }, files)
    .holdsRuns(REPO, HEAD, { kind: 'read', runs });
}

function approvalOf(host: FakeIssueHost): HeldRunApproval {
  const approval = host.runApprovals;
  assert.ok(approval, 'the fake host approves runs once it holds a pull request');
  return approval;
}

const approvedIds = (host: FakeIssueHost): number[] => host.calls.flatMap((call) => (call.kind === 'run-approve' ? [call.runId] : []));

describe('approveHeldRuns (T3200)', () => {
  it('approves every unprivileged held run of the named head from the pull request\'s own head repository', async () => {
    const host = hostWith(['src/a.ts', 'docs/b.md'], [run(1), run(2, { name: 'Lint' })]);
    const end = await approveHeldRuns(approvalOf(host), TARGET, 'CCCCCCC', []);
    assert.deepEqual(end, { kind: 'approved', head: HEAD, runs: [run(1), run(2, { name: 'Lint' })], passed: 0 });
    assert.deepEqual(approvedIds(host), [1, 2]);
    assert.deepEqual(host.allFileReads, [{ pull: PULL, count: 2 }]);
  });

  it('leaves a privileged run, a run of another commit and one from another repository, counting them passed', async () => {
    const host = hostWith(['src/a.ts'], [run(1), run(2, { privileged: true }), run(3, { head: 'd'.repeat(40) }), run(4, { headRepo: REPO }), run(5, { headRepo: undefined })]);
    const end = await approveHeldRuns(approvalOf(host), TARGET, HEAD, []);
    assert.deepEqual(end, { kind: 'approved', head: HEAD, runs: [run(1)], passed: 4 });
    assert.deepEqual(approvedIds(host), [1]);
  });

  /** A case that must approve nothing: its name, the host, the head named, extra paths, and the reason. */
  const refusals: readonly { readonly name: string; readonly host: () => FakeIssueHost; readonly head?: string; readonly extra?: readonly string[]; readonly reason: RegExp }[] = [
    { name: 'a head that is no commit id', host: () => hostWith(['src/a.ts'], [run(1)]), head: 'ccc', reason: /^ccc is no commit id/u },
    { name: 'a pull request the host does not show', host: () => new FakeIssueHost().holdsRuns(REPO, HEAD, { kind: 'read', runs: [run(1)] }), reason: /shows no pull request acme\/app#7/u },
    { name: 'a closed pull request', host: () => new FakeIssueHost().holdsPull(PULL, { kind: 'read', pull: { open: false, head: HEAD, headRepo: FORK, changedFiles: 1 } }, filesOf(['a'])), reason: /acme\/app#7 is closed/u },
    { name: 'a head that moved since it was read', host: () => hostWith(['src/a.ts'], [run(1)]), head: 'deadbee', reason: /head is cccccccccccc now, not deadbee/u },
    { name: 'a head repository that is gone', host: () => new FakeIssueHost().holdsPull(PULL, { kind: 'read', pull: { open: true, head: HEAD, headRepo: undefined, changedFiles: 1 } }, filesOf(['a'])), reason: /head comes from is gone/u },
    { name: 'more files than the host lists', host: () => new FakeIssueHost().holdsPull(PULL, { kind: 'read', pull: { open: true, head: HEAD, headRepo: FORK, changedFiles: 3001 } }, filesOf(['a'])), reason: /changes 3001 files, more than the 3000/u },
    { name: 'a file whose name is no plain path', host: () => hostWith(['src/a.ts'], [run(1)], filesOf(['src/a.ts'], { leftOut: 1, listed: 1 })), reason: /changes a file whose name is no plain path/u },
    { name: 'a change to the host\'s CI files', host: () => hostWith(['.github/workflows/ci.yml'], [run(1)]), reason: /changes a file its CI would run as the pull request wrote it \(\.github\/workflows\/ci\.yml\)/u },
    { name: 'a lockfile at any depth, case ignored', host: () => hostWith(['pkg/Package-Lock.json', 'src/a.ts', 'yarn.lock'], [run(1)]), reason: /changes 2 files .*\(pkg\/Package-Lock\.json, yarn\.lock\)/u },
    { name: 'a renamed file by its earlier path', host: () => hostWith(['.npmrc.bak', '.npmrc'], [run(1)]), reason: /\(\.npmrc\)/u },
    { name: 'a path the team adds', host: () => hostWith(['scripts/build.mjs'], [run(1)]), extra: ['scripts/**'], reason: /\(scripts\/build\.mjs\)/u },
    { name: 'a commit with no held run', host: () => hostWith(['src/a.ts'], []), reason: /^no run of acme\/app#7 at head cccccccccccc waits for approval$/u },
    { name: 'a commit whose only held run is privileged', host: () => hostWith(['src/a.ts'], [run(9, { privileged: true })]), reason: /\(a held run of that commit is left: privileged, or not the pull request's own\)/u },
  ];

  for (const refusal of refusals) {
    it(`refuses ${refusal.name}, approving nothing`, async () => {
      const host = refusal.host();
      const end = await approveHeldRuns(approvalOf(host), TARGET, refusal.head ?? HEAD, refusal.extra ?? []);
      assert.equal(end.kind, 'refused', JSON.stringify(end));
      assert.match(end.kind === 'refused' ? end.reason : '', refusal.reason);
      assert.deepEqual(approvedIds(host), []);
    });
  }

  it('fails, approving nothing, when the host lists fewer files than the pull request changes', async () => {
    const host = new FakeIssueHost().holdsPull(PULL, { kind: 'read', pull: { open: true, head: HEAD, headRepo: FORK, changedFiles: 3 } }, filesOf(['src/a.ts'])).holdsRuns(REPO, HEAD, { kind: 'read', runs: [run(1)] });
    assert.deepEqual(await approveHeldRuns(approvalOf(host), TARGET, HEAD, []), { kind: 'failed', reason: 'the code host listed 1 of the 3 files acme/app#7 changes, so they cannot all be checked', approved: [] });
    assert.deepEqual(approvedIds(host), []);
  });

  it('fails, approving nothing, when a read fails', async () => {
    const pullFails = new FakeIssueHost().holdsPull(PULL, { kind: 'failed', reason: 'gh exited 1' }, filesOf([]));
    assert.deepEqual(await approveHeldRuns(approvalOf(pullFails), TARGET, HEAD, []), { kind: 'failed', reason: 'gh exited 1', approved: [] });
    const filesFail = hostWith(['src/a.ts'], [run(1)], { kind: 'failed', reason: 'files read refused' });
    assert.deepEqual(await approveHeldRuns(approvalOf(filesFail), TARGET, HEAD, []), { kind: 'failed', reason: 'files read refused', approved: [] });
    const runsFail = hostWith(['src/a.ts'], []).holdsRuns(REPO, HEAD, { kind: 'failed', reason: 'runs read refused' });
    assert.deepEqual(await approveHeldRuns(approvalOf(runsFail), TARGET, HEAD, []), { kind: 'failed', reason: 'runs read refused', approved: [] });
    assert.deepEqual([...approvedIds(pullFails), ...approvedIds(filesFail), ...approvedIds(runsFail)], []);
  });

  it('stops at the first approval that fails, naming those approved before it', async () => {
    const host = hostWith(['src/a.ts'], [run(1), run(2), run(3)]).failsRunApprove(2, 'set Actions to Read and write');
    assert.deepEqual(await approveHeldRuns(approvalOf(host), TARGET, HEAD, []), { kind: 'failed', reason: 'set Actions to Read and write', approved: [run(1)] });
    assert.deepEqual(approvedIds(host), [1, 2]);
  });
});

describe('refusedFiles (T3200)', () => {
  it('lists each covered path once, in the order of the paths', () => {
    assert.deepEqual(refusedFiles(['b/yarn.lock', 'src/a.ts', '.github/x.yml', 'b/yarn.lock'], ['.github/**', 'yarn.lock']), ['b/yarn.lock', '.github/x.yml']);
  });
});
