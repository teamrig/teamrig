import { activeRush } from '../budget/burst-record.ts';
import { BurstLog } from '../budget/burst-log.ts';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import type { Task } from '../register/fold.ts';
import { WakeAsks } from './asks.ts';

/**
 * Routed work wakes at once in a rush (T2839, design T2810 3b): a line that hands a session goal work of its team's
 * rush, or asks it to answer a wait such work stands on, also gets a wake ask, as `inbox add --wake now` would post, so
 * the work never waits for its receiver to look. Wake only: the receiver gains no task, priority or right.
 */

/** The files of the team whose task it is, and where it keeps its bursts: its rush decides. */
export interface RushTeam {
  readonly files: Files;
  readonly bursts: string;
}

/** Where the receiver's team keeps its wake asks; a team with wakes off gets none. */
export interface WakeTarget {
  readonly wakeAsks: string;
  readonly wakeEnabled: boolean;
}

/** One routed line: to whom, from whom, its text, and when. */
export interface RoutedLine {
  readonly to: string;
  readonly from: string;
  readonly text: string;
  readonly at: number;
}

export type RushWake =
  | { readonly kind: 'none' }
  | { readonly kind: 'woken'; readonly goal: string }
  | { readonly kind: 'failed'; readonly goal: string; readonly error: string };

/** The goal of the rush in force whose work the task is, if any. Pure. */
export function rushGoalOf(goal: string | undefined, task: Pick<Task, 'goals'>): string | undefined {
  return goal !== undefined && task.goals.includes(goal) ? goal : undefined;
}

/**
 * Posts the wake ask for a routed line when the task is goal work of its team's rush in force. A line on other work,
 * no rush, or a receiver's team with wakes off posts nothing; an ask that cannot be posted is returned, never thrown,
 * since its line is posted already.
 */
export async function wakeForRush(team: RushTeam, target: WakeTarget, task: Pick<Task, 'goals'>, line: RoutedLine): Promise<RushWake> {
  if (!target.wakeEnabled) {
    return { kind: 'none' };
  }
  const rush = activeRush((await new BurstLog(team.files, team.bursts).read()).records, line.at, undefined);
  const goal = rushGoalOf(rush?.goal, task);
  if (goal === undefined) {
    return { kind: 'none' };
  }
  try {
    await new WakeAsks(team.files, target.wakeAsks).post(line.to, { from: line.from, text: line.text, at: line.at });
  } catch (error) {
    return { kind: 'failed', goal, error: errorMessage(error) };
  }
  return { kind: 'woken', goal };
}

/** The stderr line a rush wake prints for `shown`, the receiver as the setter names it; undefined when none. */
export function rushWakeNote(wake: RushWake, shown: string, id: string): string | undefined {
  switch (wake.kind) {
    case 'none':
      return undefined;
    case 'woken':
      return `NOTE ${shown} is woken at once for ${id}: rush on ${wake.goal}`;
    case 'failed':
      return `WARN ${shown}'s wake for ${id} (rush on ${wake.goal}) could not be asked (${wake.error}): its line is posted; wake it with --wake now`;
  }
}
