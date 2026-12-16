import type { Task } from './fold.ts';
import { IMPORT_SOURCES } from './model.ts';
import { needsOf, type TasksElsewhere } from './tree.ts';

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

/**
 * The ids of the active exempted work: a task exempted from budget, by a leader's `update --exempt` (T4948) or by the
 * import on an outside contributor's pull request (sync/pull-news.ts, T7170); one holding an exempted task's tracker
 * ref, as a review of that same pull request does; and every task an exempted one needs first ({@link needsOf},
 * followed down), as the pull request's merge task is planned after its review. The tasks may sit in the register or
 * in another register of the team tree (`elsewhere`). Such work also opens a tab teamrig did not close
 * (sessions/idle.ts awayVerdict, T7188).
 */
export function exemptedWork(tasks: ReadonlyMap<string, Task>, elsewhere: TasksElsewhere): ReadonlySet<string> {
  const active = [...tasks.values(), ...[...elsewhere.values()].map((other) => other.task)].filter(isActive);
  const byId = new Map(active.map((task) => [task.id, task]));
  const trackerRefs = new Set(active.flatMap((task) => (task.exempt !== null && task.ref !== null && isTrackerRef(task.ref) ? [task.ref] : [])));
  const pending = active.filter((task) => task.exempt !== null || (task.ref !== null && trackerRefs.has(task.ref))).map((task) => task.id);
  const reached = new Set<string>();
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    const task = byId.get(id);
    if (task === undefined || reached.has(id)) {
      continue;
    }
    reached.add(id);
    pending.push(...needsOf(task));
  }
  return reached;
}

/**
 * The ids of the active tasks no budget hold keeps waiting (core rule 8): neither the class share's start hold
 * (wip.ts) nor a rest's priority cut (wake/exempt.ts). That is a task another session waits on
 * ({@link waitedOnByOthers}, T6455), and the exempted work ({@link exemptedWork}).
 */
export function budgetExemptTasks(tasks: ReadonlyMap<string, Task>, elsewhere: TasksElsewhere): ReadonlySet<string> {
  return new Set([...waitedOnByOthers(tasks, elsewhere), ...exemptedWork(tasks, elsewhere)]);
}

/** True for a tracker issue's ref (`gh:owner/repo#12`, `jira:KEY-3`), which names one ask; a plain ref such as a parent task id is shared by unrelated work. */
function isTrackerRef(ref: string): boolean {
  return Object.values(IMPORT_SOURCES).some((prefix) => ref.startsWith(prefix));
}
