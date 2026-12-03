// What the overlay's task view shows (docs/design/overlay.md, T6118): one session's active tasks in the sections
// teamrig-pane shows, read from the register the way the start note's live-task block reads it (hooks/live-tasks.ts),
// so the overlay and the note agree. No model call and no token: only the register's own fields.
import { priorityText, type TaskStatus } from '../register/model.ts';
import type { Task } from '../register/fold.ts';
import type { TaskTree } from '../register/tree.ts';
import { waitsText } from '../register/waits.ts';

/** One section of the view: its heading and a row per task, in plan order. */
export interface TaskViewSection {
  readonly heading: string;
  readonly rows: readonly string[];
}

/** The sections, in the order the view draws them, and the statuses each holds. */
const SECTIONS: readonly { readonly heading: string; readonly statuses: readonly TaskStatus[] }[] = [
  { heading: 'Working on', statuses: ['in-progress', 'verifying'] },
  { heading: 'Waiting', statuses: ['waiting'] },
  { heading: 'Up next', statuses: ['open'] },
];

/** `T12 p1 <title>`, a waiting task's reasons after it, so a narrow box cuts the reasons before the title. */
function rowOf(task: Task, tree: TaskTree): string {
  const row = `${task.id} ${priorityText(task.priority)} ${task.title}`;
  return task.status === 'waiting' && task.waits.length > 0 ? `${row} (waiting: ${waitsText(task.waits, tree.zone, tree.context)})` : row;
}

/** What the view reads: every task of one register read, the session whose tasks it shows, and the tree of that read. */
export interface TaskViewInput {
  readonly tasks: Iterable<Task>;
  readonly owner: string;
  readonly tree: TaskTree;
}

/**
 * The owner's active tasks that are not parked, as `Working on`, `Waiting` and `Up next`, each in plan order on
 * effective dues; every section is given, an empty one with no rows, so the view keeps its shape.
 */
export function taskViewSections({ tasks, owner, tree }: TaskViewInput): TaskViewSection[] {
  const own = [...tasks].filter((task) => task.owner === owner && !tree.isParked(task));
  return SECTIONS.map(({ heading, statuses }) => ({
    heading,
    rows: own
      .filter((task) => statuses.includes(task.status))
      .sort((a, b) => tree.byPlanOrder(a, b))
      .map((task) => rowOf(task, tree)),
  }));
}
