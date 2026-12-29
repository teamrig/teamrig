import { JsonlEventLog } from '../register/store.ts';
import type { SessionScope } from './commands/hook-input.ts';
import type { CliRuntime } from './runtime.ts';

/** The ids of the tasks the scope's session has in progress. */
export async function tasksInProgress(runtime: CliRuntime, scope: SessionScope): Promise<readonly string[]> {
  const { state } = await new JsonlEventLog(runtime.files, scope.kit.paths.events).read();
  return [...state.tasks.values()].filter((task) => task.owner === scope.id && task.status === 'in-progress').map((task) => task.id);
}
