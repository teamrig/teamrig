// Where the overlay's packages are installed and whether they are the ones teamrig pins (docs/design/overlay.md,
// T6118). Before any package loads, the folder's own record of what npm installed (node_modules/.package-lock.json)
// is held to the shipped lock, version and integrity, so a folder holding anything else loads nothing and the run
// goes plain. Both packages then load from that folder by absolute path, never by Node's normal lookup.
import { join } from 'node:path';
import { isRecord } from '../core/guards.ts';
import { KIT_OVERLAY_FOLDER } from '../core/home.ts';
import type { Files } from '../core/files.ts';
import { OVERLAY_PINS, overlayFolderName } from './delivery-lock.ts';
import { NOT_INSTALLED_WHY } from './overlay-ports.ts';
import type { PackagesLoad } from './packages.ts';

/** The folder under the kit home that holds every overlay install: one folder per lock, and staging folders. */
export function overlayHomeOf(kitHome: string): string {
  return join(kitHome, KIT_OVERLAY_FOLDER);
}

/** The install folder of the lock this teamrig ships. */
export function overlayFolderOf(kitHome: string): string {
  return join(overlayHomeOf(kitHome), overlayFolderName());
}

/** The record npm ci leaves of what it installed in `folder`. */
export function installedRecordOf(folder: string): string {
  return join(folder, 'node_modules', '.package-lock.json');
}

/** Why the packages npm recorded in `text` are not exactly the pinned ones, or undefined when they are. */
export function recordProblem(text: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'its install record is not JSON';
  }
  const packages = isRecord(parsed) ? parsed['packages'] : undefined;
  if (!isRecord(packages)) {
    return 'its install record lists no packages';
  }
  const expected = new Set(OVERLAY_PINS.map((pin) => `node_modules/${pin.name}`));
  const extra = Object.keys(packages).filter((path) => path !== '' && !expected.has(path));
  if (extra.length > 0) {
    return `it holds a package teamrig does not pin: ${extra.join(', ')}`;
  }
  for (const pin of OVERLAY_PINS) {
    const entry = packages[`node_modules/${pin.name}`];
    if (!isRecord(entry)) {
      return `${pin.name} is not installed in it`;
    }
    if (entry['version'] !== pin.version || entry['integrity'] !== pin.integrity) {
      return `its ${pin.name} is not the ${pin.version} teamrig pins`;
    }
  }
  return undefined;
}

/** Why the install in `folder` must not load, or undefined when its record matches the pins. */
export async function installProblem(files: Pick<Files, 'read'>, folder: string): Promise<string | undefined> {
  const text = await files.read(installedRecordOf(folder));
  if (text === undefined) {
    return NOT_INSTALLED_WHY;
  }
  const problem = recordProblem(text);
  return problem === undefined ? undefined : `the overlay install at ${folder} is not the pinned one: ${problem}; run \`teamrig overlay install --yes\``;
}

/** Loads the packages from `folder` once its record matches the pins; else why not, and nothing loads. */
export async function installedPackages(files: Pick<Files, 'read'>, folder: string, load: (folder: string) => Promise<PackagesLoad>): Promise<PackagesLoad> {
  const problem = await installProblem(files, folder);
  return problem === undefined ? load(folder) : { kind: 'missing', why: problem };
}

/** The packages source `teamrig run` reads: this teamrig's lock folder under `kitHome`, checked, then loaded by `load`. */
export function installedPackagesSource(files: Pick<Files, 'read'>, kitHome: string, load: (folder: string) => Promise<PackagesLoad>): () => Promise<PackagesLoad> {
  const folder = overlayFolderOf(kitHome);
  return () => installedPackages(files, folder, load);
}
