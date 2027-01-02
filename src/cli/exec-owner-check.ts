import type { OwnerProofRecord } from '../owner-proof/record.ts';
import { recordSignature } from '../owner-proof/record-bytes.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { verifyRecordedProof } from '../owner-proof/verify.ts';
import type { OwnerApprovalPorts } from '../merge/owner-approval.ts';
import type { ExecOwnerAct } from '../exec/owner-act.ts';
import { proveRefusalText } from './owner-proof-act.ts';

/** What the check of an owner's exec approval reads: who the owner is, the team's proof state, the host and the nonce ledger. */
export interface ExecOwnerCheck {
  /** The register's owner marker (register.ownerSource): the reviewer an owner's approval names. */
  readonly owner: string;
  /** Read only for an approval the owner gave, so no other review reads or records the team's proof state. */
  readonly state: () => Promise<ProofState>;
  readonly reads: OwnerApprovalPorts;
}

/** A settled approval as the check weighs it. */
export interface OwnerReviewed {
  readonly reviewer: string;
  readonly ownerProof?: OwnerProofRecord | undefined;
}

/**
 * Why the owner's approval of request or runtime pin `id` may start nothing (T7388); undefined when it may. Any session
 * can name the owner as its reviewer, so while the team's owner proof is not off, an approval in the owner's name holds
 * only with the proof the owner's key made for it: checked again here (verifyRecordedProof) against `act`, rebuilt from
 * the log and this host, never from the review. Approvals by anyone else, and every approval while the proof is off,
 * are left to the log's own checks.
 */
export async function ownerApprovalProblem(check: ExecOwnerCheck, id: string, act: ExecOwnerAct, review: OwnerReviewed): Promise<string | undefined> {
  if (review.reviewer !== check.owner) return undefined;
  const state = await check.state();
  if (state.kind === 'off') return undefined;
  const label = `${id}'s approval by the owner`;
  if (state.kind === 'turned-down') return `${label} cannot be checked: ${proveRefusalText({ kind: 'turned-down', why: state.why })}`;
  const { ownerProof } = review;
  if (ownerProof === undefined) return `${label} carries no owner proof; the owner approves it again`;
  const { challenge } = ownerProof;
  const verdict = verifyRecordedProof({
    challenge,
    signature: recordSignature(ownerProof),
    pins: state.pins,
    expected: { ...act, hostId: await check.reads.hostId() },
    nonce: await check.reads.nonceOf(challenge.nonce),
    actId: ownerProof.actId,
  });
  return verdict.ok ? undefined : `${label} carries an owner proof that does not hold (${verdict.reason})`;
}
