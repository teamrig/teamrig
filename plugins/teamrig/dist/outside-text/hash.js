import { textHash } from "../core/text-hash.js";
import { openOutsideText } from "./outside-text.js";
/**
 * The text's hash, by which a later read tells an edit apart. It stands beside the gateway and not in it because it
 * needs Node, and the parts that read a team's state load the gateway where Node may be missing.
 */
export function hashOf(text) {
    return textHash(openOutsideText(text));
}
