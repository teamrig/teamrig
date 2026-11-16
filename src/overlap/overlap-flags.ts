import type { AreaMap } from '../config/areas.ts';
import type { Flag } from '../register/check.ts';
import { taskNumber, type Task } from '../register/fold.ts';
import { overlapsOf, sharedText, type WorkFiles } from './overlap.ts';

/**
 * OVERLAP (T3190): two in-progress tasks whose branches change the same file, or files in the same area, with no order
 * agreed between them (neither plans after nor waits on the other): their changes will meet, so their owners agree
 * which goes first. One flag per pair, on the task that started later (the later status time, then the higher
 * number): its start met the other's work. Apart from checkTasks, as the CLI reads the branches (task-files.ts).
 */
export function overlapFlags(tasks: Iterable<Task>, filesOf: ReadonlyMap<string, readonly WorkFiles[]>, areas: AreaMap): Flag[] {
  const started = [...tasks].filter((task) => task.status === 'in-progress');
  return started.flatMap((task) =>
    overlapsOf(task, started, filesOf, areas)
      .filter((overlap) => startedAfter(task, overlap.task))
      .map((overlap) => ({
        kind: 'OVERLAP' as const,
        task,
        detail: `shares ${sharedText(overlap)} with ${overlap.task.id} (owner ${overlap.task.owner}), no order agreed: one sets --after on the other, or waits on it`,
      })),
  );
}

function startedAfter(a: Task, b: Task): boolean {
  return a.statusAt === b.statusAt ? taskNumber(a.id) > taskNumber(b.id) : a.statusAt > b.statusAt;
}
