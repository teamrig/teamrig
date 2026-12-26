import type { JsonRecord } from '../core/guards.ts';
import { parseObject, recordVersion, VERSION_FIELD } from '../core/jsonl.ts';
import { KIT_VERSION } from '../core/version.ts';

/** The manifest's name at the top of an export bundle (T5476 design, section 1). */
export const BUNDLE_MANIFEST = 'bundle.json';

/**
 * The bundle format this teamrig writes and the newest it reads (T5476 design, early step 5). It starts at 1 so a
 * manifest without the field is never taken for a bundle; raise it with any change an older importer would misread.
 * Format 2 carries a binary file byte for byte (T6642): a format-1 importer would read it as text and refuse it as
 * changed after export, so it refuses the whole bundle up front and names the teamrig to install. Format 3 (T6608)
 * adds an AI CLI's own files beside the teams' (`hostFiles`, under `hosts/`), which a format-2 importer would refuse
 * as files the manifest does not name, not as a bundle to update teamrig for; a format-2 bundle has no `hostFiles`
 * and still imports. Format 4 (T6897) adds an AI CLI's folder-name path form (`{{tr:userHome|folder:<host>}}`),
 * which a format-3 importer would leave in the files as written without a word; a format-3 bundle holds none and still imports.
 * Format 5 (T5979) adds the rules and week keys of the teams above that stay behind (`above`, under `above/`), which
 * a format-4 importer would refuse as files the manifest does not name; a format-4 bundle has none and still imports.
 */
export const BUNDLE_FORMAT = 5;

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
export function bundleFilePath(team: string, path: string): string {
  return `${BUNDLE_TEAMS}/${team}/${path}`;
}

/**
 * The folder of a bundle that holds what a moved team followed from the teams above it that stay behind (T5979), one
 * folder per such team. An import reads it to detach the moved team and never writes it to the new home.
 */
export const BUNDLE_ABOVE = 'above';

/** The file of a team above holding its rules, bundled only when the team has one; `--skip` leaves out either file. */
export const ABOVE_RULES = 'rules.md';

/** The file of a team above holding its kept rules and the account week keys as it reads them. */
export const ABOVE_CONTEXT = 'context.json';

/** Where a team above stands in a bundle; the export also names a refused file of it by this place. */
export function bundleAboveFolder(team: string): string {
  return `${BUNDLE_ABOVE}/${team}`;
}

/** Where a file of a team above sits in a bundle. */
export function bundleAbovePath(team: string, path: string): string {
  return `${bundleAboveFolder(team)}/${path}`;
}

/** The folder of a bundle that holds an AI CLI's own files a team's move carries (T6608), beside `teams/`. */
export const BUNDLE_HOSTS = 'hosts';

/** The folder name standing for no project: a host folder of the person's own, such as the team's skills. */
export const NO_PROJECT = '-';

/**
 * A project's name as it goes in a bundle path: one plain folder name, never `-` (which stands for no project), a
 * dot name or one with a separator, so a config's repo name, or a damaged manifest's, can never reach out of its host
 * folder's place.
 */
const PROJECT_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** Whether a project name may stand as one segment of a bundle path (see PROJECT_SEGMENT). */
export function isProjectSegment(project: string): boolean {
  return project !== NO_PROJECT && PROJECT_SEGMENT.test(project);
}

/**
 * Where one of a host's folders sits in a bundle: `hosts/<host>/<kind>/<project>/`, the project `-` for a folder
 * of the person's own. The export also names a refused or loose host file by it, as it names a team's by the team.
 */
export function bundleHostFolder(host: string, kind: string, project: string | undefined): string {
  return `${BUNDLE_HOSTS}/${host}/${kind}/${project ?? NO_PROJECT}`;
}

/** Where a host's file sits in a bundle: under its folder's place, at its path below that folder (forward slashes). */
export function bundleHostFilePath(host: string, kind: string, project: string | undefined, path: string): string {
  return `${bundleHostFolder(host, kind, project)}/${path}`;
}

/** The fields every manifest starts with: the bundle format in the kit's version field, and the writing teamrig. */
export interface BundleStamp {
  readonly [VERSION_FIELD]: number;
  readonly [WRITER_FIELD]: string;
}

/** The stamp an export writes first into its manifest. */
export function bundleStamp(writer: string = KIT_VERSION): BundleStamp {
  return { [VERSION_FIELD]: BUNDLE_FORMAT, [WRITER_FIELD]: writer };
}

/** A manifest the importer may go on with, or why it refuses the bundle before reading anything else in it. */
export type ManifestRead =
  | { readonly kind: 'read'; readonly format: number; readonly manifest: JsonRecord }
  | { readonly kind: 'refused'; readonly reason: string };

/**
 * Reads a bundle's manifest text and checks its format first: a manifest that is no JSON object, has no format or
 * a damaged one, or is in a newer format than `known` is refused, so an older teamrig never imports what it would
 * misread.
 */
export function readManifest(text: string, known: number = BUNDLE_FORMAT): ManifestRead {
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
    return refused(
      `${BUNDLE_MANIFEST} is bundle format ${format}${by}; this teamrig reads up to format ${known}. ` +
        'Update teamrig on this machine, then import again.',
    );
  }
  return { kind: 'read', format, manifest };
}

function refused(reason: string): ManifestRead {
  return { kind: 'refused', reason };
}
