import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ApprovedTask, OwnerApprovalSetup } from '../merge/owner-approval.ts';
import type { WorkCommit } from '../merge/work-commits.ts';
import type { NonceState } from '../owner-proof/verify.ts';
import { FakeMergeGit, MAIN_CHECKOUT } from '../testing/fake-merge-git.ts';
import { signedApproval } from '../testing/signed-approval.ts';
import { deployApprovalVerdict, type ApprovalRange, type DeployApprovalVerdict } from './owner-approval.ts';

const APPROVED = 'approved1';
const TARGET = 'target123';
const RANGE: ApprovalRange = { main: MAIN_CHECKOUT, head: 'base', target: TARGET };
const signed = signedApproval({ team: 'alpha', task: 'T9', commit: APPROVED, hostId: 'host-1', keyId: 'key-1' });
const setup: OwnerApprovalSetup = { team: 'alpha', owner: 'owner', state: { kind: 'on', adapter: 'windows-hello', pins: [signed.pin] } };
const approvedT9: ApprovedTask = { id: 'T9', waits: [], approvals: { asked: ['owner'], decided: signed.decided } };

function commit(sha: string, subject: string, patch = `patch-${sha}`, merge = false): WorkCommit {
  return { sha, subject, merge, patch };
}

class World {
  readonly git = new FakeMergeGit();
  readonly tasks = new Map<string, ApprovedTask>([['T9', approvedT9]]);
  nonce: NonceState = signed.nonce;

  /** The range the deploy would pull holds `commits`. */
  pulls(...commits: WorkCommit[]): this {
    this.git.work.set(`base..${TARGET}`, commits);
    return this;
  }

  verdict(given: OwnerApprovalSetup = setup): Promise<DeployApprovalVerdict> {
    return deployApprovalVerdict(given, {
      git: this.git,
      taskOf: (id) => Promise.resolve(this.tasks.get(id)),
      ownerProof: { hostId: () => Promise.resolve('host-1'), nonceOf: () => Promise.resolve(this.nonce) },
    }, RANGE);
  }
}

/** A world where the approved commit is on the target, as a merge that kept its shas left it, over `own`. */
function mergedAsIs(...own: string[]): World {
  const world = new World();
  world.git.ancestry.add(`${APPROVED}>${TARGET}`);
  for (const sha of own) world.git.ancestry.add(`${sha}>${APPROVED}`);
  return world;
}

/** A world where the approved commit landed under new shas: its own work over the merge base is `work`. */
function rebaseMerged(...work: WorkCommit[]): World {
  const world = new World();
  world.git.mergeBaseIs = 'mergebase';
  world.git.work.set(`mergebase..${APPROVED}`, work);
  return world;
}

describe('deployApprovalVerdict', () => {
  it('weighs nothing while the proof is off', async () => {
    const world = new World().pulls(commit('c1', 'feat(x): other work (T9)'));
    assert.deepEqual(await world.verdict({ ...setup, state: { kind: 'off' } }), { kind: 'off' });
  });

  it('refuses a range git cannot read', async () => {
    const world = new World();
    world.git.absent.add(TARGET);
    assert.deepEqual(await world.verdict(), { kind: 'refused', reason: 'git could not read the work of base..target123, so the owner approval of its tasks cannot be weighed' });
  });

  it('counts the commits naming no task the register has, weighing none of them', async () => {
    const world = new World().pulls(commit('r1', 'chore(main): release 1.2.0'), commit('c1', 'fix(x): gone task (T404)'));
    assert.deepEqual(await world.verdict(), { kind: 'clear', proved: [], unweighed: 2 });
  });

  it('clears a task that never asked for the owner approval, counting its commits weighed', async () => {
    const world = new World().pulls(commit('c1', 'fix(x): lead work (T7)'));
    world.tasks.set('T7', { id: 'T7', waits: [], approvals: { asked: ['lead'], decided: null } });
    assert.deepEqual(await world.verdict(), { kind: 'clear', proved: [], unweighed: 0 });
  });

  it('refuses a task that still waits on approval:owner, naming the range', async () => {
    const world = mergedAsIs('c1').pulls(commit('c1', 'feat(x): gated work (T9)'));
    world.tasks.set('T9', { ...approvedT9, waits: [{ kind: 'approval', who: 'owner' }] });
    assert.deepEqual(await world.verdict(), { kind: 'refused', reason: 'owner approval of T9 does not hold for base..target123: T9 still waits on approval:owner' });
  });

  it('refuses an approved task while emptied pins turn the proof down, never weighing it as off (T6042)', async () => {
    const world = mergedAsIs('c1', APPROVED).pulls(commit('c1', 'feat(x): first (T9)'), commit(APPROVED, 'feat(x): second (T9)'));
    assert.deepEqual(await world.verdict({ ...setup, state: { kind: 'turned-down', why: 'no-pins' } }), {
      kind: 'refused',
      reason: 'owner approval of T9 does not hold for base..target123: T9 waited on approval:owner and the owner proof is turned down: owner.proof.pins holds no key now',
    });
  });

  it("proves a task whose commits are the approved commit's own, merged as they were", async () => {
    const world = mergedAsIs('c1', APPROVED).pulls(commit('c1', 'feat(x): first (T9)'), commit(APPROVED, 'feat(x): second (T9)'), commit('r1', 'chore(main): release 1.2.0'));
    assert.deepEqual(await world.verdict(), { kind: 'clear', proved: [{ task: 'T9', keyId: 'key-1' }], unweighed: 1 });
  });

  it('refuses a later commit for the task that the approved commit does not hold', async () => {
    const world = mergedAsIs('c1').pulls(commit('c1', 'feat(x): approved (T9)'), commit('c2', 'feat(x): added after (T9)'));
    assert.deepEqual(await world.verdict(), {
      kind: 'refused',
      reason: `owner approval of T9 does not hold for base..target123: T9 waited on approval:owner: c2 "feat(x): added after (T9)" is not in the approved approved1; the new work needs the owner's approval again`,
    });
  });

  it('proves work a rebase merge landed under new shas, patch for patch', async () => {
    const world = rebaseMerged(commit('old1', 'feat(x): one (T9)', 'p1'), commit(APPROVED, 'feat(x): two (T9)', 'p2')).pulls(commit('new1', 'feat(x): one (T9)', 'p1'), commit('new2', 'feat(x): two (T9)', 'p2'));
    assert.deepEqual(await world.verdict(), { kind: 'clear', proved: [{ task: 'T9', keyId: 'key-1' }], unweighed: 0 });
  });

  it('refuses a rebase-merged commit whose patch the approved work lacks, and a merge commit', async () => {
    const world = rebaseMerged(commit(APPROVED, 'feat(x): one (T9)', 'p1')).pulls(commit('new1', 'feat(x): one (T9)', 'p1'), commit('new2', 'feat(x): changed (T9)', 'p9'), commit('m1', 'Merge T9 work', '', true));
    assert.deepEqual(await world.verdict(), {
      kind: 'refused',
      reason: `owner approval of T9 does not hold for base..target123: T9 waited on approval:owner: new2 "feat(x): changed (T9)", m1 "Merge T9 work" carry no patch of the approved approved1; the new work needs the owner's approval again`,
    });
  });

  it('refuses when git finds no merge base of the approved commit and the target', async () => {
    const world = rebaseMerged().pulls(commit('new1', 'feat(x): one (T9)'));
    world.git.mergeBaseIs = undefined;
    assert.deepEqual(await world.verdict(), {
      kind: 'refused',
      reason: "owner approval of T9 does not hold for base..target123: T9 waited on approval:owner: git could not read the work of the approved approved1 over target123; the new work needs the owner's approval again",
    });
  });

  it('weighs a commit naming two tasks under each of them', async () => {
    const world = mergedAsIs('c1').pulls(commit('c1', 'feat(x): shared (T7, T9)'));
    world.tasks.set('T7', { id: 'T7', waits: [{ kind: 'approval', who: 'owner' }], approvals: { asked: ['owner'], decided: null } });
    assert.deepEqual(await world.verdict(), { kind: 'refused', reason: 'owner approval of T7 does not hold for base..target123: T7 still waits on approval:owner' });
  });

  it("refuses a proof the nonce ledger never saw spent", async () => {
    const world = mergedAsIs('c1').pulls(commit('c1', 'feat(x): approved (T9)'));
    world.nonce = { kind: 'unknown' };
    assert.deepEqual(await world.verdict(), {
      kind: 'refused',
      reason: "owner approval of T9 does not hold for base..target123: T9 waited on approval:owner, but the owner's proof does not hold (nonce-unknown)",
    });
  });
});
