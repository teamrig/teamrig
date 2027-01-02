import type { Task } from '../register/fold.ts';
import type { TaskStatus } from '../register/model.ts';
import type { StepKind } from './process-request.ts';

/**
 * Whether a queued step may join the host lock's line yet: the tasks it must follow (T3461) have landed, so a merge
 * planned after another one never runs first, and is not queued again by hand once the first one lands.
 */

/** What the wait reads of a followed task: its owner, its status, when that was set, and the tasks it follows in turn. */
export type FollowedTask = Pick<Task, 'id' | 'owner' | 'status' | 'statusAt' | 'after'>;

/** A followed task not landed yet, as the step's waiting line names it. */
export interface PendingFollow {
  readonly id: string;
  readonly status: TaskStatus;
  /** The session whose task it is, who alone can land it. */
  readonly owner: string;
}

export type FollowReadiness =
  | { readonly kind: 'go' }
  | { readonly kind: 'refuse'; readonly reason: string }
  | { readonly kind: 'wait'; readonly reason: string; readonly pending: readonly PendingFollow[] };

export interface FollowLook {
  /** The step's own task, so a cycle of after-links through it is caught; undefined for a step with none. */
  readonly own: string | undefined;
  /** The tasks it must follow. */
  readonly follows: readonly string[];
  /** The team's task by id, a moved id read as its new one; undefined for an id the team does not hold. */
  readonly task: (id: string) => FollowedTask | undefined;
  /** When a merge of the task last ended merged, as an ISO time; undefined when none did. */
  readonly mergedAt: (id: string) => string | undefined;
  /** The team's name, for the refusal of an id it does not hold. */
  readonly team: string;
}

/** A shipped change is verifying until its proof exists, and the merge flow sets it so only after the merge. */
const LANDED_STATUSES: ReadonlySet<TaskStatus> = new Set(['verifying', 'done']);

/** The steps that wait on their own task's after-links unless told otherwise: those that move a main branch. */
const LINKED_KINDS: ReadonlySet<StepKind> = new Set(['merge', 'ship']);

/**
 * Whether a task has landed: verifying or done, or merged since its status last changed. A merge counts only from
 * then on, so a task shipped in parts, set back to work after its first part merged, waits for the next part's merge.
 */
export function isLanded(task: FollowedTask, mergedAt: string | undefined): boolean {
  return LANDED_STATUSES.has(task.status) || (mergedAt !== undefined && Date.parse(mergedAt) >= Date.parse(task.statusAt));
}

/**
 * The tasks a step follows when `--after` names none: a merge or ship step follows its own task's after-links while
 * `delivery.queue.waitOnAfter` is on; any other step follows none.
 */
export function defaultFollows(kind: StepKind, task: Pick<FollowedTask, 'after'> | undefined, waitOnAfter: boolean): readonly string[] {
  return waitOnAfter && LINKED_KINDS.has(kind) && task !== undefined ? task.after : [];
}

/**
 * A cycle of after-links reachable from the step through tasks not landed, as the ids along it, the first repeated
 * last; undefined when there is none. Such a cycle never ends by itself: each task in it waits on the next.
 */
function cycleOf(look: FollowLook, follows: readonly string[]): readonly string[] | undefined {
  const start = look.own ?? '';
  const done = new Set<string>();
  const path: string[] = [];
  const nextOf = (id: string): readonly string[] => {
    if (id === start) {
      return follows;
    }
    const task = look.task(id);
    return task === undefined || task.status === 'dropped' || isLanded(task, look.mergedAt(id)) ? [] : task.after;
  };
  const visit = (id: string): readonly string[] | undefined => {
    const at = path.indexOf(id);
    if (at >= 0) {
      return [...path.slice(at), id];
    }
    if (done.has(id)) {
      return undefined;
    }
    path.push(id);
    for (const next of nextOf(id)) {
      const cycle = visit(look.task(next)?.id ?? next);
      if (cycle !== undefined) {
        return cycle;
      }
    }
    path.pop();
    done.add(id);
    return undefined;
  };
  return visit(start);
}

/**
 * Whether the step may join the line: `go` once every task it follows has landed; `wait` while one has not, naming
 * each with its status; `refuse` for an id the team does not hold (never read as landed, so a typo cannot start the
 * step early), a followed task that was dropped, or a cycle of after-links, which no wait would end.
 */
export function followReadiness(look: FollowLook): FollowReadiness {
  const follows = [...new Set(look.follows)].filter((id) => id !== look.own);
  const tasks: FollowedTask[] = [];
  for (const id of follows) {
    const task = look.task(id);
    if (task === undefined) {
      return { kind: 'refuse', reason: `${id} is no task of team ${look.team}` };
    }
    if (task.status === 'dropped') {
      return { kind: 'refuse', reason: `${task.id} was dropped` };
    }
    tasks.push(task);
  }
  const cycle = cycleOf(look, tasks.map((task) => task.id));
  if (cycle !== undefined) {
    return { kind: 'refuse', reason: `its after-links run in a cycle (${cycle.join(' after ')}), so no task in it lands first: drop one of them` };
  }
  const pending = tasks.filter((task) => !isLanded(task, look.mergedAt(task.id))).map(({ id, status, owner }) => ({ id, status, owner }));
  if (pending.length === 0) {
    return { kind: 'go' };
  }
  return { kind: 'wait', reason: `waiting on ${pending.map(({ id, status }) => `${id} (${status})`).join(', ')} to land, not yet in line`, pending };
}
