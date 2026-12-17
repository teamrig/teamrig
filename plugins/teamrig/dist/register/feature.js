import { ACTIVE_STATUSES, isFeature } from "./model.js";
import { unfinishedAfter } from "./waits.js";
/**
 * True when `task` is an active feature with at least one part and every part done or dropped: its owner closes it.
 * A feature with no part yet has nothing finished, so it is not ready.
 */
export function isFeatureDoneReady(task, context) {
    return isFeature(task) && ACTIVE_STATUSES.includes(task.status) && task.after.length > 0 && unfinishedAfter(task.after, context).length === 0;
}
function rowKey(team, id) {
    return `${team ?? ''}/${id}`;
}
/**
 * `rows` with each listed feature's listed parts moved right under it, one level deeper, in the order `rows` gives
 * them; a feature that is itself a part nests with its own parts. A part of several listed features sits under the
 * first. A part is only ever in its feature's register, so a row of another team is never a part. Rows in a loop of
 * features, which an older teamrig could write, follow the rest at the top level.
 */
export function groupUnderFeatures(rows) {
    const listed = new Set(rows.map((row) => rowKey(row.team, row.task.id)));
    const featureOf = new Map();
    for (const row of rows) {
        if (!isFeature(row.task)) {
            continue;
        }
        for (const part of row.task.after) {
            const key = rowKey(row.team, part);
            if (listed.has(key) && !featureOf.has(key) && key !== rowKey(row.team, row.task.id)) {
                featureOf.set(key, rowKey(row.team, row.task.id));
            }
        }
    }
    const partsOf = new Map();
    for (const row of rows) {
        const feature = featureOf.get(rowKey(row.team, row.task.id));
        if (feature !== undefined) {
            partsOf.set(feature, [...(partsOf.get(feature) ?? []), row]);
        }
    }
    const emitted = new Set();
    const emit = (row, depth) => {
        const key = rowKey(row.team, row.task.id);
        if (emitted.has(key)) {
            return [];
        }
        emitted.add(key);
        return [{ row, depth }, ...(partsOf.get(key) ?? []).flatMap((part) => emit(part, depth + 1))];
    };
    const top = rows.flatMap((row) => (featureOf.has(rowKey(row.team, row.task.id)) ? [] : emit(row, 0)));
    // A loop of features is reached from no top row: its rows follow, each with the parts it holds, so none is lost.
    return [...top, ...rows.flatMap((row) => emit(row, 0))];
}
