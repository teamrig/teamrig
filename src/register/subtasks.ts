import { isRecord, type JsonRecord } from '../core/guards.ts';

/**
 * A task's subtasks (T5202, design #2253 B2): the steps of one task, numbered inside it from 1 (`T5.2`), each open,
 * done or dropped. They are no tasks of their own: no owner, priority, status flow or issue; the task's owner keeps
 * them with `subtask add|done|drop|reopen`, and a commit subject ending `(T5.2)` may mark one done (T5204).
 */

/** What a subtask event does: add the next numbered step, or move one step to done, dropped or open again. */
export const SUBTASK_ACTIONS = ['add', 'done', 'drop', 'reopen'] as const;

export type SubtaskAction = (typeof SUBTASK_ACTIONS)[number];

export function isSubtaskAction(value: unknown): value is SubtaskAction {
  return SUBTASK_ACTIONS.some((action) => action === value);
}

/** Where a subtask stands. */
export const SUBTASK_STATUSES = ['open', 'done', 'dropped'] as const;

export type SubtaskStatus = (typeof SUBTASK_STATUSES)[number];

export function isSubtaskStatus(value: unknown): value is SubtaskStatus {
  return SUBTASK_STATUSES.some((status) => status === value);
}

/** The status each action leaves a subtask in. */
const STATUS_AFTER: Readonly<Record<SubtaskAction, SubtaskStatus>> = { add: 'open', done: 'done', drop: 'dropped', reopen: 'open' };

/** The statuses each action moves a subtask from; `add` makes a new one. */
const MOVES_FROM: Readonly<Record<Exclude<SubtaskAction, 'add'>, readonly SubtaskStatus[]>> = {
  done: ['open'],
  drop: ['open'],
  reopen: ['done', 'dropped'],
};

/** One step of a task, as the fold keeps it: its number, title, status, and the event that last set the status. */
export interface Subtask {
  /** Its number inside the task, from 1, never reused. */
  readonly n: number;
  readonly title: string;
  readonly status: SubtaskStatus;
  /** When the status was last set, and by whom. */
  readonly at: string;
  readonly by: string;
}

/** What a subtask event carries beyond the event base: the action, the step's number and, on `add` only, its title. */
export interface SubtaskChange {
  readonly action: SubtaskAction;
  readonly n: number;
  /** The step's title, written on `add` only. */
  readonly title?: string;
}

/**
 * A change as a caller asks for it: an add names only its title, since its number is the next one when the register
 * writes it under its lock; any other action names the step it moves.
 */
export type SubtaskRequest = { readonly action: 'add'; readonly title: string } | { readonly action: Exclude<SubtaskAction, 'add'>; readonly n: number };

/** The change `request` makes on `subtasks`: an add takes the next number. */
export function subtaskChangeOf(subtasks: readonly Subtask[], request: SubtaskRequest): SubtaskChange {
  return request.action === 'add' ? { action: 'add', n: nextSubtaskNumber(subtasks), title: request.title } : request;
}

/** A step as written after its task's id, `T5.2`: the task and the step's number. */
const SUBTASK_REF = /^(T[1-9]\d*)\.([1-9]\d*)$/;

/** The task and step `text` names, such as `T5.2`, or undefined when it names none. */
export function parseSubtaskRef(text: string): { readonly id: string; readonly n: number } | undefined {
  const match = SUBTASK_REF.exec(text);
  const [, id, n] = match ?? [];
  return id === undefined || n === undefined ? undefined : { id, n: Number(n) };
}

/** True for a subtask number: a whole number from 1. */
export function isSubtaskNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** Why `title` is no subtask title, or undefined: one non-blank line. */
export function subtaskTitleProblem(title: string): string | undefined {
  if (title.trim() === '') {
    return 'a subtask title is blank';
  }
  return /[\r\n]/.test(title) ? 'a subtask title is one line' : undefined;
}

/** The change a subtask event's record holds, or why it holds none. */
export function parseSubtaskChange(record: JsonRecord): SubtaskChange | string {
  const { action, n, title } = record;
  if (!isSubtaskAction(action)) {
    return `unknown subtask action ${JSON.stringify(action)}`;
  }
  if (!isSubtaskNumber(n)) {
    return `bad subtask number ${JSON.stringify(n)}`;
  }
  if (action !== 'add') {
    return title === undefined ? { action, n } : 'only a subtask add holds a title';
  }
  if (typeof title !== 'string') {
    return 'a subtask add holds no title';
  }
  const problem = subtaskTitleProblem(title);
  return problem === undefined ? { action, n, title } : problem;
}

/** The number the next `add` on `subtasks` takes: one past the highest, dropped ones too, so a number is never reused. */
export function nextSubtaskNumber(subtasks: readonly Subtask[]): number {
  return subtasks.reduce((max, subtask) => Math.max(max, subtask.n), 0) + 1;
}

/**
 * Why `change` cannot apply to `subtasks`, or undefined: an `add` must take the next number, any other action must name
 * a step whose status it moves from. The CLI asks this before it writes; the fold skips a change it refuses.
 */
export function subtaskChangeProblem(subtasks: readonly Subtask[], change: Pick<SubtaskChange, 'action' | 'n'>): string | undefined {
  if (change.action === 'add') {
    const next = nextSubtaskNumber(subtasks);
    return change.n === next ? undefined : `subtask ${change.n} is not the next number, ${next}`;
  }
  const current = subtasks.find((subtask) => subtask.n === change.n);
  if (current === undefined) {
    return `there is no subtask ${change.n}`;
  }
  return MOVES_FROM[change.action].includes(current.status) ? undefined : `subtask ${change.n} is ${current.status}`;
}

/**
 * `subtasks` after `change`, written at `at` by `by`; the same list when the change does not apply (a line written by
 * hand or by two writers at once), so the fold never fails on one.
 */
export function withSubtaskChange(subtasks: readonly Subtask[], change: SubtaskChange, at: string, by: string): readonly Subtask[] {
  if (subtaskChangeProblem(subtasks, change) !== undefined) {
    return subtasks;
  }
  const status = STATUS_AFTER[change.action];
  if (change.action === 'add') {
    return change.title === undefined ? subtasks : [...subtasks, { n: change.n, title: change.title, status, at, by }];
  }
  return subtasks.map((subtask) => (subtask.n === change.n ? { ...subtask, status, at, by } : subtask));
}

/** The subtasks still to do. */
export function openSubtasks(subtasks: readonly Subtask[]): readonly Subtask[] {
  return subtasks.filter((subtask) => subtask.status === 'open');
}

/** The subtask list a task line holds, or why it holds none. */
export function parseSubtasks(value: unknown): readonly Subtask[] | string {
  if (!Array.isArray(value)) {
    return 'subtasks is not a list';
  }
  const subtasks: Subtask[] = [];
  for (const item of value) {
    const subtask = isRecord(item) ? parseSubtask(item) : undefined;
    if (subtask === undefined) {
      return `bad subtask ${JSON.stringify(item)}`;
    }
    subtasks.push(subtask);
  }
  return subtasks;
}

function parseSubtask(record: JsonRecord): Subtask | undefined {
  const { n, title, status, at, by } = record;
  const valid = isSubtaskNumber(n) && typeof title === 'string' && isSubtaskStatus(status) && typeof at === 'string' && typeof by === 'string';
  return valid ? { n, title, status, at, by } : undefined;
}
