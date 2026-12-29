import { textHash } from '../core/text-hash.ts';
import { cutHunkHeaders } from '../merge/work-commits.ts';
import { openOutsideText, type OutsideText } from './outside-text.ts';
import { openPostText, type PostText } from './post-text.ts';

/**
 * The text's hash, by which a later read tells an edit apart. It stands beside the gateway and not in it because it
 * needs Node, and the parts that read a team's state load the gateway where Node may be missing.
 */
export function hashOf(text: OutsideText): string {
  return textHash(openOutsideText(text));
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

/** U+FFFD, the character a decoder puts where a byte is not valid in the text's encoding. */
const REPLACEMENT = String.fromCharCode(0xfffd);

/**
 * Whether a patch's lines hold U+FFFD, so {@link hunksHash} cannot tell which byte stood there. A hunk heading does not
 * count: the hash drops it, and git may cut one in the middle of a character.
 */
export function hunksLoseBytes(patch: OutsideText): boolean {
  return cutHunkHeaders(openOutsideText(patch)).includes(REPLACEMENT);
}
