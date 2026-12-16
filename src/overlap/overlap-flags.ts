import type { AreaMap } from '../config/areas.ts';
import type { Flag } from '../register/check.ts';
import type { Task } from '../register/fold.ts';
import { overlapsOf, sharedText, type WorkFiles } from './overlap.ts';

/**
 * OVERLAP (T3190): two in-progress tasks whose branches change the same file, or files in the same area, with no order
 * agreed between them (neither plans after nor waits on the other): their changes will meet, so their owners agree
 * which goes first. A flag on each task of the pair, naming the other: `teamrig start` shows a session only its own
 * tasks' flags, and either owner may set the order. Apart from checkTasks, as the CLI reads the branches
 * (task-files.ts).
 */
export function overlapFlags(tasks: Iterable<Task>, filesOf: ReadonlyMap<string, readonly WorkFiles[]>, areas: AreaMap): Flag[] {
  const started = [...tasks].filter((task) => task.status === 'in-progress');
  return started.flatMap((task) =>
    overlapsOf(task, started, filesOf, areas).map((overlap) => ({
      kind: 'OVERLAP' as const,
      task,
      detail: `shares ${sharedText(overlap)} with ${overlap.task.id} (owner ${overlap.task.owner}), no order agreed: one sets --after on the other, or waits on it`,
    })),
  );
}
