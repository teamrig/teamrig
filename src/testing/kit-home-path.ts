import { join } from 'node:path';
import { KIT_VERSION } from '../core/version.ts';
import { cliLauncherFolder, KIT_LAUNCHER_FILE } from '../restore/cli-launcher.ts';
import { KIT, type RunOptions } from './cli-harness.ts';
import { SEEDED_LAUNCHER_TEXT, seedKitHome, seedKitShims } from './kit-home.ts';
import { MemoryPathProbe, type MemoryFiles } from './memory-files.ts';

/** The install a hook of these runs starts from. */
const INSTALL = join('/', 'plugin', KIT_VERSION);

/**
 * A harness run on a machine a session start has set up: the kit home holds the hook's own version and its launchers,
 * and the PATH names the kit home's bin folder, so a shell finds that `teamrig` first.
 */
export async function onKitHomePath(files: MemoryFiles, platform: NodeJS.Platform): Promise<Pick<RunOptions, 'env' | 'platform' | 'probe' | 'self'>> {
  await files.write(join(INSTALL, KIT_LAUNCHER_FILE), SEEDED_LAUNCHER_TEXT);
  await seedKitHome(files, KIT, KIT_VERSION);
  await seedKitShims(files, KIT, platform);
  return {
    env: { TEAMRIG_SESSION: 'alpha', PATH: cliLauncherFolder(KIT) },
    platform,
    // Over the seeded files, which take either slash: a win32 search on a POSIX host asks for its paths with a backslash.
    probe: new MemoryPathProbe(files),
    self: { node: '/usr/bin/node', script: join(INSTALL, 'dist', 'cli', 'main.js'), execArgv: [] },
  };
}
