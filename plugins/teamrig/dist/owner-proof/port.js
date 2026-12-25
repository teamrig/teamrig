/**
 * The owner's proof adapters, one per operating system's gesture-held key (T4758 plan): Windows Hello, a Secure
 * Enclave key behind Touch ID, a root-owned key behind polkit, a FIDO2 key through OpenSSH, and none.
 */
export const OWNER_PROOF_ADAPTERS = ['windows-hello', 'touch-id', 'polkit', 'security-key', 'none'];
/** What each adapter asks of the owner, in the words they know it by. */
export const OWNER_PROOF_GESTURES = {
    'windows-hello': 'Windows Hello prompt',
    'touch-id': 'Touch ID',
    polkit: 'system password prompt',
    'security-key': 'security key touch',
};
/** The system's own owner proof adapter: each makes the owner's key with that system's gesture. */
export function ownerProofAdapterOf(platform) {
    switch (platform) {
        case 'win32':
            return 'windows-hello';
        case 'darwin':
            return 'touch-id';
        case 'linux':
            return 'polkit';
        default:
            return undefined;
    }
}
export function isOwnerProofAdapterId(value) {
    return OWNER_PROOF_ADAPTERS.some((id) => id === value);
}
/** The adapter for `none`: no key, so no owner-only act is ever proved and each one stays in the decision queue. */
export const NO_OWNER_PROOF = {
    id: 'none',
    readiness: () => Promise.resolve({ kind: 'unavailable', why: 'the owner proof adapter is none' }),
    enrol: () => Promise.resolve({ kind: 'unavailable', why: 'the owner proof adapter is none' }),
    sign: () => Promise.resolve({ kind: 'unavailable', why: 'the owner proof adapter is none' }),
};
/**
 * An adapter not yet proved on its system: it answers not ready, so a proof enrolled for it is turned down and each
 * owner-only act stays in the decision queue, never run unguarded.
 */
export function unprovedOwnerProof(id) {
    if (id === 'none')
        return NO_OWNER_PROOF;
    const why = `the ${id} owner proof adapter is not proved on this system yet`;
    return {
        id,
        readiness: () => Promise.resolve({ kind: 'unavailable', why }),
        enrol: () => Promise.resolve({ kind: 'unavailable', why }),
        sign: () => Promise.resolve({ kind: 'unavailable', why }),
    };
}
