import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { clientPathKey, type HomeClient, type HomeShim } from '../exec/client-launch.ts';
import { cliLauncherPath, cliShims, KIT_LAUNCHER_FILE, shShimPath } from '../restore/cli-launcher.ts';
import { kitVersionFolder, readKitCurrent } from './kit-versions.ts';

/** What the kit home's launcher is held to: the install the hook runs from, its version, and where the kit home is. */
export interface HomeClientDeps {
  readonly files: Pick<Files, 'read' | 'isPlainFile'>;
  readonly kitHome: string;
  /** The root of the install the hook runs from, whose own launcher the kit home's is compared with. */
  readonly install: string;
  /** The version of that install. */
  readonly version: string;
  readonly platform: NodeJS.Platform;
}

/**
 * The `teamrig` a session start writes to the kit home's bin folder and puts on the user's PATH, read as a client of
 * the install the hook runs from (T8143, #3527). A shim there counts only while every file it runs through is what
 * this install ships: the current version is this install's own, and each shim and `teamrig.mjs` is a plain file with
 * this install's text. `teamrig.mjs` is compared with the hook's own copy, since a changed launcher and a changed copy
 * under `versions/` would equal each other. Every shim is compared, not only the one placed: a PowerShell search finds
 * the sh shim first where PowerShell runs `teamrig.cmd`.
 */
export class KitHomeClient implements HomeClient {
  private readonly deps: HomeClientDeps;

  constructor(deps: HomeClientDeps) {
    this.deps = deps;
  }

  shimOf(file: string): HomeShim | undefined {
    const { kitHome, platform } = this.deps;
    const key = clientPathKey(file, platform);
    const shim = cliShims(kitHome, platform).find(({ path }) => clientPathKey(path, platform) === key);
    if (shim === undefined) {
      return undefined;
    }
    return shim.path === shShimPath(kitHome) ? 'sh' : 'cmd';
  }

  async rootOf(file: string): Promise<string | undefined> {
    if (this.shimOf(file) === undefined) {
      return undefined;
    }
    try {
      return (await this.shipsThisInstall()) ? kitVersionFolder(this.deps.kitHome, this.deps.version) : undefined;
    } catch {
      // A file that cannot be read proves nothing about what the shim runs, so it is no client of this install.
      return undefined;
    }
  }

  private async shipsThisInstall(): Promise<boolean> {
    const { files, kitHome, install, version, platform } = this.deps;
    if ((await readKitCurrent(files, kitHome))?.version !== version) {
      return false;
    }
    const launcher = await files.read(join(install, KIT_LAUNCHER_FILE));
    if (launcher === undefined) {
      return false;
    }
    for (const { path, text } of [...cliShims(kitHome, platform), { path: cliLauncherPath(kitHome), text: launcher }]) {
      if (!(await files.isPlainFile(path)) || (await files.read(path)) !== text) {
        return false;
      }
    }
    return true;
  }
}
