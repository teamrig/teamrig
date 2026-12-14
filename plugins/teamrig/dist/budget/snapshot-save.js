import { join } from 'node:path';
import { errorMessage } from "../core/guards.js";
import { foldIntoFiveHourSummary } from "./five-hour-summary.js";
import { datedSnapshot, formatSnapshot, parseSnapshot, pruneSnapshots } from "./snapshot.js";
import { foldIntoWeekSummary } from "./week-summary.js";
/**
 * Saves `snapshot` as its session's file in `dir`, dated by the session's previous snapshot (`datedSnapshot`), folds it
 * into the folder's week and five-hour summaries and prunes the folder's old snapshots. A failed write throws; a failed
 * fold or prune is told under `who` (the command's name, as `teamrig statusline`), never stopping the rest. Returns the
 * snapshot as saved.
 */
export async function storeSnapshot(saving, dir, snapshot, who) {
    const path = join(dir, `${snapshot.sessionId}.json`);
    const previous = await saving.files.read(path);
    const dated = datedSnapshot(snapshot, previous === undefined ? undefined : parseSnapshot(previous));
    await saving.files.write(path, formatSnapshot(dated));
    await foldQuietly(saving, dir, dated, who);
    await pruneQuietly(saving, dir, who);
    return dated;
}
/** Folds the saved snapshot into the folder's summaries; a failure is told, never stopping the other fold. */
async function foldQuietly(saving, dir, snapshot, who) {
    try {
        await foldIntoWeekSummary(saving.files, dir, snapshot, saving.now());
    }
    catch (error) {
        saving.warn(`${who}: the week summary was not updated: ${errorMessage(error)}`);
    }
    try {
        await foldIntoFiveHourSummary(saving.files, dir, snapshot);
    }
    catch (error) {
        saving.warn(`${who}: the five-hour summary was not updated: ${errorMessage(error)}`);
    }
}
/** Prunes the folder's old snapshots and left temporaries (`pruneSnapshots`); a failure is told. */
async function pruneQuietly(saving, dir, who) {
    try {
        await pruneSnapshots(saving.files, dir, saving.now());
    }
    catch (error) {
        saving.warn(`${who}: old snapshots were not pruned: ${errorMessage(error)}`);
    }
}
