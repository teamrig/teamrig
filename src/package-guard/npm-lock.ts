import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';

/** The packages an npm lockfile installs, read from its text alone. */

const MODULES = 'node_modules/';

/** One installed copy a lockfile names. */
export interface LockedPackage {
  /** Where it is installed, from the lockfile's folder: `node_modules/a/node_modules/@b/c`. */
  readonly path: string;
  /** The package's own name, which an alias's folder does not show. */
  readonly name: string;
  /** Undefined when the entry gives none. */
  readonly version: string | undefined;
  readonly entry: JsonRecord;
}

/**
 * Every installed copy the lockfile's text names, optional ones and a workspace's own included; undefined when the
 * text is no lockfile or lists no `packages` (lockfile version 1). The root, a workspace folder and a link to one
 * are the project's own code, not installed copies.
 */
export function lockedPackagesOf(text: string): readonly LockedPackage[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const packages = isRecord(parsed) ? parsed['packages'] : undefined;
  if (!isRecord(packages)) {
    return undefined;
  }
  return Object.entries(packages).flatMap(([path, entry]) => {
    const at = path.lastIndexOf(MODULES);
    if (at === -1 || !isRecord(entry) || entry['link'] === true) {
      return [];
    }
    return [{ path, name: stringField(entry, 'name') ?? path.slice(at + MODULES.length), version: stringField(entry, 'version'), entry }];
  });
}
