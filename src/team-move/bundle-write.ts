import type { JsonRecord } from '../core/guards.ts';
import { sha256Of } from '../setup/backup.ts';
import { BUNDLE_MANIFEST, bundleAbovePath, bundleFilePath, bundleHostFilePath } from './bundle-format.ts';
import type { ExportPlan } from './export-plan.ts';

/**
 * The files a team export writes (T5476 design, section 1; T5950 slice E3): each planned file at its bundle path, and
 * the manifest with the sha256 of its exact bytes, which the owner types back to `team import --yes --manifest-sha`.
 * Pure: the command writes them, the manifest last, so a folder a crash left without `bundle.json` is no bundle.
 */

/** A file to write, at its path in the bundle (forward slashes), with the exact bytes the manifest hashed. */
export interface BundleWrite {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface BundleWrites {
  readonly files: readonly BundleWrite[];
  readonly manifest: BundleWrite & { readonly sha256: string };
}

/** The manifest's text as the bundle holds it: two-space JSON and a closing newline. */
export function manifestText(manifest: JsonRecord): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** The writes of an export plan; the caller writes only a plan with no refusal (a path under no root goes in as written). */
export function bundleWrites(plan: ExportPlan): BundleWrites {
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
