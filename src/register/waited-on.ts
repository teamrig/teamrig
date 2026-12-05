import type { Task } from './fold.ts';
import type { TasksElsewhere } from './tree.ts';

function isActive(task: Task): boolean {
  return task.status !== 'done' && task.status !== 'dropped';
}

/**
 * The ids an active task waits on (a `task` wait) when the waiting task's owner is not the named task's: work one
 * session holds up for another. A session's wait on its own task names its own order, not someone else's need. The
 * waiting task may sit in the register or in another register of the team tree (`elsewhere`).
 */
export function waitedOnByOthers(tasks: ReadonlyMap<string, Task>, elsewhere: TasksElsewhere): ReadonlySet<string> {
  const ownerOf = (id: string): string | undefined => tasks.get(id)?.owner ?? elsewhere.get(id)?.task.owner;
  const waited = new Set<string>();
  const waiters = [...tasks.values(), ...[...elsewhere.values()].map((other) => other.task)];
  for (const waiter of waiters.filter(isActive)) {
    for (const reason of waiter.waits) {
      if (reason.kind === 'task' && ownerOf(reason.id) !== waiter.owner) {
        waited.add(reason.id);
      }
    }
  }
  return waited;
}
