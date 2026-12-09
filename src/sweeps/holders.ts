import { splitAddress } from '../core/address.ts';
import type { KitConfig } from '../config/types.ts';
import { githubWatcher } from '../sync/watcher.ts';

/** The two watch roles (#2325), by their `watchRoles` key. */
export const WATCH_ROLES = ['board', 'delivery'] as const;

export type WatchRole = (typeof WATCH_ROLES)[number];

/**
 * The session that sweeps the tracker: `roles.boardKeeper`, else the session that already hears the tracker news no
 * task owner takes (its named watcher, the answerer there, else the lead), so a team that never named one has its
 * board kept by whoever answers there now.
 */
export function boardKeeperOf(config: Pick<KitConfig, 'roles' | 'github' | 'serviceRoles'>): string {
  return config.roles.boardKeeper ?? githubWatcher(config);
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

/** The session holding a watch role. */
export function watchRoleHolderOf(config: Pick<KitConfig, 'roles' | 'github' | 'serviceRoles'>, role: WatchRole): string {
  return role === 'board' ? boardKeeperOf(config) : deliveryWatcherOf(config);
}
