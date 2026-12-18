import type { ConfigLoad } from '../../config/load.ts';
import { resolveKitHome, teamConfigFile } from '../../core/home.ts';
import { resolveTeam, type TeamResolution } from '../../core/team.ts';
import { openKit, teamFolders, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';

/**
 * The team of the folder a hook's call runs in. `folder` is the one the hook event names, undefined when the input
 * named none; it comes first, since the host may start the hook process somewhere else.
 */
export function hookTeam(folder: string | undefined, runtime: CliRuntime): Promise<TeamResolution> {
  return resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [folder, runtime.cwd]));
}

/** The team a guard hook runs in, and its config load; either is undefined when it could not be opened. */
export interface GuardLoad {
  readonly kit: Kit | undefined;
  readonly load: ConfigLoad | undefined;
  /**
   * The team's config file, whenever the team is known, the kit opened or not: a guard whose places the config names
   * reads it raw when the kit could not be opened, so a failed open is no way around them.
   */
  readonly configPath?: string;
}

/**
 * The config a guard hook reads for a call in `folder` (see `hookTeam`), or undefined outside a team's projects, where
 * the guard prints nothing. A broken pointer, or a config that cannot even be opened, gives no load, so the guard keeps
 * its defaults: neither turns it off.
 */
export async function guardLoadOf(folder: string | undefined, runtime: CliRuntime): Promise<GuardLoad | undefined> {
  const found = await hookTeam(folder, runtime);
  if (found.kind === 'none') {
    return undefined;
  }
  if (found.kind !== 'team') {
    return { kit: undefined, load: undefined };
  }
  const kit = await openKit(runtime, found.team).catch(() => undefined);
  return { kit, load: kit?.load, configPath: teamConfigFile(resolveKitHome(runtime.env, runtime.userHome), found.team) };
}
