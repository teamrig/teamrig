import { textHash } from '../core/text-hash.ts';
import { openOutsideText, type OutsideText } from './outside-text.ts';

/**
 * The text's hash, by which a later read tells an edit apart. It stands beside the gateway and not in it because it
 * needs Node, and the parts that read a team's state load the gateway where Node may be missing.
 */
export function hashOf(text: OutsideText): string {
  return textHash(openOutsideText(text));
}
