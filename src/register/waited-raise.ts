import type { Task } from './fold.ts';
import { ACTIVE_STATUSES, BLOCKER_PRIORITY_ID, priorityText } from './model.ts';
import type { WaitReason } from './waits.ts';

/** The least urgent priority a review or approval ask that another session's task waits on keeps: p1, which wakes its owner (T6896). */
export const REVIEW_ASK_FLOOR = 1;

/** One task a wait raises: its id, the priority it rises to, and the note that says why. */
export interface WaitedRaise {
  readonly id: string;
  readonly priority: number;
  readonly note: string;
}

/** The waiting task, and who answers its owner's approvals (`waitAnswerersOf`): its leaders and the security reviewer. */
export interface Waiter extends Pick<Task, 'id' | 'owner' | 'priority'> {
  readonly reviewers: readonly string[];
}

/**
 * The tasks `waiter` waits on that must rise, once it waits on `waits`: each active task of this register a `task`
 * wait names, owned by another session, less urgent than its target. A review or approval ask, a task owned by one of
 * the waiter's reviewers, targets p1, or the waiter's priority when that is more urgent: it holds a merge, so it must
 * wake its owner (T6896). Any other task targets only the waiter's priority, so a p3 waiting on a p3 raises nothing
 * and plan order is not inflated. A session's wait on its own task orders its own work, as in `waitedOnByOthers`, and
 * a blocker's level is never handed on: a blocker cannot wait on a task (policy.ts), and p0 is the most a raise gives.
 */
export function waitedRaises(waiter: Waiter, waits: readonly WaitReason[], tasks: ReadonlyMap<string, Task>): WaitedRaise[] {
  const own = Math.max(0, waiter.priority === BLOCKER_PRIORITY_ID ? 0 : waiter.priority);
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
    const review = waiter.reviewers.includes(waited.owner);
    const target = review ? Math.min(REVIEW_ASK_FLOOR, own) : own;
    if (waited.priority === BLOCKER_PRIORITY_ID || waited.priority <= target) {
      continue;
    }
    const what = review ? 'its review or approval' : 'it';
    raises.push({ id: waited.id, priority: target, note: `Raised to ${priorityText(target)}: ${waiter.id} (${waiter.owner}, ${priorityText(waiter.priority)}) waits on ${what}.` });
  }
  return raises;
}
