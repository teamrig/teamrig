import { LeadTree } from '../config/lead-tree.ts';
import type { TeamTree } from '../config/tree.ts';
import type { KitConfig } from '../config/types.ts';
import { formatAddress, type SessionAddress } from '../core/address.ts';
import { WAKE_AT_ONCE, wakeRefusal, type WakeSender, type WakeTarget } from '../inbox/wake-now.ts';

/** A session of the team tree, and its own team's config. */
export interface TreeMember {
  readonly address: SessionAddress;
  readonly config: KitConfig;
}

/**
 * Whether `from` may wake `to`, a session of the same team tree, as `inbox add --wake now` gates it (wakeRefusal): on
 * its own team any session; on another only a team lead waking a session of a team below, any team's lead, or a
 * session its config names in roles. A write that wakes of its own accord asks it, so it never wakes a session its
 * caller could not wake by hand.
 */
export function mayWakeInTree(tree: TeamTree, from: TreeMember, to: TreeMember): boolean {
  const leads = new LeadTree(from.config);
  const { team, id } = from.address;
  const sender: WakeSender = { team, id, leader: leads.isLeader(id), teamLead: leads.lead === id, below: tree.descendantsOf(team) };
  const label = formatAddress(to.address);
  const { deliveryOwner, securityReviewer } = from.config.roles;
  const target: WakeTarget = { label, team: to.address.team, teamLead: to.config.roles.lead === to.address.id, servesSender: [deliveryOwner, securityReviewer].includes(label) };
  return wakeRefusal(sender, false, [target], WAKE_AT_ONCE) === undefined;
}
