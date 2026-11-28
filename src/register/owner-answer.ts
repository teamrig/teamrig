/** The owner's answer to a card from the pane (T4078): one of its options by its number (from 1), or yes or no to an approval. */
export type OwnerAnswer = { readonly kind: 'option'; readonly option: number } | { readonly kind: 'approve' } | { readonly kind: 'decline' };
