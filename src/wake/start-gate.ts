import type { Task } from '../register/fold.ts';
import type { SlicedGoal } from '../register/focus.ts';
import type { WaitContext } from '../register/waits.ts';
import { wipHold, type WipFocus } from '../register/wip.ts';

/**
 * What a start of a session's own task is judged by under the WIP rule (register/wip.ts), read once for every task a
 * wake or a push weighs: a wake that names work the rule refuses at its start sends the session to a refusal, or to
 * looping on the next wake (T2822, T6534).
 */
export interface StartGate {
  readonly focus: WipFocus;
  readonly ownerSource: string;
  /** The classes past their share of the week (cli/class-share.ts). */
  readonly spentClasses: ReadonlySet<string>;
  /** The goal records a prep marker is judged against; undefined when no task carries one, so none were read. */
  readonly goals: ReadonlyMap<string, SlicedGoal> | undefined;
}

/**
 * True when the WIP rule lets `task` start now, as `set --status in-progress` judges it. `budgetExempt` holds the
 * tasks no budget hold keeps waiting (`budgetExemptTasks`): a waited-on answer (T6455), an exempted task or an outside
 * pull request's work (T7170) starts past its class's spent share.
 */
export function startsNow(task: Task, tasks: ReadonlyMap<string, Task>, context: WaitContext, gate: StartGate, budgetExempt: ReadonlySet<string>): boolean {
  const { focus, ownerSource, spentClasses, goals } = gate;
  return wipHold({ task, status: 'in-progress', spentClasses, budgetExempt, ...(goals === undefined ? {} : { goals }) }, tasks.values(), context, focus, ownerSource) === undefined;
}
