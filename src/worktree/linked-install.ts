// A worktree's node_modules is most often a link to the main checkout's install (delivery.repos.<repo>.worktreeSetup),
// and nothing refreshes that install when the default branch's package-lock.json gains a package. Every branch rebased
// on such a change then fails its gate on a module it cannot find, which reads as a code fault (T7045, T7046). So a
// step's folder is checked before it runs: its package-lock.json against the record npm leaves of what it installed
// (node_modules/.package-lock.json), read through the link. A package the lock names that the install lacks refuses
// the step with the refresh it needs; one installed at another version only warns, as an older branch on a newer
// install still runs.
import { join } from 'node:path';
import { isRecord } from '../core/guards.ts';
import type { Files } from '../core/files.ts';
import { samePath } from '../core/paths.ts';
import { LOCKFILE } from '../merge/manifest.ts';

/** How many package names a refusal or a warning lists before it counts the rest. */
const LISTED = 5;

/** The record npm leaves in a node_modules folder of what it installed there. */
const INSTALL_RECORD = '.package-lock.json';

/** What a step's folder's package-lock.json names that its install does not hold. */
export interface InstallDrift {
  /** Packages the lock names that the install lacks, each as `name@version`. */
  readonly missing: readonly string[];
  /** Packages installed at another version than the lock's, each as `name locked, installed`. */
  readonly differing: readonly string[];
}

/** What the check says of a step's folder: why it may not run, and what it runs with a warning about. */
export interface InstallCheck {
  readonly refusal: string | undefined;
  readonly warning: string | undefined;
}

const CLEAN: InstallCheck = { refusal: undefined, warning: undefined };

/** The package a lock path names: `node_modules/a/node_modules/@b/c` is `@b/c`. */
function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

/**
 * The installed packages a lockfile's text names, each path with its version; undefined when the text is no lockfile.
 * The root, a workspace folder and a linked package are not installed copies, and an optional package (one for
 * another OS or CPU) is left out of an install by design, so none is counted.
 */
function packagesOf(text: string): ReadonlyMap<string, string> | undefined {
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
  const found = new Map<string, string>();
  for (const [path, entry] of Object.entries(packages)) {
    if (!path.startsWith('node_modules/') || !isRecord(entry) || entry['link'] === true || entry['optional'] === true) {
      continue;
    }
    const version = entry['version'];
    if (typeof version === 'string') {
      found.set(path, version);
    }
  }
  return found;
}

/**
 * What the lock in `lockText` names that the install recorded in `recordText` does not hold, or undefined when it
 * holds all of it, or when either text is unreadable (the check then claims nothing).
 */
export function installDrift(lockText: string, recordText: string): InstallDrift | undefined {
  const locked = packagesOf(lockText);
  const installed = packagesOf(recordText);
  if (locked === undefined || installed === undefined) {
    return undefined;
  }
  const missing: string[] = [];
  const differing: string[] = [];
  for (const [path, version] of locked) {
    const has = installed.get(path);
    if (has === undefined) {
      missing.push(`${nameOf(path)}@${version}`);
    } else if (has !== version) {
      differing.push(`${nameOf(path)} ${version} locked, ${has} installed`);
    }
  }
  return missing.length === 0 && differing.length === 0 ? undefined : { missing, differing };
}

/** The first LISTED of `names`, then how many more. */
function listOf(names: readonly string[]): string {
  const rest = names.length - LISTED;
  return `${names.slice(0, LISTED).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/**
 * The check of the step folder `folder` (see the file's head): undefined parts when it has no package-lock.json or no
 * npm install record, as the check then has nothing to hold the one to the other.
 */
export async function linkedInstallCheck(files: Pick<Files, 'read' | 'realPath'>, folder: string, platform: NodeJS.Platform = process.platform): Promise<InstallCheck> {
  const modules = join(folder, 'node_modules');
  const lockText = await files.read(join(folder, LOCKFILE));
  const real = lockText === undefined ? undefined : await files.realPath(modules);
  // The record is read where the link leads, so the check names the folder it read.
  const recordText = lockText === undefined || real === undefined ? undefined : await files.read(join(real, INSTALL_RECORD));
  const drift = lockText === undefined || recordText === undefined ? undefined : installDrift(lockText, recordText);
  if (drift === undefined || real === undefined) {
    return CLEAN;
  }
  const shared = !samePath(real, modules, platform);
  const where = shared ? `the install its node_modules links to (${real})` : `its install (${modules})`;
  const refresh = shared
    ? `bring that install's checkout up to this branch's base and reinstall there (such as npm ci); every worktree linking to it shares the install`
    : `reinstall in ${folder} (such as npm ci)`;
  const refusal =
    drift.missing.length === 0
      ? undefined
      : `${folder}'s ${LOCKFILE} names ${drift.missing.length} package(s) missing from ${where}: ${listOf(drift.missing)}; a step there fails on each module it cannot find. Refresh: ${refresh}`;
  const warning = drift.differing.length === 0 ? undefined : `${where} holds ${drift.differing.length} package(s) at another version than ${folder}'s ${LOCKFILE}: ${listOf(drift.differing)}`;
  return { refusal, warning };
}
