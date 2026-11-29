import { generateKeyPairSync, sign } from 'node:crypto';
import { challengeDigest } from '../owner-proof/challenge.ts';
import { PROOF_DOMAIN, type OwnerProofChallenge } from '../owner-proof/challenge-shape.ts';
import type { PinnedKey } from '../owner-proof/pin.ts';
import { ownerProofRecord } from '../owner-proof/record-bytes.ts';
import { actDigest, type NonceState } from '../owner-proof/verify.ts';
import type { ApprovalDecision } from '../register/fold.ts';

const ACT_ID = '00000000-0000-4000-8000-000000000007';

/** What one owner approval signed with a real ed25519 key holds: the pin that verifies it, the Decided it wrote, the nonce it spent. */
export interface SignedApproval {
  readonly pin: PinnedKey;
  readonly decided: ApprovalDecision;
  readonly nonce: NonceState;
}

/** The owner's `owner decide <team>/<task> --approve` of `commit`, signed on `hostId` by a fresh key pinned as `keyId`. */
export function signedApproval(at: { readonly team: string; readonly task: string; readonly commit: string; readonly hostId: string; readonly keyId: string }): SignedApproval {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const challenge: OwnerProofChallenge = {
    domain: PROOF_DOMAIN,
    keyId: at.keyId,
    hostId: at.hostId,
    team: at.team,
    act: ['owner', 'decide', `${at.team}/${at.task}`, '--approve'],
    commit: at.commit,
    cardDigest: 'c'.repeat(64),
    nonce: 'd'.repeat(64),
    issuedAt: '2030-01-08T09:00:00.000Z',
    expires: '2030-01-08T09:05:00.000Z',
  };
  const signature = sign(null, challengeDigest(challenge), privateKey);
  return {
    pin: { keyId: at.keyId, algorithm: 'ed25519', publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    decided: { by: 'owner', at: '2030-01-08T09:01:00.000Z', note: null, ownerProof: ownerProofRecord(ACT_ID, challenge, signature), answer: { kind: 'approve' }, cleared: ['owner'] },
    nonce: { kind: 'used', actDigest: actDigest(challenge), spentBy: ACT_ID },
  };
}
