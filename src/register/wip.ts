import type { PrioritiesConfig } from '../config/types.ts';
import { canMove } from './can-move.ts';
import type { Task } from './fold.ts';
import { classOf, prepStanding, type SlicedGoal } from './focus.ts';
import type { TaskStatus } from './model.ts';
import { bandOf } from './score.ts';
import type { WaitContext } from './waits.ts';

/**
 * The WIP rule (T2076): a session finishes what the team ranked first before it opens more. A start of anything but
 * Roadmap or Maintenance work is held while its owner holds Roadmap work that can move, or once its class has spent
 * its share of the week: under `priorities.allocationPolicy` `work-conserving` (#2769) only while its owner holds work of a
 * class under its share that can move, as a session with nothing else to do would idle on a plan for the week; under
 * `fixed` until the week resets. The share holds no task another session waits on (T6455). Any start is held past
 * `priorities.startHold.maxInProgress`, as work spread over many tasks finishes none of them.
 */

/** How many tasks a hold names before it counts the rest. */
const NAMED_TASKS = 3;

/** The way past a hold for work too small to reorder a list over, core rule 5's exemption. */
const ONE_COMMIT_WAY = 'or, for a one-commit fix, start it with --one-commit';

/**
 * The statuses a move into in-progress opens no new work from: a task already there moves nothing, and a verifying or
 * done one is a reopen, its owner fixing its own failed change as core rule 2 asks. A wait or a dropped task is not on
 * the list: work that never finished goes back behind what the owner's list says comes first.
 */
const NOT_A_START: readonly TaskStatus[] = ['in-progress', 'verifying', 'done'];

/** The part of the `priorities` config the rule reads. */
export type WipFocus = Pick<PrioritiesConfig, 'roadmapClass' | 'maintenanceClass' | 'defaultClass' | 'expedite' | 'startHold' | 'allocation' | 'allocationPolicy'>;

/** The status change the rule judges: the task as it stands, the status asked for, and whether `--one-commit` came with it. */
export interface WipStart {
  readonly task: Task;
  readonly status: TaskStatus;
  readonly oneCommit?: boolean;
  /** The classes that have spent their share of the week (budget/class-spend.ts); none given holds nothing for it. */
  readonly spentClasses?: ReadonlySet<string>;
  /**
   * The ids no budget hold keeps waiting (waited-on.ts budgetExemptTasks): an answer someone waits on (T6455), an
   * exempted task and an outside pull request's work (T7170) are never held for budget (core rule 8), so such a task
   * skips the class-share hold. None given: no task counts as exempt.
   */
  readonly budgetExempt?: ReadonlySet<string>;
  /**
   * The goal records of the team's tree, read for a prep marker (T2453): a task that prepares a ranked goal's open or
   * next slice skips the two class holds. None given: no marker counts, and the task is held as any other.
   */
  readonly goals?: ReadonlyMap<string, SlicedGoal>;
}

/** Work its owner can take up now, of any class: open or in progress, with nothing holding it back. */
function movesNow(task: Task, context: WaitContext): boolean {
  return (task.status === 'open' || task.status === 'in-progress') && canMove(task, context);
}

/** An owner's order and an expedite outrank any rule of thumb about what to do first. */
function isExempt(task: Task, workClass: string, focus: WipFocus, ownerSource: string): boolean {
  const ownerSourced = task.source === ownerSource;
  return ownerSourced || bandOf({ workClass, critical: task.critical, priority: task.priority, ownerSourced }, focus) === 0;
}

/** `T1, T2, T3 and 2 more`, each task as `name` gives it. */
function namedIds(tasks: readonly Task[], name: (task: Task) => string = (task) => task.id): string {
  const named = tasks.slice(0, NAMED_TASKS).map(name);
  return tasks.length > NAMED_TASKS ? `${named.join(', ')} and ${tasks.length - NAMED_TASKS} more` : named.join(', ');
}

/**
 * The owner's work that holds a start of a class past its share under `work-conserving` (#2769): tasks that can move
 * now, of a class the allocation gives a share it has not spent yet. A class at 0 has spent its share from the week's
 * start and a class the allocation leaves out has no share, so neither holds another class's start.
 */
function underShare(others: readonly Task[], spentClasses: ReadonlySet<string>, context: WaitContext, focus: WipFocus): Task[] {
  return others.filter((held) => {
    const heldClass = classOf(held, focus);
    return Object.hasOwn(focus.allocation, heldClass) && !spentClasses.has(heldClass) && movesNow(held, context);
  });
}

/**
 * Why a start of `workClass`, which has spent its share of the week, is held; undefined when the policy lets it start.
 * A class allocated 0 is held all week under either policy: 0 means never, so it borrows no share.
 */
function spentHold(task: Task, workClass: string, others: readonly Task[], spentClasses: ReadonlySet<string>, context: WaitContext, focus: WipFocus): string | undefined {
  if (focus.allocationPolicy === 'fixed' || focus.allocation[workClass] === 0) {
    return `${task.id} is ${workClass} work and ${workClass} has spent its share of the week [priorities.allocation]: it waits for the week's reset, ${ONE_COMMIT_WAY}`;
  }
  const first = underShare(others, spentClasses, context, focus);
  return first.length === 0
    ? undefined
    : `${task.id} is ${workClass} work and ${workClass} has spent its share of the week, and ${task.owner} holds work under its class's share that can move: ${namedIds(first, (held) => `${held.id} (${classOf(held, focus)})`)}; work that first [priorities.allocationPolicy], ${ONE_COMMIT_WAY}`;
}

/**
 * Why a move into in-progress may not happen now, for the refusal or the warning; undefined when nothing holds it.
 * The cap limits new starts, never the finishing of started work, so NOT_A_START passes every hold; only a task's
 * owner sets its status, so a reopen here is always the session's own. `--one-commit` is the way past for a small fix.
 * Near-term prep (a design, study or prep plan for a ranked goal's open or next slice) runs now, ahead of its turn
 * (T2453), so it skips the class holds; it still counts against the cap, as it is started work like any other.
 * A budget-exempt task skips only the class-share hold: that hold is budget, the others are order and focus.
 */
export function wipHold({ task, status, oneCommit, spentClasses, budgetExempt, goals }: WipStart, tasks: Iterable<Task>, context: WaitContext, focus: WipFocus, ownerSource: string): string | undefined {
  const workClass = classOf(task, focus);
  if (focus.startHold.mode === 'off' || status !== 'in-progress' || NOT_A_START.includes(task.status) || oneCommit === true || isExempt(task, workClass, focus, ownerSource)) {
    return undefined;
  }
  const others = [...tasks].filter((held) => held.owner === task.owner && held.id !== task.id);
  const nearPrep = goals !== undefined && prepStanding(task, goals) === 'near';
  if (!nearPrep && workClass !== focus.roadmapClass && workClass !== focus.maintenanceClass) {
    const shareHolds = spentClasses !== undefined && spentClasses.has(workClass) && budgetExempt?.has(task.id) !== true;
    const spent = shareHolds ? spentHold(task, workClass, others, spentClasses, context, focus) : undefined;
    if (spent !== undefined) {
      return spent;
    }
    const first = others.filter((held) => classOf(held, focus) === focus.roadmapClass && movesNow(held, context));
    if (first.length > 0) {
      return `${task.id} is ${workClass} work and ${task.owner} holds ${focus.roadmapClass} work that can move: ${namedIds(first)}; work that first [priorities.startHold], ${ONE_COMMIT_WAY}`;
    }
  }
  const started = others.filter((held) => held.status === 'in-progress');
  const max = focus.startHold.maxInProgress;
  return started.length < max
    ? undefined
    : `${task.owner} already has ${started.length} tasks in progress, at the limit of ${max} [priorities.startHold.maxInProgress]: finish ${namedIds(started)} or put one back (--status open) before ${task.id}, ${ONE_COMMIT_WAY}`;
}
