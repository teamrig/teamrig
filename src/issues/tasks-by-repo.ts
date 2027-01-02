import type { Task } from '../register/fold.ts';
import { isActive } from '../register/stats.ts';
import { parseRef } from './ref.ts';

/** The active tasks holding an issue, by its repository in lowercase, the repository holding most first. */
export function issueTasksByRepo(tasks: readonly Task[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    const target = isActive(task.status) ? parseRef(task.ref) : undefined;
    if (target !== undefined) {
      counts.set(target.repo, (counts.get(target.repo) ?? 0) + 1);
    }
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}
