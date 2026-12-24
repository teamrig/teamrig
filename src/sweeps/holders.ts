import { splitAddress } from '../core/address.ts';
import type { KitConfig } from '../config/types.ts';

/** The two watch roles (#2325), by their `watchRoles` key. */
export const WATCH_ROLES = ['board', 'delivery'] as const;

export type WatchRole = (typeof WATCH_ROLES)[number];

/**
 * The session that sweeps the tracker: `roles.boardKeeper`, else `trackerWatcher`, the session that already answers on
 * the team's tracker, else the lead, so a team that never named one has its board kept by whoever answers there now.
 * The caller reads `trackerWatcher` from the tracker's own settings, so this names no tracker; undefined when the team
 * named no such session.
 */
export function boardKeeperOf(config: Pick<KitConfig, 'roles'>, trackerWatcher: string | undefined): string {
  return config.roles.boardKeeper ?? trackerWatcher ?? config.roles.lead;
}

/**
 * The session that sweeps the delivery pipeline: `roles.deliveryWatcher`, else the delivery owner when it is a session
 * of this team, else the lead. A delivery owner on a team above (`<team>/<id>`) is not taken: a sweep adds its task on
 * this team's register.
 */
export function deliveryWatcherOf(config: Pick<KitConfig, 'roles'>): string {
  const { deliveryWatcher, deliveryOwner, lead } = config.roles;
  if (deliveryWatcher !== undefined) {
    return deliveryWatcher;
  }
  const owner = deliveryOwner === undefined ? undefined : splitAddress(deliveryOwner);
  return owner !== undefined && owner.team === undefined ? owner.session : lead;
}

/** The session holding a watch role; `trackerWatcher` as boardKeeperOf takes it. */
export function watchRoleHolderOf(config: Pick<KitConfig, 'roles'>, role: WatchRole, trackerWatcher: string | undefined): string {
  return role === 'board' ? boardKeeperOf(config, trackerWatcher) : deliveryWatcherOf(config);
}
