import { textHash } from '../core/text-hash.ts';
import { cutHunkHeaders } from '../merge/work-commits.ts';
import type { Flag } from './flags.ts';
import type { OfferSites } from './offers.ts';
import { openOutsideText, type OutsideText } from './outside-text.ts';
import { openPostText, type PostText } from './post-text.ts';
import { heldKeys, isHeldKind } from './withheld-names.ts';

/**
 * The text's hash, by which a later read tells an edit apart. It stands beside the gateway and not in it because it
 * needs Node, and the parts that read a team's state load the gateway where Node may be missing.
 */
export function hashOf(text: OutsideText): string {
  return textHash(openOutsideText(text));
}

/**
 * The hash of texts held together, in their order, which the owner's key signs to clear them (issues/read.ts): each
 * is quoted, so no words moved from one text to the next keep the hash.
 */
export function heldTextHash(texts: readonly OutsideText[]): string {
  return textHash(JSON.stringify(texts.map(openOutsideText)));
}

/** The hash `hashOf` gives a host's text that says what `post` does, without the footer a connector adds as it sends it. */
export function postHash(post: PostText): string {
  return textHash(openPostText(post));
}

/**
 * The hash of a patch with each hunk header cut to `@@` (merge/work-commits.ts `cutHunkHeaders`), so a rebase over
 * other lines keeps it and any change to its own lines moves it.
 */
export function hunksHash(patch: OutsideText): string {
  return textHash(cutHunkHeaders(openOutsideText(patch)));
}

/** The keys (withheld-names.ts `heldKeys`) of every name the flags of a held text give, each once. */
export function heldKeysOf(flags: readonly Flag[], sites: OfferSites): readonly string[] {
  return [...new Set(flags.flatMap(({ kind, names }) => (isHeldKind(kind) ? heldKeys(kind, names.map(openOutsideText), sites) : [])))];
}
