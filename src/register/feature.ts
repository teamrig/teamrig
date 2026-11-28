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
