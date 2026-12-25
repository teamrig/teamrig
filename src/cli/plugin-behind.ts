import { join } from 'node:path';
import { KIT_NAME, resolveKitHome } from '../core/home.ts';
import { KIT_VERSION } from '../core/version.ts';
import { isUnsupported, type HostPlugin, type HostPorts, type PluginInstall } from '../ports/host/index.ts';
import { isNewer, UpdateCheck } from '../update/check.ts';
import { hookGit } from '../update/runner.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * Whether a host's teamrig plugin is behind the kit. The two update by separate routes, kit auto-update moving the kit
 * alone, so a host could go on running the hooks of a plugin many releases old while the kit was current (T7975).
 */

/** teamrig's install among `installs`: the one that serves every project where there is one, else the first listed. */
export function kitPluginInstall(installs: readonly PluginInstall[]): PluginInstall | undefined {
  const own = installs.filter((each) => each.plugin === KIT_NAME);
  return own.find((each) => each.reach.kind === 'every project') ?? own[0];
}

/**
 * Whether `install` is an older release than the running kit. False for one that serves a single project, which the
 * host's update steps do not reach, and for one whose version is no release.
 */
export function olderThanKit(install: PluginInstall): boolean {
  return install.reach.kind === 'every project' && isNewer(KIT_VERSION, install.version);
}

/**
 * The version `install`'s marketplace publishes when it is newer than the installed one, asked now; undefined when it
 * publishes none newer, as a channel that runs behind the kit does, or cannot be read.
 */
export async function newerPublished(runtime: CliRuntime, ports: HostPorts, plugin: HostPlugin, install: PluginInstall): Promise<string | undefined> {
  const pluginsFolder = isUnsupported(ports.paths) ? undefined : ports.paths.pluginsFolder(runtime.userHome);
  if (pluginsFolder === undefined) {
    return undefined;
  }
  const paths = { pluginsFolder, updatesFolder: join(resolveKitHome(runtime.env, runtime.userHome), 'updates') };
  const check = new UpdateCheck({ files: runtime.files, git: hookGit(runtime.hooks, runtime.env), paths, plugin, now: () => runtime.clock.now() });
  const newest = await check.newest(install.plugin, install.marketplace);
  return newest !== undefined && isNewer(newest, install.version) ? newest : undefined;
}
