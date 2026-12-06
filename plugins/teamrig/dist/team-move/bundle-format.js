import { parseObject, recordVersion, VERSION_FIELD } from "../core/jsonl.js";
import { KIT_VERSION } from "../core/version.js";
/** The manifest's name at the top of an export bundle (T5476 design, section 1). */
export const BUNDLE_MANIFEST = 'bundle.json';
/**
 * The bundle format this teamrig writes and the newest it reads (T5476 design, early step 5). It starts at 1 so a
 * manifest without the field is never taken for a bundle; raise it with any change an older importer would misread.
 * Format 2 carries a binary file byte for byte (T6642): a format-1 importer would read it as text and refuse it as
 * changed after export, so it refuses the whole bundle up front and names the teamrig to install.
 */
export const BUNDLE_FORMAT = 2;
/**
 * The biggest file a bundle carries, read whole by the export and again by the import, so both refuse past one size
 * and an export never writes a file its import refuses. A real team holds logs and git bundles near 30 MiB, and its
 * acts log passed 8 MiB, which stopped the move (T6642); a file past this still needs `--skip`.
 */
export const BUNDLE_FILE_MAX_BYTES = 64 * 1024 * 1024;
/** The manifest field naming the teamrig version that wrote the bundle, so a refusal can say which one to install. */
export const WRITER_FIELD = 'teamrig';
/** The folder of a bundle that holds each team's files, one folder per team, beside the manifest. */
export const BUNDLE_TEAMS = 'teams';
/** Where a team's file sits in a bundle: under `teams/<team>/`, at its path under the team's folder (forward slashes). */
export function bundleFilePath(team, path) {
    return `${BUNDLE_TEAMS}/${team}/${path}`;
}
/** The stamp an export writes first into its manifest. */
export function bundleStamp(writer = KIT_VERSION) {
    return { [VERSION_FIELD]: BUNDLE_FORMAT, [WRITER_FIELD]: writer };
}
/**
 * Reads a bundle's manifest text and checks its format first: a manifest that is no JSON object, has no format or
 * a damaged one, or is in a newer format than `known` is refused, so an older teamrig never imports what it would
 * misread.
 */
export function readManifest(text, known = BUNDLE_FORMAT) {
    const manifest = parseObject(text.trim());
    if (manifest === undefined) {
        return refused(`${BUNDLE_MANIFEST} is no JSON object: this folder holds no teamrig bundle`);
    }
    const format = recordVersion(manifest);
    if (format === undefined || format < 1) {
        return refused(`${BUNDLE_MANIFEST} names no bundle format in "${VERSION_FIELD}": this folder holds no teamrig bundle`);
    }
    if (format > known) {
        const writer = manifest[WRITER_FIELD];
        const by = typeof writer === 'string' && writer !== '' ? `, written by teamrig ${writer}` : '';
        return refused(`${BUNDLE_MANIFEST} is bundle format ${format}${by}; this teamrig reads up to format ${known}. ` +
            'Update teamrig on this machine, then import again.');
    }
    return { kind: 'read', format, manifest };
}
function refused(reason) {
    return { kind: 'refused', reason };
}
