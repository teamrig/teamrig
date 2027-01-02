import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import { foldIntoFiveHourSummary } from './five-hour-summary.ts';
import { datedSnapshot, formatSnapshot, parseSnapshot, pruneSnapshots, type StatusSnapshot } from './snapshot.ts';
import type { UsagePool } from './usage-pool.ts';
import { foldIntoWeekSummary } from './week-summary.ts';

/**
 * What saving a snapshot needs: the files, the time, and where a failed fold or prune is told. Kept apart from the
 * CLI's runtime so the status line's lean entry (statusline/entry.ts, T6808) saves exactly as the command does.
 */
export interface SnapshotSaving {
  readonly files: Files;
  readonly now: () => number;
  /** Tells one line of what went wrong, as on stderr. */
  readonly warn: (line: string) => void;
}

/**
 * Saves `snapshot` as its session's file in `dir`, dated by the session's previous snapshot (`datedSnapshot`) and naming
 * `pool`, the login it was read on, when it holds a reading of the plan's windows; one with none names no pool. Folds it
 * into that pool's week and five-hour summaries there and prunes the folder's old snapshots. A failed write throws; a failed
 * fold or prune is told under `who` (the command's name, as `teamrig statusline`), never stopping the rest. Returns the
 * snapshot as saved.
 */
export async function storeSnapshot(saving: SnapshotSaving, dir: string, snapshot: StatusSnapshot, pool: UsagePool, who: string): Promise<StatusSnapshot> {
  const path = join(dir, `${snapshot.sessionId}.json`);
  const previous = await saving.files.read(path);
  const ofPool: StatusSnapshot = { ...snapshot, pool: snapshot.rateLimits === null ? null : pool };
  const dated = datedSnapshot(ofPool, previous === undefined ? undefined : parseSnapshot(previous));
  await saving.files.write(path, formatSnapshot(dated));
  await foldQuietly(saving, dir, dated, who);
  await pruneQuietly(saving, dir, who);
  return dated;
}

/** Folds the saved snapshot into its pool's summaries; a failure is told, never stopping the other fold. */
async function foldQuietly(saving: SnapshotSaving, dir: string, snapshot: StatusSnapshot, who: string): Promise<void> {
  try {
    await foldIntoWeekSummary(saving.files, dir, snapshot, saving.now());
  } catch (error) {
    saving.warn(`${who}: the week summary was not updated: ${errorMessage(error)}`);
  }
  try {
    await foldIntoFiveHourSummary(saving.files, dir, snapshot);
  } catch (error) {
    saving.warn(`${who}: the five-hour summary was not updated: ${errorMessage(error)}`);
  }
}

/** Prunes the folder's old snapshots and left temporaries (`pruneSnapshots`); a failure is told. */
async function pruneQuietly(saving: SnapshotSaving, dir: string, who: string): Promise<void> {
  try {
    await pruneSnapshots(saving.files, dir, saving.now());
  } catch (error) {
    saving.warn(`${who}: old snapshots were not pruned: ${errorMessage(error)}`);
  }
}
