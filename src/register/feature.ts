// A feature (design #2253 piece B1, T5201): a task at the `feature` level is the whole its parts make, and its parts
// are the tasks it is planned after (`after`). It is no work of its own, so nothing offers it as work to start and no
// check reads its time as the worker's; it is ready to close once every part is finished.
import type { Task } from './fold.ts';
import { ACTIVE_STATUSES } from './model.ts';
import { unfinishedAfter, type WaitContext } from './waits.ts';

/** True when the task is a feature rather than work of its own. */
export function isFeature(task: Pick<Task, 'level'>): boolean {
  return task.level === 'feature';
}

/**
 * True when `task` is an active feature with at least one part and every part done or dropped: its owner closes it.
 * A feature with no part yet has nothing finished, so it is not ready.
 */
export function isFeatureDoneReady(task: Task, context: WaitContext): boolean {
  return isFeature(task) && ACTIVE_STATUSES.includes(task.status) && task.after.length > 0 && unfinishedAfter(task.after, context).length === 0;
}

/** A listed row: its task and the team whose register holds it, undefined for the caller's own. */
export interface FeatureRow {
  readonly task: Task;
  readonly team: string | undefined;
}

/** A row and how deep it sits under the features listed with it: 0 for a row no listed feature holds. */
export interface GroupedRow<R extends FeatureRow> {
  readonly row: R;
  readonly depth: number;
}

function rowKey(team: string | undefined, id: string): string {
  return `${team ?? ''}/${id}`;
}

/**
 * `rows` with each listed feature's listed parts moved right under it, one level deeper, in the order `rows` gives
 * them; a feature that is itself a part nests with its own parts. A part of several listed features sits under the
 * first. A part is only ever in its feature's register, so a row of another team is never a part. Rows in a loop of
 * features, which an older teamrig could write, follow the rest at the top level.
 */
export function groupUnderFeatures<R extends FeatureRow>(rows: readonly R[]): GroupedRow<R>[] {
  const listed = new Set(rows.map((row) => rowKey(row.team, row.task.id)));
  const featureOf = new Map<string, string>();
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
  const partsOf = new Map<string, R[]>();
  for (const row of rows) {
    const feature = featureOf.get(rowKey(row.team, row.task.id));
    if (feature !== undefined) {
      partsOf.set(feature, [...(partsOf.get(feature) ?? []), row]);
    }
  }
  const emitted = new Set<string>();
  const emit = (row: R, depth: number): GroupedRow<R>[] => {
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
