import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import { WithheldStore } from '../issues/withheld-store.ts';
import { fileLockOf, type FileLockRuntime } from './file-locks.ts';

/** The team whose ledger it is. */
export interface LedgerTeam {
  readonly paths: Pick<TeamPaths, 'withheldNames' | 'withheldNamesLock'>;
  readonly config: KitConfig;
}

/** The ledger of the names held texts offer (issues/withheld-store.ts), in the team's state. */
export function withheldStoreOf(runtime: FileLockRuntime, { paths, config }: LedgerTeam): WithheldStore {
  return new WithheldStore(runtime.files, paths.withheldNames, fileLockOf(runtime, paths.withheldNamesLock, config.lock));
}
