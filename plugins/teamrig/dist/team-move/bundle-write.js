import { sha256Of } from "../setup/backup.js";
import { BUNDLE_MANIFEST, bundleAbovePath, bundleFilePath, bundleHostFilePath } from "./bundle-format.js";
/** The manifest's text as the bundle holds it: two-space JSON and a closing newline. */
export function manifestText(manifest) {
    return `${JSON.stringify(manifest, null, 2)}\n`;
}
/** The writes of an export plan; the caller writes only a plan with no refusal (a path under no root goes in as written). */
export function bundleWrites(plan) {
    const bytes = Uint8Array.from(Buffer.from(manifestText(plan.manifest), 'utf8'));
    return {
        files: [
            ...plan.files.map((file) => ({ path: bundleFilePath(file.team, file.path), bytes: file.bytes })),
            ...plan.hostFiles.map((file) => ({ path: bundleHostFilePath(file.host, file.kind, file.project, file.path), bytes: file.bytes })),
            ...plan.above.flatMap((team) => team.files.map((file) => ({ path: bundleAbovePath(team.name, file.path), bytes: file.bytes }))),
        ],
        manifest: { path: BUNDLE_MANIFEST, bytes, sha256: sha256Of(bytes) },
    };
}
