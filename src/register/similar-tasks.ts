import { similarIssues, type SimilarDoc, type SimilarMatch } from '../issues/similar.ts';
import type { Task } from './fold.ts';
import { ACTIVE_STATUSES } from './model.ts';

/**
 * The active tasks most like a task being added (T4601), so `teamrig add` can name a likely duplicate before a second
 * session starts the same work. It reuses the issue scorer (issues/similar.ts: TF-IDF over title and body start,
 * cosine), with the task id as each document's ref; done and dropped tasks are left out, as only open work can be
 * duplicated.
 */

/**
 * The task being added, as the scorer reads it: its id once written ('' before, as on a dry run), its title and its
 * description, if any.
 */
export interface NewTaskText {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
}

/**
 * The active tasks of `tasks` scoring at least `threshold` against `target`, best first, at most SIMILAR_TOP, the
 * target's own id left out (the register read after the write holds it). Each match's ref is the task id.
 */
export function similarTasks(target: NewTaskText, tasks: Iterable<Task>, threshold: number): readonly SimilarMatch[] {
  const corpus: SimilarDoc[] = [];
  for (const task of tasks) {
    if (ACTIVE_STATUSES.includes(task.status)) {
      corpus.push({ ref: task.id, title: task.title, body: task.description ?? '' });
    }
  }
  return similarIssues({ ref: target.id, title: target.title, body: target.description ?? '' }, corpus, threshold);
}
