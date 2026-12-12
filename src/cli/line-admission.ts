import type { KitConfig } from '../config/types.ts';
import type { AdmissionSource } from '../delivery/admission.ts';
import { hostLockOf } from '../delivery/places.ts';
import { teamAdmissionOf, type LineConfig } from './delivery-ports.ts';
import { reloadTeamConfig, type Kit } from './kit.ts';
import { teamsAboveOf } from './root-team.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The config whose admission keys order the host lock's line for a step of `kit`'s team, as the files read now: the
 * tree's root team's when the team's host lock is the root's, else the team's own. Every team of a kit shares one
 * host lock unless it sets `delivery.queue.lockPath`, and a waiter that applied its own team's `maxHeavyParallel` gave
 * the one line a cap per team (T3046); the root's lead plans the whole tree, as with the day schedule. Undefined when
 * the team's config or one up the tree does not load, so the line keeps the rules it last read.
 */
export async function lineConfigOf(runtime: CliRuntime, kit: Kit): Promise<LineConfig | undefined> {
  const own = await reloadTeamConfig(runtime, kit);
  if (own.status !== 'loaded') {
    return undefined;
  }
  const above = await teamsAboveOf(runtime, { kit, config: own.config });
  if (above === undefined) {
    return undefined;
  }
  const root = above.at(-1);
  if (root === undefined) {
    return own.config;
  }
  const sharesRootLock = hostLockOf(own.config.delivery.queue, kit.paths) === hostLockOf(root.config.delivery.queue, root.kit.paths);
  return sharesRootLock ? root.config : own.config;
}

/** The admission rules of the host lock's line for a step of `kit`'s team (`lineConfigOf`), from `config`'s at launch. */
export function lineAdmissionOf(runtime: CliRuntime, kit: Kit, config: KitConfig): AdmissionSource {
  return teamAdmissionOf(config, () => lineConfigOf(runtime, kit));
}
