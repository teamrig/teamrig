import { MS_PER_DAY, parseUtcDeadline } from '../core/time.ts';
import type { Task } from './fold.ts';
import { ACTIVE_STATUSES } from './model.ts';

/**
 * How much later than the latest due of the tasks a top task rests on, or its own old due, it may be dated without a
 * reason (T6721): a top task's date follows its blocker's, so a stale fallback date never stands in for it.
 */
export const TOP_DUE_SLACK_MS = MS_PER_DAY;

/** A task another rests on, with its due as stored and as a time. */
export interface DatedBlocker {
  readonly id: string;
  readonly due: string;
  readonly at: number;
}

/** The ids `task` rests on: those it is planned after (`after`, the list an update gives) and, while waiting, the tasks it waits on. */
export function blockerIds(task: Task, after: readonly string[]): readonly string[] {
  const waited = task.status === 'waiting' ? task.waits.flatMap((wait) => (wait.kind === 'task' ? [wait.id] : [])) : [];
  return [...new Set([...after, ...waited])];
}

/** The active tasks of `ids`, looked up in the team tree, with a due each. */
export function datedBlockers(ids: readonly string[], lookup: (id: string) => Task | undefined): readonly DatedBlocker[] {
  return ids.flatMap((id) => {
    const other = lookup(id);
    if (other === undefined || other.due === null || !ACTIVE_STATUSES.includes(other.status)) {
      return [];
    }
    const at = parseUtcDeadline(other.due)?.getTime();
    return at === undefined ? [] : [{ id, due: other.due, at }];
  });
}

/** The blocker due latest, which bounds a top task's date; undefined with none. */
export function latestBlocker(blockers: readonly DatedBlocker[]): DatedBlocker | undefined {
  return blockers.reduce<DatedBlocker | undefined>((found, blocker) => (found === undefined || blocker.at > found.at ? blocker : found), undefined);
}
