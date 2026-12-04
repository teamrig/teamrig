import { similarIssues } from "../issues/similar.js";
import { ACTIVE_STATUSES } from "./model.js";
/**
 * The active tasks of `tasks` scoring at least `threshold` against `target`, best first, at most SIMILAR_TOP, the
 * target's own id left out (the register read after the write holds it). Each match's ref is the task id.
 */
export function similarTasks(target, tasks, threshold) {
    const corpus = [];
    for (const task of tasks) {
        if (ACTIVE_STATUSES.includes(task.status)) {
            corpus.push({ ref: task.id, title: task.title, body: task.description ?? '' });
        }
    }
    return similarIssues({ ref: target.id, title: target.title, body: target.description ?? '' }, corpus, threshold);
}
