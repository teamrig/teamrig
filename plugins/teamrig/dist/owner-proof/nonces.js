import { randomBytes } from 'node:crypto';
/** A fresh nonce: 32 random bytes as 64 lowercase hex digits. */
export function newNonce(random = randomBytes) {
    return random(32).toString('hex');
}
/** What the ledger knows of a nonce, for verifyProof and verifyRecordedProof. */
export function nonceState(entries, nonce) {
    const entry = entries.find((each) => each.nonce === nonce);
    if (entry === undefined)
        return { kind: 'unknown' };
    if (entry.spentBy === null)
        return { kind: 'issued', actDigest: entry.actDigest };
    return { kind: 'used', actDigest: entry.actDigest, spentBy: entry.spentBy };
}
/** The ledger with a nonce issued for an act; refused (thrown) for a nonce it already holds, which a fresh one never is. */
export function issueNonce(entries, issued) {
    if (entries.some((each) => each.nonce === issued.nonce))
        throw new Error('the nonce was issued before');
    return [...entries, { ...issued, spentBy: null }];
}
/**
 * The ledger with the nonce spent by the given act id, and whether this call spent it: false when it was
 * unknown or spent already. The caller writes the ledger back before the act runs, so a nonce is one use even when
 * the act then fails (T4758 security read, C3).
 */
export function useNonce(entries, nonce, spentBy) {
    if (spentBy.length === 0)
        throw new Error('a nonce is spent by an act id, never an empty one');
    const entry = entries.find((each) => each.nonce === nonce);
    if (entry === undefined || entry.spentBy !== null)
        return { entries, used: false };
    return { entries: entries.map((each) => (each === entry ? { ...each, spentBy } : each)), used: true };
}
/**
 * The ledger with the act a spent nonce signed kept beside it; refused (thrown) for a nonce it does not hold or that
 * no act spent, since only an act that ran is kept.
 */
export function keepAct(entries, nonce, kept) {
    const entry = entries.find((each) => each.nonce === nonce);
    if (entry === undefined || entry.spentBy === null)
        throw new Error('only an act that spent its nonce is kept');
    return entries.map((each) => (each === entry ? { ...each, kept } : each));
}
/**
 * The ledger without unused entries expired before `now` less the grace: an expired nonce verifies as expired by its
 * own challenge, and once gone it verifies as unknown, refused either way. A spent entry stays, since the act its
 * Decided event approved checks the recorded proof against it when it runs, which may be long after the expiry.
 */
export function pruneNonces(entries, now, graceMs = 0) {
    return entries.filter((each) => each.spentBy !== null || each.expires + graceMs > now);
}
