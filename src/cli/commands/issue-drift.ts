import type { KitConfig } from '../../config/types.ts';
import { formatDrift, parseDrift, stepDrift, type Drift, type DriftRead } from '../../sync/drift.ts';
import type { ConnectorState } from '../connector-state.ts';
import { fileLockOf } from '../file-locks.ts';
import type { CliRuntime } from '../runtime.ts';

/**
 * The drift check's part of a sync that writes (T3205, sync/drift.ts): the rows found in what `read` names (each
 * repository's issues, and its pull requests) replace theirs in the connector's drift file, under the sync's lock like
 * the clocks, and a source not read keeps its rows. `check` shows them to the lead as GH-DRIFT
 * (src/cli/thread-drift-check.ts).
 */
export async function recordDrift(runtime: CliRuntime, state: ConnectorState, config: KitConfig, read: DriftRead, found: readonly Drift[]): Promise<void> {
  await fileLockOf(runtime, state.syncLock, config.lock).run(async (): Promise<void> => {
    const before = parseDrift((await runtime.files.read(state.drift)) ?? '');
    await runtime.files.write(state.drift, formatDrift(stepDrift(before, read, found)));
  });
}
