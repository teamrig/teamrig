import { OFFER_SITES } from '../composition/offer-sites.ts';
import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import { LockBusyError } from '../core/lock.ts';
import { targetText, type IssueTarget } from '../issues/host.ts';
import type { PartRead } from '../issues/read.ts';
import { seenRef } from '../issues/seen-store.ts';
import { WithheldStore } from '../issues/withheld-store.ts';
import { heldKeysOf } from '../outside-text/hash.ts';
import { fileLockOf, type FileLockRuntime } from './file-locks.ts';
import type { CliRuntime } from './runtime.ts';

/** The team whose ledger it is. */
export interface LedgerTeam {
  readonly paths: Pick<TeamPaths, 'withheldNames' | 'withheldNamesLock'>;
  readonly config: KitConfig;
}

/** What the ledger's readers and its writer need: its lock, and a stderr for their warnings. */
export type LedgerRuntime = FileLockRuntime & Pick<CliRuntime, 'out'>;

/** The ledger of the names held texts offer (issues/withheld-store.ts), in the team's state. */
export function withheldStoreOf(runtime: FileLockRuntime, { paths, config }: LedgerTeam): WithheldStore {
  return new WithheldStore(runtime.files, paths.withheldNames, fileLockOf(runtime, paths.withheldNamesLock, config.lock));
}

/**
 * Keeps in the team's ledger what one read of `target` held, so no post of the team names what those texts offer; a
 * part that now holds nothing leaves it. Nothing with `outsideText.hold` off. The read was shown by then, so names that
 * could not be kept are a warning to the session that reads, and no failure.
 */
export async function keepWithheld(runtime: LedgerRuntime, team: LedgerTeam, target: IssueTarget, held: readonly PartRead[]): Promise<void> {
  if (!team.config.outsideText.hold) {
    return;
  }
  const store = withheldStoreOf(runtime, team);
  const lost = (why: string): void => runtime.out.stderr(`WARN a post may name what a held text of ${targetText(target)} offers: ${why}`);
  try {
    for (const { part, flags, whole } of held) {
      const dropped = await store.keep({ ref: seenRef(target), part, at: runtime.clock.now(), keys: heldKeysOf(flags, OFFER_SITES), whole });
      if (dropped > 0) {
        lost(`${team.paths.withheldNames} has no room for ${dropped} name(s)`);
      }
    }
  } catch (error) {
    if (!(error instanceof LockBusyError)) {
      throw error;
    }
    lost(error.message);
  }
}
