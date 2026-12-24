import type { PinnedKey } from './pin.ts';

/**
 * The owner's proof adapters, one per operating system's gesture-held key (T4758 plan): Windows Hello, a Secure
 * Enclave key behind Touch ID, a root-owned key behind polkit, a FIDO2 key through OpenSSH, and none.
 */
export const OWNER_PROOF_ADAPTERS = ['windows-hello', 'touch-id', 'polkit', 'security-key', 'none'] as const;

export type OwnerProofAdapterId = (typeof OWNER_PROOF_ADAPTERS)[number];

/** An adapter that makes a key. */
export type KeyedAdapterId = Exclude<OwnerProofAdapterId, 'none'>;

/** What each adapter asks of the owner, in the words they know it by. */
export const OWNER_PROOF_GESTURES = {
  'windows-hello': 'Windows Hello prompt',
  'touch-id': 'Touch ID',
  polkit: 'system password prompt',
  'security-key': 'security key touch',
} as const satisfies Record<KeyedAdapterId, string>;

/** The system's own owner proof adapter: each makes the owner's key with that system's gesture. */
export function ownerProofAdapterOf(platform: NodeJS.Platform): KeyedAdapterId | undefined {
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

export function isOwnerProofAdapterId(value: unknown): value is OwnerProofAdapterId {
  return OWNER_PROOF_ADAPTERS.some((id) => id === value);
}

/** Why a key cannot be made here, and what the person can do about it where the adapter knows. */
export interface OwnerProofUnavailable {
  readonly kind: 'unavailable';
  readonly why: string;
  /** One act of the person's that mends it, as an instruction; absent where nothing they do would. */
  readonly fix?: string;
  /** The key store holds a key of the name asked for, so only another name can be made. */
  readonly keyTaken?: true;
}

/** Whether an adapter can make and use a key on this system now. */
export type OwnerProofReadiness = { readonly kind: 'ready' } | OwnerProofUnavailable;

export type EnrolOutcome =
  | { readonly kind: 'enrolled'; readonly key: PinnedKey }
  | { readonly kind: 'declined' }
  | OwnerProofUnavailable;

export type SignOutcome =
  | { readonly kind: 'signed'; readonly signature: Buffer }
  | { readonly kind: 'declined' }
  | { readonly kind: 'unavailable'; readonly why: string };

/**
 * A key that signs only after a gesture the operating system checked. `sign` takes the challenge digest only as 64
 * lowercase hex and answers `unavailable` for anything else before any prompt (T4758 security read, C5: checked on both sides).
 * An adapter not proved on its system answers `readiness()` unavailable, so that system keeps the owner's decision queue.
 */
export interface OwnerProofAdapter {
  readonly id: OwnerProofAdapterId;
  /** Asks the system, with no prompt. */
  readiness(): Promise<OwnerProofReadiness>;
  /** Makes the key named keyId after a gesture, and answers its public key as the pin keeps it. */
  enrol(keyId: string): Promise<EnrolOutcome>;
  /** Signs the 32 bytes digestHex spells, after a gesture, with the key named keyId. */
  sign(keyId: string, digestHex: string): Promise<SignOutcome>;
}

/** The adapter for `none`: no key, so no owner-only act is ever proved and each one stays in the decision queue. */
export const NO_OWNER_PROOF: OwnerProofAdapter = {
  id: 'none',
  readiness: () => Promise.resolve({ kind: 'unavailable', why: 'the owner proof adapter is none' }),
  enrol: () => Promise.resolve({ kind: 'unavailable', why: 'the owner proof adapter is none' }),
  sign: () => Promise.resolve({ kind: 'unavailable', why: 'the owner proof adapter is none' }),
};

/** The adapter teamrig runs for the id `owner.proof.adapter` names. */
export type OwnerProofAdapters = (id: OwnerProofAdapterId) => OwnerProofAdapter;

/**
 * An adapter not yet proved on its system: it answers not ready, so a proof enrolled for it is turned down and each
 * owner-only act stays in the decision queue, never run unguarded.
 */
export function unprovedOwnerProof(id: OwnerProofAdapterId): OwnerProofAdapter {
  if (id === 'none') return NO_OWNER_PROOF;
  const why = `the ${id} owner proof adapter is not proved on this system yet`;
  return {
    id,
    readiness: () => Promise.resolve({ kind: 'unavailable', why }),
    enrol: () => Promise.resolve({ kind: 'unavailable', why }),
    sign: () => Promise.resolve({ kind: 'unavailable', why }),
  };
}
