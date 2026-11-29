import { recordSignature } from '../owner-proof/record-bytes.ts';
import type { ProofState, TurnedDownWhy } from '../owner-proof/state.ts';
import { verifyRecordedProof, type NonceState } from '../owner-proof/verify.ts';
import type { ApprovalTrail } from '../register/fold.ts';
import { ownerDecideAct } from '../register/policy.ts';
import type { WaitReason } from '../register/waits.ts';
import { landedRun, workChanges, type WorkCommit } from './work-commits.ts';

/** A task as the owner-approval check weighs it: its waits now and the approvals it ever asked for. */
export interface ApprovedTask {
  readonly id: string;
  readonly waits: readonly WaitReason[];
  readonly approvals: ApprovalTrail;
}

export interface OwnerApprovalSetup {
  /** The team whose register the task is in: what the owner's `owner decide` signed. */
  readonly team: string;
  /** The register's owner marker (register.ownerSource): the `who` of an approval wait on the owner. */
  readonly owner: string;
  /** Whether the team's owner-only acts ask for a proof. */
  readonly state: ProofState;
}

export interface OwnerApprovalPorts {
  /** The work commits of `from..to` in the merging checkout; undefined when git could not tell. */
  workCommits(from: string, to: string): readonly WorkCommit[] | undefined;
  /** This machine's host id: the one a proof signed on it names. */
  hostId(): Promise<string>;
  /** The nonce ledger's state of a nonce, read without spending it. */
  nonceOf(nonce: string): Promise<NonceState>;
}

/**
 * The check's verdict: clear when it has nothing to weigh (the proof is off, or the task never asked the owner),
 * proved with the key that signed the owner's approval, else refused with why.
 */
export type OwnerApprovalVerdict =
  | { readonly kind: 'clear' }
  | { readonly kind: 'proved'; readonly keyId: string }
  | { readonly kind: 'refused'; readonly reason: string };

const TURNED_DOWN: Readonly<Record<TurnedDownWhy, string>> = {
  'no-pins': 'owner.proof.pins holds no key now',
  'adapter-none': 'owner.proof.adapter is none now',
  'adapter-unavailable': "owner.proof.adapter's key cannot sign on this system now",
};

const refused = (reason: string): OwnerApprovalVerdict => ({ kind: 'refused', reason });

/**
 * Why the approved commit's work does not carry to `head`, rebased onto `base`; undefined when it does (T5900): the
 * same work commits, patch for patch and in order (workChanges), after the leading run a parent branch that landed
 * first carries under main's shas (landedRun). An equal sha carries at once; a range git cannot read, or an approved
 * commit with no work of its own, never does.
 */
function carryRefusal(ports: OwnerApprovalPorts, approved: string, base: string, head: string): string | undefined {
  if (approved === head) return undefined;
  const approvedWork = ports.workCommits(base, approved);
  const mainWork = ports.workCommits(approved, base);
  const headWork = ports.workCommits(base, head);
  if (approvedWork === undefined || mainWork === undefined || headWork === undefined) {
    return `git could not read the work of the approved ${approved.slice(0, 9)} or of ${head.slice(0, 9)} over ${base.slice(0, 9)}`;
  }
  const own = approvedWork.slice(landedRun(approvedWork, mainWork).length);
  if (own.length === 0) return `the approved ${approved.slice(0, 9)} carries no work of its own over ${base.slice(0, 9)}`;
  const changes = workChanges(own, headWork);
  return changes.length === 0 ? undefined : `${head.slice(0, 9)} is not the approved ${approved.slice(0, 9)} rebased (${changes.join('; ')})`;
}

/**
 * Whether the owner's approval of a task holds for the merge about to land `base..head` (T5900, T4758 C1 a). Only
 * while the proof is not off, and only for a task that ever waited on the owner's approval: it is refused while it
 * still waits on it, while the proof is turned down, and unless the latest Decided that gave an approval cleared the
 * owner's, as the owner's own signed approve of a commit whose work `head` carries. Then the recorded proof is checked
 * again (verifyRecordedProof) against the act rebuilt from the register and this host, never from the event.
 */
export async function ownerApprovalVerdict(setup: OwnerApprovalSetup, ports: OwnerApprovalPorts, task: ApprovedTask, base: string, head: string): Promise<OwnerApprovalVerdict> {
  const { team, owner, state } = setup;
  if (state.kind === 'off') return { kind: 'clear' };
  const label = `${task.id} waited on approval:${owner}`;
  if (task.waits.some((reason) => reason.kind === 'approval' && reason.who === owner)) return refused(`${task.id} still waits on approval:${owner}`);
  if (!task.approvals.asked.includes(owner)) return { kind: 'clear' };
  if (state.kind === 'turned-down') return refused(`${label} and the owner proof is turned down: ${TURNED_DOWN[state.why]}`);
  const { decided } = task.approvals;
  if (decided === null || !decided.cleared.includes(owner)) return refused(`${label}, but no Decided cleared it`);
  const { ownerProof, answer } = decided;
  if (ownerProof === undefined) return refused(`${label}, but the Decided that cleared it holds no owner proof`);
  if (answer?.kind !== 'approve') return refused(`${label}, but the Decided that cleared it holds no owner approve`);
  const { challenge } = ownerProof;
  if (challenge.commit === null) return refused(`${label}, but the owner's proof names no commit`);
  const carry = carryRefusal(ports, challenge.commit, base, head);
  if (carry !== undefined) return refused(`${label}: ${carry}; the new work needs the owner's approval again`);
  const expected = { team, hostId: await ports.hostId(), act: ownerDecideAct(team, task.id, answer), commit: challenge.commit, cardDigest: challenge.cardDigest };
  const verdict = verifyRecordedProof({
    challenge,
    signature: recordSignature(ownerProof),
    pins: state.pins,
    expected,
    nonce: await ports.nonceOf(challenge.nonce),
    actId: ownerProof.actId,
  });
  return verdict.ok ? { kind: 'proved', keyId: verdict.keyId } : refused(`${label}, but the owner's proof does not hold (${verdict.reason})`);
}
