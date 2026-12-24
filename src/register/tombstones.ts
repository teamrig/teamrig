import { isRecord } from '../core/guards.ts';
import type { Task } from './fold.ts';
import { TASK_ID } from './model.ts';

/**
 * What the snapshot still says of a task a compaction retired (compaction.ts, T5806): how it finished, and its week.
 * With one for each retired task, a reader of the working set tells a wait on a task finished long ago from a wait on
 * an id nobody ever held, without the history. A task that moved to another team leaves none: that team's register
 * holds it, and leaves its tombstone when it retires there.
 */
export interface Tombstone {
  readonly id: string;
  readonly status: 'done' | 'dropped';
  readonly week: string | null;
}

/** A week tag as the log holds it: its first day. */
export const WEEK_TAG = /^\d{4}-\d{2}-\d{2}$/;

/** The tombstone of a task that retires; only a finished task may. */
export function tombstoneOf(task: Task): Tombstone {
  if (task.status !== 'done' && task.status !== 'dropped') {
    throw new Error(`${task.id} is ${task.status}: only a finished task leaves a tombstone`);
  }
  return { id: task.id, status: task.status, week: task.week };
}

/** True when both say the same of the same task. */
export function sameTombstone(a: Tombstone, b: Tombstone): boolean {
  return a.id === b.id && a.status === b.status && a.week === b.week;
}

function parseTombstone(value: unknown): Tombstone | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { id, status, week } = value;
  if (typeof id !== 'string' || !TASK_ID.test(id) || (status !== 'done' && status !== 'dropped')) {
    return undefined;
  }
  return week === null || (typeof week === 'string' && WEEK_TAG.test(week)) ? { id, status, week } : undefined;
}

/**
 * The tombstones of a snapshot header: null when it has none, as a teamrig before them wrote it, which leaves its
 * retired tasks unnamed; else the list, or what is wrong with it.
 */
export function parseTombstones(value: unknown): readonly Tombstone[] | null | string {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    return 'tombstones is not a list';
  }
  const items: readonly unknown[] = value;
  const byId = new Map<string, Tombstone>();
  for (const item of items) {
    const tombstone = parseTombstone(item);
    if (tombstone === undefined) {
      return `tombstone ${JSON.stringify(item)} is damaged`;
    }
    if (byId.has(tombstone.id)) {
      return `it holds ${tombstone.id}'s tombstone twice`;
    }
    byId.set(tombstone.id, tombstone);
  }
  return [...byId.values()];
}

/** Tombstones by id, as a reader looks one up. */
export function tombstonesById(tombstones: readonly Tombstone[]): ReadonlyMap<string, Tombstone> {
  return new Map(tombstones.map((tombstone) => [tombstone.id, tombstone]));
}
