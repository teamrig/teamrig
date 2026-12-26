import { isRecord } from '../core/guards.ts';

/** The owner's answer to a card from the pane (T4078): one of its options by its number (from 1), or yes or no to an approval. */
export type OwnerAnswer = { readonly kind: 'option'; readonly option: number } | { readonly kind: 'approve' } | { readonly kind: 'decline' };

/**
 * True for the digest of the card the owner read as a Decided keeps it (T8018): 64 lowercase hex characters, the one
 * form `owner decide` writes, so a later check compares it to cardDigest as it is.
 */
export function isCardRead(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/**
 * A stored answer read back (T5900): the Decided keeps it so an act the owner approved rebuilds what the proof signed
 * from the register, never from the note's words. A reason when it is out of form.
 */
export function parseOwnerAnswer(value: unknown): OwnerAnswer | string {
  if (!isRecord(value)) {
    return 'answer is not an object';
  }
  const { kind } = value;
  if (kind === 'approve' || kind === 'decline') {
    return { kind };
  }
  if (kind !== 'option') {
    return `unknown answer kind ${JSON.stringify(kind)}`;
  }
  const { option } = value;
  return typeof option === 'number' && Number.isInteger(option) && option >= 1 ? { kind, option } : `answer option ${JSON.stringify(option)} is not an option's number from 1`;
}
