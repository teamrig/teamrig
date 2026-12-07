import { posix, win32 } from 'node:path';
import type { HostMoveFolder, HostMoveKind } from '../ports/host/move-files.ts';
import { bundleHostFilePath, bundleHostFolder, BUNDLE_HOSTS } from './bundle-format.ts';
import type { ManifestHostFile } from './bundle-manifest.ts';
import { isCarried } from './export-plan.ts';
import { resolvedTextEntry, unmappedRefusal, type BundleEntry, type ImportPlan, type ImportRefusal } from './import-plan.ts';

/**
 * The plan of the AI CLIs' own files a team import places (T6608): each host file the manifest lists goes to the
 * folder the host's move files port names on this machine for the imported teams' scope, at its path below it. Pure,
 * and planned after the teams, since the scope's projects come from the imported configs: the caller asks each host's
 * port for its folders and writes nothing on a dry run.
 */

/** A host's folders on this machine for the imported teams' scope, or why it keeps none the move can write. */
export type HostPlaces =
  | { readonly kind: 'folders'; readonly folders: readonly HostMoveFolder[] }
  | { readonly kind: 'none'; readonly reason: string };

export interface HostImportInput {
  /** The teams' plan: its tokens resolve the host files' texts, and a token it refused already is not refused again. */
  readonly plan: Pick<ImportPlan, 'tokens' | 'refusals'>;
  readonly hostFiles: readonly ManifestHostFile[];
  readonly entries: readonly BundleEntry[];
  readonly platform: NodeJS.Platform;
  /** The imported teams' projects by name, to their folders on this machine: the scope `places` came from. */
  readonly projects: ReadonlyMap<string, string>;
  /** Each host the bundle carries files of, by id; a host missing here is one this teamrig does not ship. */
  readonly places: ReadonlyMap<string, HostPlaces>;
}

/** A host file the import writes: its new text at its target below the folder the host's port names here. */
export interface PlannedHostImport {
  readonly host: string;
  readonly kind: HostMoveKind;
  readonly project: string | undefined;
  /** The project's folder on this machine, which the undo gives the port again to find `folder`. */
  readonly projectFolder: string | undefined;
  readonly folder: string;
  /** The file's path below `folder`, with forward slashes. */
  readonly path: string;
  readonly target: string;
  readonly text: string;
  readonly size: number;
  readonly sha256: string;
}

export interface HostImportPlan {
  readonly files: readonly PlannedHostImport[];
  readonly refusals: readonly ImportRefusal[];
}

/** What the place's folder is for, as a refusal names it. */
function forWhom(project: string | undefined): string {
  return project === undefined ? 'the person' : `project ${project}`;
}

/** The key two targets share when one file system reads them as one file: same path but for case or Unicode form. */
function targetKey(target: string): string {
  return target.normalize('NFC').toLowerCase();
}

/** Each host file's target here, with its text resolved; refusals for every host file that cannot go in as planned. */
export function planHostImport(input: HostImportInput): HostImportPlan {
  const rules = input.platform === 'win32' ? win32 : posix;
  const refusals: ImportRefusal[] = [];
  const refuse = (subject: string, reason: string): void => {
    refusals.push({ subject, reason });
  };
  const entries = new Map(input.entries.filter((entry) => entry.kind === 'file').map((entry) => [entry.path, entry]));
  const paths = new Map(input.plan.tokens.map((token) => [token.name, token.path]));
  const refusedHosts = new Set<string>();
  const targets = new Map<string, string>();
  const unmapped = new Map<string, string>();
  const files: PlannedHostImport[] = [];
  for (const file of input.hostFiles) {
    const at = bundleHostFilePath(file.host, file.kind, file.project, file.path);
    const places = input.places.get(file.host) ?? { kind: 'none', reason: 'is not a host this teamrig ships' };
    if (places.kind === 'none') {
      if (!refusedHosts.has(file.host)) {
        refusedHosts.add(file.host);
        refuse(`${BUNDLE_HOSTS}/${file.host}`, `${places.reason}; its files cannot go in on this machine`);
      }
      continue;
    }
    const place = places.folders.find((folder) => folder.kind === file.kind && folder.project === file.project);
    if (place === undefined) {
      refuse(bundleHostFolder(file.host, file.kind, file.project), `${file.host} keeps no ${file.kind} folder for ${forWhom(file.project)} on this machine`);
      continue;
    }
    const target = rules.join(place.folder, ...file.path.split('/'));
    if (!isCarried(place.folder, target, place.namePrefixes, rules)) {
      refuse(at, `is no file of the imported teams' own ${file.kind} names (${(place.namePrefixes ?? []).join(', ') || 'none'})`);
      continue;
    }
    const held = targets.get(targetKey(target));
    if (held !== undefined) {
      refuse(at, `lands on ${target}, where ${held} lands too`);
      continue;
    }
    targets.set(targetKey(target), at);
    const resolved = resolvedTextEntry(entries, at, file, paths, input.platform);
    if ('problem' in resolved) {
      refuse(at, resolved.problem);
      continue;
    }
    for (const name of resolved.unmapped.filter((name) => !unmapped.has(name))) {
      unmapped.set(name, at);
    }
    const projectFolder = file.project === undefined ? undefined : input.projects.get(file.project);
    const { host, kind, project, path } = file;
    files.push({ host, kind, project, projectFolder, folder: place.folder, path, target, text: resolved.text, size: resolved.size, sha256: resolved.sha256 });
  }
  const refusedAlready = new Set(input.plan.refusals.map((refusal) => refusal.subject));
  for (const [name, first] of unmapped) {
    const refusal = unmappedRefusal(name, first);
    if (!refusedAlready.has(refusal.subject)) {
      refusals.push(refusal);
    }
  }
  return { files, refusals };
}
