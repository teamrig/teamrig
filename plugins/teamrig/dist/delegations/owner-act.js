import { createHash } from 'node:crypto';
import { jcs } from "../owner-proof/jcs.js";
/** The SHA-256 hex of a grant's canonical JSON (RFC 8785), every field but the proof that signs it. */
export function grantSha256(grant) {
    const { kind, class: cls, gate, to, conditions, sha256, until, evidence, trialUses, vetoHours, by, at } = grant;
    const fields = { kind, class: cls, gate, to, conditions, sha256, until, evidence: [...evidence], trialUses, vetoHours, by, at };
    return createHash('sha256').update(jcs(fields)).digest('hex');
}
/**
 * What the owner's key signs to grant `grant` in `team` (T7417): the class, its delegate and last day for the owner to
 * read at the prompt, and the SHA-256 of the whole grant, so a proof made for one grant holds for no other: not another
 * class, delegate, gate, doc, day, trial or time. The grant and every read of the log build it from the line, never
 * from the proof.
 */
export function grantAct(team, grant) {
    return { team, act: ['delegation', 'grant', grant.class, '--to', grant.to, '--until', grant.until, '--sha256', grantSha256(grant)], commit: null, cardDigest: null };
}
