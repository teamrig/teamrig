import { textHash } from "../core/text-hash.js";
import { cutHunkHeaders } from "../merge/work-commits.js";
import { openOutsideText } from "./outside-text.js";
/**
 * The text's hash, by which a later read tells an edit apart. It stands beside the gateway and not in it because it
 * needs Node, and the parts that read a team's state load the gateway where Node may be missing.
 */
export function hashOf(text) {
    return textHash(openOutsideText(text));
}
/**
 * The hash of a patch with each hunk header cut to `@@` (merge/work-commits.ts `cutHunkHeaders`), so a rebase over
 * other lines keeps it and any change to its own lines moves it.
 */
export function hunksHash(patch) {
    return textHash(cutHunkHeaders(openOutsideText(patch)));
}
