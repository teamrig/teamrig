import { join } from 'node:path';
import { CLIENT_MANIFEST, clientFileHash, clientManifestText } from '../exec/client-integrity.ts';
import { kitVersionFolder } from '../kit/kit-versions.ts';
import { KIT_LAUNCHER_FILE } from '../restore/cli-launcher.ts';
import { MemoryFiles } from './memory-files.ts';

/** The kit launcher a fake release ships, which names its version so a spec can tell which copy is on PATH. */
export function kitReleaseLauncher(version: string): string {
  return `// the kit launcher of ${version}\n`;
}

/** The text of a fake release's `dist/cli/main.js`, which names its version so a spec can tell copies apart. */
export function kitReleaseMain(version: string): string {
  return `export const v = '${version}';\n`;
}

/** How a fake release differs from the build of its version: another `main`, its own hooks file, or no kit launcher, as before it shipped one. */
export interface KitReleaseBuild {
  readonly main?: string;
  readonly launcher?: boolean;
  /** The text of its `hooks/hooks.json`, for a spec that merges it; default an empty object. */
  readonly hooks?: string;
}

/**
 * A built plugin folder of `version` at `root`, as the build leaves it: its client files with the kit launcher,
 * plugin.json, a skill and the integrity list over the client files. A build with `launcher: false` takes any
 * launcher at `root` away, so the list and the folder agree.
 */
export async function writeKitRelease(files: MemoryFiles, root: string, version: string, build: KitReleaseBuild = {}): Promise<void> {
  const client: Record<string, string> = {
    'bin/teamrig': '#!/bin/sh\n',
    'dist/cli/main.js': build.main ?? kitReleaseMain(version),
    'hooks/hooks.json': build.hooks ?? '{}\n',
    'package.json': '{"type":"module"}\n',
  };
  if (build.launcher === false) {
    files.removeAll(join(root, KIT_LAUNCHER_FILE));
  } else {
    client[KIT_LAUNCHER_FILE] = kitReleaseLauncher(version);
  }
  for (const [path, text] of Object.entries(client)) {
    await files.write(join(root, path), text);
  }
  await files.write(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'teamrig', version }));
  await files.write(join(root, 'skills', 'guide', 'SKILL.md'), '# guide\n');
  const list = new Map(Object.entries(client).map(([path, text]) => [path, clientFileHash(text)]));
  await files.write(join(root, CLIENT_MANIFEST), clientManifestText(list));
}

/** The integrity list a fake release of `version` ships, the same wherever it is written: what its attestation covers. */
export async function kitReleaseListText(version: string, build: KitReleaseBuild = {}): Promise<string> {
  const files = new MemoryFiles();
  await writeKitRelease(files, 'release', version, build);
  return files.get(join('release', CLIENT_MANIFEST)) ?? '';
}

/**
 * A version kept in the kit home as an install leaves it: the release in `versions/<v>/` and its source record, a
 * Claude Code plugin copy with the hash of the list it was copied with.
 */
export async function writeKeptKitVersion(files: MemoryFiles, kitHome: string, version: string, build: KitReleaseBuild = {}): Promise<void> {
  const folder = kitVersionFolder(kitHome, version);
  await writeKitRelease(files, folder, version, build);
  const listHash = clientFileHash(files.get(join(folder, CLIENT_MANIFEST)) ?? '');
  await files.write(`${folder}.source.json`, `${JSON.stringify({ source: { kind: 'claude-code-plugin' }, listHash })}\n`);
}
