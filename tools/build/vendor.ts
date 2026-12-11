import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { isRecord } from '../lib/guards.ts';
import { DIST_DIR } from './dist-dir.ts';

// Runs after tsc, before the integrity list: an install reads the plugin from the release branch with no npm step, so
// each runtime dependency in package.json's `dependencies` ships inside the dist, where Node finds it from the
// compiled code (dist/node_modules). Only its package.json, its compiled .js and its license go: no type files, no
// sources. The integrity list then holds a hash of each copied file too, as of every other dist file (T6917).

/** The name and exact version of each entry of a package.json's `dependencies`. */
function dependenciesOf(manifest: unknown, where: string): ReadonlyMap<string, string> {
  if (!isRecord(manifest)) throw new Error(`${where} is not a JSON object`);
  const deps = manifest['dependencies'] ?? {};
  if (!isRecord(deps)) throw new Error(`${where}: dependencies is not an object`);
  const found = new Map<string, string>();
  for (const [name, range] of Object.entries(deps)) {
    if (typeof range !== 'string') throw new Error(`${where}: ${name} names no version`);
    found.set(name, range);
  }
  return found;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

/** Copies a package's compiled .js files, its folders kept, and nothing else of it: no nested install either. */
async function copyScripts(from: string, to: string): Promise<void> {
  for (const entry of await readdir(from, { recursive: true, withFileTypes: true })) {
    const folder = relative(from, entry.parentPath);
    if (entry.isFile() && entry.name.endsWith('.js') && !folder.split(sep).includes('node_modules')) {
      await mkdir(join(to, folder), { recursive: true });
      await cp(join(entry.parentPath, entry.name), join(to, folder, entry.name));
    }
  }
}

const runtime = dependenciesOf(await readJson('package.json'), 'package.json');
for (const [name, pinned] of runtime) {
  const from = join('node_modules', name);
  const manifest = await readJson(join(from, 'package.json'));
  const version = isRecord(manifest) ? manifest['version'] : undefined;
  // A range in package.json, or an install that drifted from it, would ship code no one reviewed.
  if (version !== pinned) throw new Error(`${name}: package.json pins ${pinned}, node_modules holds ${String(version)}`);
  // A dependency of a dependency that is not a runtime dependency itself would be missing from the dist.
  for (const needed of dependenciesOf(manifest, join(from, 'package.json')).keys()) {
    if (!runtime.has(needed)) throw new Error(`${name} needs ${needed}, which package.json's dependencies do not list`);
  }
  const to = join(DIST_DIR, 'node_modules', name);
  await mkdir(to, { recursive: true });
  await cp(join(from, 'package.json'), join(to, 'package.json'));
  await copyScripts(from, to);
  const files = await readdir(from);
  const license = files.find((file) => /^licen[sc]e(\.\w+)?$/i.test(file));
  if (license !== undefined) {
    await cp(join(from, license), join(to, license));
  } else {
    // Apache-2.0 asks a copy to carry its license; a package that ships no license file gets a notice naming it.
    const licenseName = isRecord(manifest) ? manifest['license'] : undefined;
    if (typeof licenseName !== 'string') throw new Error(`${name} ships no license file and names no license`);
    await writeFile(join(to, 'LICENSE'), `${name} ${pinned} is licensed under ${licenseName}: https://spdx.org/licenses/${licenseName}.html\n`);
  }
}
