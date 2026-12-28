import { grantAct } from "../delegations/owner-act.js";
import { recordSignature } from "../owner-proof/record-bytes.js";
import { issuedNear, verifyRecordedProof } from "../owner-proof/verify.js";
import { proveRefusalText } from "./owner-proof-act.js";
/**
 * The read-time check of a grant's owner proof (T7417): while the team's owner proof is not off, a grant stands only
 * with the proof the owner's key made for it, checked again on every read (verifyRecordedProof) against grantAct
 * rebuilt from the line and this host, never from the proof, since any process of the owner's user can append a line.
 * A grant written before a key was enrolled carries none, so it reads invalid until the owner grants it again. While
 * the proof is off, every grant is left to the log's own checks.
 */
export function grantOwnerCheck(check) {
    let state;
    return async (grant) => {
        state ??= check.state();
        const current = await state;
        if (current.kind === 'off')
            return undefined;
        if (current.kind === 'turned-down')
            return `its owner proof cannot be checked: ${proveRefusalText({ kind: 'turned-down', why: current.why })}`;
        const { ownerProof } = grant;
        if (ownerProof === undefined)
            return 'it carries no owner proof: the owner grants it again';
        const { challenge } = ownerProof;
        const verdict = verifyRecordedProof({
            challenge,
            signature: recordSignature(ownerProof),
            pins: current.pins,
            expected: { ...grantAct(check.team, grant), hostId: await check.reads.hostId() },
            nonce: await check.reads.nonceOf(challenge.nonce),
            actId: ownerProof.actId,
        });
        if (!verdict.ok)
            return `its owner proof does not hold (${verdict.reason})`;
        return issuedNear(grant.at, challenge.issuedAt) ? undefined : `its owner proof was issued at ${challenge.issuedAt}, not when the grant was written`;
    };
}
