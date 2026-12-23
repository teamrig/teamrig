import type { Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import { driftKey, driftText, parseDrift } from '../sync/drift.ts';
import { connectorIds, connectorState } from './connector-state.ts';
import type { UnownedWarning } from './unowned.ts';

/**
 * GH-DRIFT (T3205), for `check`: a thread whose labels disagree with what is happening on it, as the last writing sync
 * of each connector read it, so it costs no call to the tracker. Keyed by thread and kind: the lead is told once while
 * it stands.
 */
export async function threadDriftWarnings(files: Pick<Files, 'list' | 'read'>, paths: TeamPaths): Promise<UnownedWarning[]> {
  const ids = await connectorIds(files, paths);
  const found = await Promise.all(
    ids.map(async (id) => {
      const rows = parseDrift((await files.read(connectorState(paths, id).drift)) ?? '');
      return rows.map((drift) => ({ key: driftKey(drift), source: `the drift check [${id}]`, text: driftText(drift) }));
    }),
  );
  return found.flat();
}
