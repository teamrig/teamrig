import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import type { Task } from '../register/fold.ts';
import type { StartGate } from '../wake/start-gate.ts';
import { readSpentClasses } from './class-share.ts';
import type { CliRuntime } from './runtime.ts';
import type { StoredWeekPaths } from './stored-week.ts';
import { KitTreeGoals } from './tree-goals.ts';

const NONE_SPENT: ReadonlySet<string> = new Set();

/**
 * The WIP rule's start gate as a start reads it (cli/commands/register.ts): the classes past their share of the week,
 * read only while the rule is on, and the tree's goal records, read only when a task carries a prep marker.
 */
export async function readStartGate(
  runtime: CliRuntime,
  paths: StoredWeekPaths & Pick<TeamPaths, 'goals'>,
  config: Pick<KitConfig, 'team' | 'register' | 'sessions' | 'budget' | 'priorities'>,
  tasks: ReadonlyMap<string, Task>,
  now: number,
): Promise<StartGate> {
  const on = config.priorities.startHold.mode !== 'off';
  const spentClasses = on ? await readSpentClasses(runtime, paths, config, tasks.values(), now) : NONE_SPENT;
  const prepared = on && [...tasks.values()].some((task) => task.prepares !== null);
  const goals = prepared ? await new KitTreeGoals(runtime, paths, config).sliced() : undefined;
  return { focus: config.priorities, ownerSource: config.register.ownerSource, spentClasses, goals };
}
