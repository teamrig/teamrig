import type { Task } from '../register/fold.ts';
import { ISSUE_REF_PREFIX } from '../register/model.ts';
import { isActive } from '../register/stats.ts';
import { parseIssueTarget } from './host.ts';

/** The active tasks holding an issue, by its repository in lowercase, the repository holding most first. */
export function issueTasksByRepo(tasks: readonly Task[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    const target = isActive(task.status) && task.ref?.startsWith(ISSUE_REF_PREFIX) === true ? parseIssueTarget(task.ref.slice(ISSUE_REF_PREFIX.length)) : undefined;
    if (target !== undefined) {
      const repo = target.repo.toLowerCase();
      counts.set(repo, (counts.get(repo) ?? 0) + 1);
    }
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}
