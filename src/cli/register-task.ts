import type { Files } from '../core/files.ts';
import type { Task } from '../register/fold.ts';
import { JsonlEventLog } from '../register/store.ts';

/**
 * A reader of one task from the register whose event log is at `events`. It reads the working set again at each call,
 * so a caller asking twice (a merge or deploy, before its wait and under the lock) sees the register as it stands
 * then; a task the working set left out (finished long ago, kept only in the archive) reads as undefined.
 */
export function registerTaskOf(files: Files, events: string): (id: string) => Promise<Task | undefined> {
  return async (id) => (await new JsonlEventLog(files, events).read()).state.tasks.get(id);
}
