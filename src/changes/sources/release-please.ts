import { join } from 'node:path';
import { errorMessage, isRecord } from '../../core/guards.ts';
import type { ChangeSource } from '../source.ts';
import type { SourceRead, SourcedChange } from './entry.ts';
import { readMarkdownChangelog } from './markdown.ts';
import { readFailure } from './shared.ts';
import { WHOLE_FILE_CAPABILITIES, changeReadOf } from './to-entry.ts';

/**
 * release-please (T3426): `.release-please-manifest.json` maps each package's path to its released version, and each
 * path keeps its `CHANGELOG.md`. The manifest says which changelogs to read and names the package on each entry; the
 * root path `.` is a single-package repository, so its entries name no package.
 */

export const RELEASE_PLEASE_MANIFEST = '.release-please-manifest.json';

export interface ReleasePleaseManifest {
  /** Each package path, `.` for the root, with its released version. */
  readonly packages: ReadonlyMap<string, string>;
  readonly warnings: readonly string[];
}

export function readReleasePleaseManifest(text: string, origin: string = RELEASE_PLEASE_MANIFEST): ReleasePleaseManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { packages: new Map(), warnings: [`${origin}: not JSON (${errorMessage(error)}), so no release-please changelog is read`] };
  }
  if (!isRecord(parsed)) {
    return { packages: new Map(), warnings: [`${origin}: not an object of package paths and versions, so no release-please changelog is read`] };
  }
  const packages = new Map<string, string>();
  const warnings: string[] = [];
  for (const [path, version] of Object.entries(parsed)) {
    // A backslash parts folders on Windows, and release-please writes none: a path holding one is no package path.
    if (typeof version !== 'string' || path.split('/').includes('..') || path.startsWith('/') || path.includes('\\')) {
      warnings.push(`${origin}: "${path}" is no package path inside the repository with a version, so it is left out`);
      continue;
    }
    packages.set(path, version);
  }
  return { packages, warnings };
}

/** The changelog path of a manifest package: `CHANGELOG.md` at the root, `<path>/CHANGELOG.md` for the rest. */
export function changelogPathOf(packagePath: string): string {
  const trimmed = packagePath.replace(/^\.\/?/, '').replace(/\/+$/, '');
  return trimmed === '' ? 'CHANGELOG.md' : `${trimmed}/CHANGELOG.md`;
}

/** One package's changelog, read as release-please writes it, its entries naming the package. */
export function readReleasePleaseChangelog(text: string, packagePath: string): SourceRead {
  const component = changelogPathOf(packagePath) === 'CHANGELOG.md' ? [] : [packagePath.replace(/^\.\//, '').replace(/\/+$/, '')];
  return readMarkdownChangelog(text, changelogPathOf(packagePath), 'release-please', component);
}

/** The changes of every manifest package whose changelog was found; a missing one is a warning, never a stop. */
export function readReleasePlease(manifest: ReleasePleaseManifest, changelogs: ReadonlyMap<string, string>): SourceRead {
  const changes: SourcedChange[] = [];
  const warnings = [...manifest.warnings];
  for (const path of manifest.packages.keys()) {
    const text = changelogs.get(changelogPathOf(path));
    if (text === undefined) {
      warnings.push(`${changelogPathOf(path)}: the manifest names ${path} but its changelog is missing, so it is left out`);
      continue;
    }
    const read = readReleasePleaseChangelog(text, path);
    changes.push(...read.changes);
    warnings.push(...read.warnings);
  }
  return { changes, warnings };
}

/** The folder a package's entries touch, so `--file packages/api/` finds them; the root package names no folder. */
function packageFilesOf(change: SourcedChange): readonly string[] {
  return change.packages.map((path) => `${path}/`);
}

/** The changelogs release-please keeps, one per package its manifest names. */
export const RELEASE_PLEASE_SOURCE: ChangeSource = {
  id: 'release-please',
  capabilities: WHOLE_FILE_CAPABILITIES,
  detect: async ({ files, project }) => (await files.stamp(join(project, RELEASE_PLEASE_MANIFEST))) !== undefined,
  async read({ files, project }) {
    try {
      const text = await files.read(join(project, RELEASE_PLEASE_MANIFEST));
      if (text === undefined) {
        return changeReadOf({ changes: [], warnings: [] });
      }
      const manifest = readReleasePleaseManifest(text);
      const changelogs = new Map<string, string>();
      for (const path of manifest.packages.keys()) {
        const changelog = await files.read(join(project, changelogPathOf(path)));
        if (changelog !== undefined) {
          changelogs.set(changelogPathOf(path), changelog);
        }
      }
      return changeReadOf(readReleasePlease(manifest, changelogs), packageFilesOf);
    } catch (error) {
      return readFailure(error);
    }
  },
};
