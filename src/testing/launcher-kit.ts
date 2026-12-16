import { join } from 'node:path';
import { LIST_PATH, textHash } from '../kit/launcher.ts';
import { cliLauncherPath } from '../restore/cli-launcher.ts';
import { MemoryLauncherFiles } from './memory-launcher-files.ts';

/** The kit launcher's text a launcher kit holds in `bin/teamrig.mjs`. */
export const LAUNCHER_KIT_LAUNCHER = '// the kit launcher\n';

/** The files a launcher kit's version ships, by path in its folder. */
export const LAUNCHER_KIT_SHIPPED: Readonly<Record<string, string>> = {
  'dist/cli/main.js': 'export {};\n',
  'dist/core/words.js': 'export const words = 2;\n',
};

/**
 * Puts an intact install of `version` into `files` as the kit launcher reads it: its listed files, its list, `current`
 * and `current.json` naming it, and the kit launcher in `bin/` unless `launcher` is false.
 */
export function installLauncherKit<F extends MemoryLauncherFiles>(files: F, kitHome: string, version: string, launcher = true): F {
  const folder = join(kitHome, 'versions', version);
  const list: Record<string, string> = {};
  for (const [path, text] of Object.entries(LAUNCHER_KIT_SHIPPED)) {
    files.put(join(folder, path), text);
    list[path] = textHash(text);
  }
  const listText = `${JSON.stringify({ files: list })}\n`;
  files.put(join(folder, LIST_PATH), listText);
  files.put(join(kitHome, 'current'), `${version}\n`);
  files.put(join(kitHome, 'current.json'), JSON.stringify({ version, listHash: textHash(listText) }));
  if (launcher) files.put(cliLauncherPath(kitHome), LAUNCHER_KIT_LAUNCHER);
  return files;
}
