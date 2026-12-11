import type { Task } from './fold.ts';
import { ACTIVE_STATUSES, BLOCKER_PRIORITY_ID, priorityText } from './model.ts';
import type { WaitReason } from './waits.ts';

/** The least urgent priority a task another session's task waits on keeps: p1, which wakes its owner (T6896). */
export const WAITED_ON_FLOOR = 1;

/** One task a wait raises: its id, the priority it rises to, and the note that says why. */
export interface WaitedRaise {
  readonly id: string;
  readonly priority: number;
  readonly note: string;
}

/**
 * The tasks `waiter` waits on that must rise, once it waits on `waits`: each active task of this register a `task`
 * wait names, owned by another session, whose priority is less urgent than p1 or than the waiter's own when that is
 * more urgent. A review or approval that holds a merge is that merge's blocker, so it must wake its owner, and a p2
 * or p3 ask does not (T6896). A session's wait on its own task orders its own work, as in `waitedOnByOthers`, and a
 * blocker's level is never handed on: a blocker cannot wait on a task (policy.ts), and p0 is the most a raise gives.
 */
export function waitedRaises(waiter: Pick<Task, 'id' | 'owner' | 'priority'>, waits: readonly WaitReason[], tasks: ReadonlyMap<string, Task>): WaitedRaise[] {
  const target = Math.max(0, Math.min(WAITED_ON_FLOOR, waiter.priority === BLOCKER_PRIORITY_ID ? 0 : waiter.priority));
  const raises: WaitedRaise[] = [];
  const seen = new Set<string>();
  for (const reason of waits) {
    if (reason.kind !== 'task' || seen.has(reason.id)) {
      continue;
    }
    seen.add(reason.id);
    const waited = tasks.get(reason.id);
    if (waited === undefined || waited.owner === waiter.owner || !ACTIVE_STATUSES.includes(waited.status)) {
      continue;
    }
    if (waited.priority === BLOCKER_PRIORITY_ID || waited.priority <= target) {
      continue;
    }
    raises.push({ id: waited.id, priority: target, note: `Raised to ${priorityText(target)}: ${waiter.id} (${waiter.owner}, ${priorityText(waiter.priority)}) waits on it.` });
  }
  return raises;
}
