import { deliveryWriteGuardReply, deliveryWritePlacesOf, writesAFile } from '../../hooks/delivery-write-guard.ts';
import { passRecordGuardReply } from '../../hooks/pass-record-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import type { GuardLoad } from './hook-guard-load.ts';

/**
 * The delivery write guard's reply (T4265): a refusal of a file tool writing one of the queue's own files; none when
 * it lets the call go. Its places come from the team's delivery config, its defaults when the config did not load, so
 * a broken config is no way around it; a team whose folders could not be opened has no places to guard.
 */
function deliveryWriteGuardReplyOf(guard: GuardLoad | undefined, event: HookEvent): HookReply | undefined {
  if (guard?.kit === undefined) {
    return undefined;
  }
  const delivery = guard.load?.status === 'loaded' ? guard.load.config.delivery : { queue: {} };
  return deliveryWriteGuardReply(event, deliveryWritePlacesOf(delivery, guard.kit.paths));
}

/**
 * The pass record guard's reply, as `hook pass-record-guard` and its member of `hook guards` both give it: a refusal
 * of a session's own write of a tree's pass record, else of a file tool's write of the delivery queue's own files
 * (T4265). Only a file tool's call opens the team config.
 */
export async function passRecordGuardReplyOf(event: HookEvent, guard: () => Promise<GuardLoad | undefined>): Promise<HookReply | undefined> {
  const passRecord = passRecordGuardReply(event);
  return passRecord === undefined && writesAFile(event) ? deliveryWriteGuardReplyOf(await guard(), event) : passRecord;
}
