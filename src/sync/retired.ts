import type { HostIssue } from '../issues/issue.ts';
import type { Task } from '../register/fold.ts';
import type { ImportSource } from '../register/model.ts';
import type { ImportRules, ImportTracker } from './map.ts';
import { importedTasks, linkedRefs, planSync } from './plan.ts';

/** What a sync matches one place's issues against (planSync): the import's tasks by ref, and the refs the rest hold. */
export interface SyncHolders {
  readonly imported: ReadonlyMap<string, Task>;
  readonly linked: ReadonlySet<string>;
}

/** Every task the register ever held, the costly read of its archived segments (register.history). */
export type HistoryTasks = () => Promise<readonly Task[]>;

/** `read`, run at most once however many places of a sync ask for it. */
export function historyOnce(read: () => Promise<Iterable<Task>>): HistoryTasks {
  let tasks: Promise<readonly Task[]> | undefined;
  return () => {
    tasks ??= read().then((all) => [...all]);
    return tasks;
  };
}

/**
 * The holders a sync plans one place with. A compaction retires a task done or dropped long ago from the working set
 * (compaction.ts), while its issue may still be open on the tracker: matched on the working set alone, that issue reads
 * as one with no task, and the sync adds it again. So each ref the working set's plan would add is looked up in the
 * history, which is read only then: a sync adding nothing reads the working set alone. A ref a retired task holds is
 * held as a linked ref is, nothing written for it: a retired task cannot be changed (only the working set's can), and
 * a new task would duplicate the one the team finished.
 */
export async function syncHolders(issues: readonly HostIssue[], working: readonly Task[], source: ImportSource, rules: ImportRules, tracker: ImportTracker, history: HistoryTasks): Promise<SyncHolders> {
  const imported = importedTasks(working, source);
  const linked = linkedRefs(working);
  const adds = planSync(issues, imported, rules, tracker, linked).steps.flatMap((step) => (step.kind === 'add' ? [step.ref] : []));
  if (adds.length === 0) {
    return { imported, linked };
  }
  const ever = await history();
  const everImported = importedTasks(ever, source);
  const everLinked = linkedRefs(ever);
  for (const ref of adds) {
    if (everImported.has(ref) || everLinked.has(ref)) {
      linked.add(ref);
    }
  }
  return { imported, linked };
}
