import type { OwnerApprovalPorts } from '../merge/owner-approval.ts';
import type { OwnerActLine } from '../owner-acts/log.ts';
import type { PinnedKey } from '../owner-proof/pin.ts';
import { recordSignature } from '../owner-proof/record-bytes.ts';
import { issuedNear, verifyRecordedProof } from '../owner-proof/verify.ts';

/** What a line of the owner-act log is checked against. */
export interface OwnerActCheck {
  /** The team folder each act was signed for. */
  readonly team: string;
  /** The team's pinned owner keys: checking a signature needs only these, never the adapter that signs. */
  readonly pins: readonly PinnedKey[];
  readonly reads: OwnerApprovalPorts;
}

/**
 * Why a line of the owner-act log counts for nothing, or undefined when its proof holds for the words and time on it.
 * Every reader of the log asks this on each read: any process of the owner's user can append a line or edit one.
 */
export async function ownerActRefusal(check: OwnerActCheck, line: OwnerActLine): Promise<string | undefined> {
  const { ownerProof } = line;
  const { challenge } = ownerProof;
  const verdict = verifyRecordedProof({
    challenge,
    signature: recordSignature(ownerProof),
    pins: check.pins,
    expected: { team: check.team, hostId: await check.reads.hostId(), act: line.act, commit: null, cardDigest: null },
    nonce: await check.reads.nonceOf(challenge.nonce),
    actId: ownerProof.actId,
  });
  if (!verdict.ok) return verdict.reason;
  return issuedNear(line.at, challenge.issuedAt) ? undefined : `issued at ${challenge.issuedAt}, not when the line was written`;
}
