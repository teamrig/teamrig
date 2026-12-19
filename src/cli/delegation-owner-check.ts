import type { Grant } from '../delegations/log.ts';
import { grantAct } from '../delegations/owner-act.ts';
import type { GrantCheck } from '../delegations/store.ts';
import type { OwnerApprovalPorts } from '../merge/owner-approval.ts';
import { instantOf } from '../owner-proof/challenge-shape.ts';
import { recordSignature } from '../owner-proof/record-bytes.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { ISSUED_AT_SKEW_MS, MAX_LIFETIME_MS, verifyRecordedProof } from '../owner-proof/verify.ts';
import { proveRefusalText } from './owner-proof-act.ts';

/** What the check of a grant's owner proof reads: the team the proof names, its proof state, the host and the nonce ledger. */
export interface DelegationOwnerCheck {
  /** The team folder a grant's proof was signed for (grantAct's team). */
  readonly team: string;
  /** Read at most once a read, and only when an active grant is there to check, so a log with none reads no adapter. */
  readonly state: () => Promise<ProofState>;
  readonly reads: OwnerApprovalPorts;
}

/**
 * Whether the challenge was issued when the grant says it was written: the command dates the grant, then asks the key
 * at once, so a proof issued well before or after `at` was made for some other moment than the one the line shows.
 */
function issuedWithGrant(grant: Grant, issuedAt: string): boolean {
  const at = Date.parse(grant.at);
  const issued = instantOf(issuedAt);
  return issued !== undefined && issued >= at - ISSUED_AT_SKEW_MS && issued <= at + MAX_LIFETIME_MS;
}

/**
 * The read-time check of a grant's owner proof (T7417): while the team's owner proof is not off, a grant stands only
 * with the proof the owner's key made for it, checked again on every read (verifyRecordedProof) against grantAct
 * rebuilt from the line and this host, never from the proof, since any process of the owner's user can append a line.
 * A grant written before a key was enrolled carries none, so it reads invalid until the owner grants it again. While
 * the proof is off, every grant is left to the log's own checks.
 */
export function grantOwnerCheck(check: DelegationOwnerCheck): GrantCheck {
  let state: Promise<ProofState> | undefined;
  return async (grant) => {
    state ??= check.state();
    const current = await state;
    if (current.kind === 'off') return undefined;
    if (current.kind === 'turned-down') return `its owner proof cannot be checked: ${proveRefusalText({ kind: 'turned-down', why: current.why })}`;
    const { ownerProof } = grant;
    if (ownerProof === undefined) return 'it carries no owner proof: the owner grants it again';
    const { challenge } = ownerProof;
    const verdict = verifyRecordedProof({
      challenge,
      signature: recordSignature(ownerProof),
      pins: current.pins,
      expected: { ...grantAct(check.team, grant), hostId: await check.reads.hostId() },
      nonce: await check.reads.nonceOf(challenge.nonce),
      actId: ownerProof.actId,
    });
    if (!verdict.ok) return `its owner proof does not hold (${verdict.reason})`;
    return issuedWithGrant(grant, challenge.issuedAt) ? undefined : `its owner proof was issued at ${challenge.issuedAt}, not when the grant was written`;
  };
}
