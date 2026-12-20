import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, it } from 'node:test';
import { challengeDigest } from '../owner-proof/challenge.ts';
import { PROOF_DOMAIN, type OwnerProofChallenge } from '../owner-proof/challenge-shape.ts';
import type { PinnedKey } from '../owner-proof/pin.ts';
import { ownerProofRecord } from '../owner-proof/record-bytes.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { actDigest, type NonceState } from '../owner-proof/verify.ts';
import type { ApprovalDecision } from '../register/fold.ts';
import { ownerApprovalVerdict, rebasedCarry, type ApprovedTask, type OwnerApprovalPorts, type OwnerApprovalSetup, type OwnerApprovalVerdict } from './owner-approval.ts';
import type { WorkCommit } from './work-commits.ts';

const APPROVED = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const HEAD = 'e'.repeat(40);
const ACT_ID = '00000000-0000-4000-8000-000000000007';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pin: PinnedKey = { keyId: 'key-1', algorithm: 'ed25519', publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
const on: ProofState = { kind: 'on', adapter: 'windows-hello', pins: [pin] };

function challengeOf(overrides: Partial<OwnerProofChallenge> = {}): OwnerProofChallenge {
  return {
    domain: PROOF_DOMAIN,
    keyId: 'key-1',
    hostId: 'host-1',
    team: 'alpha',
    act: ['owner', 'decide', 'alpha/T12', '--approve'],
    commit: APPROVED,
    cardDigest: 'c'.repeat(64),
    nonce: 'd'.repeat(64),
    issuedAt: '2030-01-08T11:00:00.000Z',
    expires: '2030-01-08T11:05:00.000Z',
    ...overrides,
  };
}

/** A Decided the owner's `owner decide --approve` wrote, its proof signed by the pinned key over `challenge`. */
function decidedOf(challenge: OwnerProofChallenge = challengeOf(), overrides: Partial<ApprovalDecision> = {}): ApprovalDecision {
  const signature = sign(null, challengeDigest(challenge), privateKey);
  return { by: 'owner', at: '2030-01-08T11:01:00.000Z', note: null, ownerProof: ownerProofRecord(ACT_ID, challenge, signature), answer: { kind: 'approve' }, cleared: ['owner'], ...overrides };
}

function taskOf(overrides: Partial<ApprovedTask> = {}): ApprovedTask {
  return { id: 'T12', waits: [], approvals: { asked: ['owner'], decided: decidedOf() }, ...overrides };
}

const setup: OwnerApprovalSetup = { team: 'alpha', owner: 'owner', state: on };

function commit(sha: string, patch: string): WorkCommit {
  return { sha, subject: `subject ${patch}`, merge: false, patch };
}

/** A spent nonce, as `owner decide` left it: spent for the challenge's act by the record's act id. */
function spent(challenge: OwnerProofChallenge = challengeOf()): NonceState {
  return { kind: 'used', actDigest: actDigest(challenge), spentBy: ACT_ID };
}

interface World {
  readonly work: Map<string, readonly WorkCommit[]>;
  nonce: NonceState;
  readonly asked: string[];
}

function portsOf(world: World): OwnerApprovalPorts {
  return {
    hostId: () => Promise.resolve('host-1'),
    nonceOf: (nonce) => {
      world.asked.push(nonce);
      return Promise.resolve(world.nonce);
    },
  };
}

/** The verdict under merge's carry rule over the world's work ranges, as merge asks for `base..head`. */
function verdictOf(given: OwnerApprovalSetup, world: World, task: ApprovedTask, base: string, head: string): Promise<OwnerApprovalVerdict> {
  return ownerApprovalVerdict(given, portsOf(world), task, rebasedCarry((from, to) => world.work.get(`${from}..${to}`), base, head));
}

function worldOf(nonce: NonceState = spent()): World {
  const work = new Map<string, readonly WorkCommit[]>([
    [`${BASE}..${APPROVED}`, [commit(APPROVED, 'p1')]],
    [`${APPROVED}..${BASE}`, [commit('9'.repeat(40), 'main-1')]],
    [`${BASE}..${HEAD}`, [commit(HEAD, 'p1')]],
  ]);
  return { work, nonce, asked: [] };
}

describe('ownerApprovalVerdict', () => {
  it('clears every task while the proof is off, without reading the ledger', async () => {
    const world = worldOf();
    const verdict = await verdictOf({ ...setup, state: { kind: 'off' } }, world, taskOf({ approvals: { asked: ['owner'], decided: null } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'clear' });
    assert.deepEqual(world.asked, []);
  });

  it('clears a task that never asked for the owner approval', async () => {
    const verdict = await verdictOf(setup, worldOf(), taskOf({ approvals: { asked: ['lead'], decided: null } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'clear' });
  });

  it('refuses a task that still waits on approval:owner', async () => {
    const verdict = await verdictOf(setup, worldOf(), taskOf({ waits: [{ kind: 'approval', who: 'owner' }] }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: 'T12 still waits on approval:owner' });
  });

  it('refuses while the proof is turned down, naming why', async () => {
    const verdict = await verdictOf({ ...setup, state: { kind: 'turned-down', why: 'adapter-none' } }, worldOf(), taskOf(), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: 'T12 waited on approval:owner and the owner proof is turned down: owner.proof.adapter is none now' });
  });

  it('refuses a task whose owner approval was cleared with no Decided (a set --waits none)', async () => {
    const verdict = await verdictOf(setup, worldOf(), taskOf({ approvals: { asked: ['owner'], decided: null } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: 'T12 waited on approval:owner, but no Decided cleared it' });
  });

  it("refuses when the latest approval's Decided cleared only another's approval", async () => {
    const task = taskOf({ approvals: { asked: ['owner', 'lead'], decided: decidedOf(challengeOf(), { cleared: ['lead'] }) } });
    const verdict = await verdictOf(setup, worldOf(), task, BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: 'T12 waited on approval:owner, but no Decided cleared it' });
  });

  it('refuses an unsigned Decided, such as a leader\'s update --decided', async () => {
    const { ownerProof: _dropped, ...unsigned } = decidedOf();
    const verdict = await verdictOf(setup, worldOf(), taskOf({ approvals: { asked: ['owner'], decided: unsigned } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: 'T12 waited on approval:owner, but the Decided that cleared it holds no owner proof' });
  });

  it('refuses a Decided whose answer is a decline or missing', async () => {
    const declined = decidedOf(challengeOf({ act: ['owner', 'decide', 'alpha/T12', '--decline'] }), { answer: { kind: 'decline' } });
    const { answer: _dropped, ...unanswered } = decidedOf();
    for (const decided of [declined, unanswered]) {
      const verdict = await verdictOf(setup, worldOf(), taskOf({ approvals: { asked: ['owner'], decided } }), BASE, HEAD);
      assert.deepEqual(verdict, { kind: 'refused', reason: 'T12 waited on approval:owner, but the Decided that cleared it holds no owner approve' });
    }
  });

  it('refuses a proof that names no commit', async () => {
    const challenge = challengeOf({ commit: null });
    const verdict = await verdictOf(setup, worldOf(spent(challenge)), taskOf({ approvals: { asked: ['owner'], decided: decidedOf(challenge) } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: "T12 waited on approval:owner, but the owner's proof names no commit" });
  });

  it('proves the approved commit itself, reading no work', async () => {
    const world = worldOf();
    world.work.clear();
    const verdict = await verdictOf(setup, world, taskOf(), BASE, APPROVED);
    assert.deepEqual(verdict, { kind: 'proved', keyId: 'key-1' });
    assert.deepEqual(world.asked, ['d'.repeat(64)]);
  });

  it('proves a head that carries the approved work patch for patch onto a newer base', async () => {
    const verdict = await verdictOf(setup, worldOf(), taskOf(), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'proved', keyId: 'key-1' });
  });

  it("proves a stacked branch's head once its landed parent's run is set aside", async () => {
    const world = worldOf();
    world.work.set(`${BASE}..${APPROVED}`, [commit('1'.repeat(40), 'parent'), commit(APPROVED, 'p1')]);
    world.work.set(`${APPROVED}..${BASE}`, [commit('2'.repeat(40), 'parent')]);
    const verdict = await verdictOf(setup, world, taskOf(), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'proved', keyId: 'key-1' });
  });

  it('refuses a head that changed the approved work, naming the change', async () => {
    const world = worldOf();
    world.work.set(`${BASE}..${HEAD}`, [commit(HEAD, 'p1'), commit('f'.repeat(40), 'p2')]);
    const verdict = await verdictOf(setup, world, taskOf(), BASE, HEAD);
    assert.deepEqual(verdict, {
      kind: 'refused',
      reason: `T12 waited on approval:owner: eeeeeeeee is not the approved aaaaaaaaa rebased (added fffffffff "subject p2"); the new work needs the owner's approval again`,
    });
  });

  it('asks the carry rule it is given about the approved commit, and refuses with its reason', async () => {
    const world = worldOf();
    const askedAbout: string[] = [];
    const carry = async (approved: string): Promise<string> => {
      askedAbout.push(approved);
      return 'the range names other work';
    };
    const verdict = await ownerApprovalVerdict(setup, portsOf(world), taskOf(), carry);
    assert.deepEqual(verdict, { kind: 'refused', reason: "T12 waited on approval:owner: the range names other work; the new work needs the owner's approval again" });
    assert.deepEqual(askedAbout, [APPROVED]);
    assert.deepEqual(world.asked, []);
  });

  it('refuses when git cannot read a range', async () => {
    const world = worldOf();
    world.work.delete(`${BASE}..${HEAD}`);
    const verdict = await verdictOf(setup, world, taskOf(), BASE, HEAD);
    assert.deepEqual(verdict, {
      kind: 'refused',
      reason: "T12 waited on approval:owner: git could not read the work of the approved aaaaaaaaa or of eeeeeeeee over bbbbbbbbb; the new work needs the owner's approval again",
    });
  });

  it('refuses an approved commit with no work of its own over the base', async () => {
    const world = worldOf();
    world.work.set(`${BASE}..${APPROVED}`, []);
    const verdict = await verdictOf(setup, world, taskOf(), BASE, HEAD);
    assert.deepEqual(verdict, {
      kind: 'refused',
      reason: "T12 waited on approval:owner: the approved aaaaaaaaa carries no work of its own over bbbbbbbbb; the new work needs the owner's approval again",
    });
  });

  it('refuses a proof signed for another task, rebuilt from the register', async () => {
    const challenge = challengeOf({ act: ['owner', 'decide', 'alpha/T99', '--approve'] });
    const verdict = await verdictOf(setup, worldOf(spent(challenge)), taskOf({ approvals: { asked: ['owner'], decided: decidedOf(challenge) } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: "T12 waited on approval:owner, but the owner's proof does not hold (other-act)" });
  });

  it('refuses a proof signed on another host', async () => {
    const challenge = challengeOf({ hostId: 'host-2' });
    const verdict = await verdictOf(setup, worldOf(spent(challenge)), taskOf({ approvals: { asked: ['owner'], decided: decidedOf(challenge) } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: "T12 waited on approval:owner, but the owner's proof does not hold (other-act)" });
  });

  it('refuses a proof whose nonce the ledger never saw spent by its record', async () => {
    const cases: readonly [NonceState, string][] = [
      [{ kind: 'unknown' }, 'nonce-unknown'],
      [{ kind: 'issued', actDigest: actDigest(challengeOf()) }, 'nonce-unspent'],
      [{ kind: 'used', actDigest: actDigest(challengeOf()), spentBy: '00000000-0000-4000-8000-000000000008' }, 'nonce-spent-by-other'],
    ];
    for (const [nonce, reason] of cases) {
      const verdict = await verdictOf(setup, worldOf(nonce), taskOf(), BASE, HEAD);
      assert.deepEqual(verdict, { kind: 'refused', reason: `T12 waited on approval:owner, but the owner's proof does not hold (${reason})` });
    }
  });

  it('refuses a proof signed by a key no longer pinned', async () => {
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const state: ProofState = { kind: 'on', adapter: 'windows-hello', pins: [{ keyId: 'key-2', algorithm: 'ed25519', publicKeyPem: other }] };
    const verdict = await verdictOf({ ...setup, state }, worldOf(), taskOf(), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: "T12 waited on approval:owner, but the owner's proof does not hold (unknown-key)" });
  });

  it('refuses a signature over other bytes', async () => {
    const forged = { ...decidedOf(), ownerProof: { actId: ACT_ID, challenge: challengeOf(), signature: Buffer.from('x'.repeat(64)).toString('base64') } };
    const verdict = await verdictOf(setup, worldOf(), taskOf({ approvals: { asked: ['owner'], decided: forged } }), BASE, HEAD);
    assert.deepEqual(verdict, { kind: 'refused', reason: "T12 waited on approval:owner, but the owner's proof does not hold (bad-signature)" });
  });
});
