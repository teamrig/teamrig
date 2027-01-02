import { isRecord, numberField, stringField, type JsonRecord } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import { addUtcDays } from '../core/time.ts';
import type { Task } from './fold.ts';
import { isTaskStatus, type TaskStatus } from './model.ts';
import type { TrimKept } from './week-trim.ts';

/**
 * The week trim's record (T7480 design §6): each applied trim of a team day, so `trim undo` can put every moved task
 * back. One file per team day (the team's clock, never UTC: a day starting 04:00 IST would cross a UTC midnight), each
 * run of that day in it; a run is marked undone, never removed, so an undo cannot run twice.
 */

/**
 * Who applied a run: the lead by hand, the day start on its own (`budget.weekTrim auto`), an unanswered card's
 * default, or a sub-team's day start applying its part of the tree's trim from the root team's record (design §7).
 */
export const TRIM_MODES = ['apply', 'auto', 'default', 'part'] as const;
export type TrimMode = (typeof TRIM_MODES)[number];

export interface TrimRecordMove {
  readonly id: string;
  /** The week tag the task had before the trim, which an undo puts back. */
  readonly weekBefore: string;
  /** The tag the trim gave it: a task whose tag is no longer this was replanned by hand since, so an undo skips it. */
  readonly weekAfter: string;
}

/**
 * A move of a sub-team's part as the root team picked it: the status and priority the task had then, so the sub-team
 * moves it only while its own lead has not changed it since (started it, re-prioritised it).
 */
export interface TrimPartMove extends TrimRecordMove {
  readonly status: TaskStatus;
  readonly priority: number;
}

/** A sub-team's part of the tree's trim, written in the root team's record by the run the owner's card settled. */
export interface TrimPart {
  readonly team: string;
  /** What the split asked of the team, % of the weekly limit. */
  readonly quotaPct: number;
  readonly moves: readonly TrimPartMove[];
}

/** The root team's run a sub-team's `part` run applied: one run of the root's record, by its day and stamp. */
export interface TrimRunFrom {
  readonly team: string;
  readonly day: string;
  readonly stamp: string;
}

export interface TrimRun {
  /** When it was applied, ISO. */
  readonly stamp: string;
  readonly by: string;
  readonly mode: TrimMode;
  readonly forecastPct: number;
  readonly afterPct: number;
  readonly moves: readonly TrimRecordMove[];
  /** When it was undone, ISO; absent while it stands. */
  readonly undone?: string;
  /** The root team's run: each sub-team's part, which that team's own day start applies in its register. */
  readonly parts?: readonly TrimPart[];
  /** A `part` run's source: the root team's run whose part it applied, so a part is applied once. */
  readonly from?: TrimRunFrom;
}

export interface TrimRecord {
  /** The team day, `YYYY-MM-DD`: the file's name. */
  readonly day: string;
  readonly runs: readonly TrimRun[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RECORD_SUFFIX = '.json';

/** The file name of a team day's record. */
export function recordFileOf(day: string): string {
  return `${day}${RECORD_SUFFIX}`;
}

/** The team days with a record, newest first, from the record folder's entry names; other names are skipped. */
export function recordDaysOf(names: readonly string[]): string[] {
  const days = names.flatMap((name) => {
    const day = name.endsWith(RECORD_SUFFIX) ? name.slice(0, -RECORD_SUFFIX.length) : '';
    return DAY.test(day) ? [day] : [];
  });
  return days.sort().reverse();
}

/** The newest team day with a record, from the record folder's entry names; undefined with none. */
export function newestRecordDay(names: readonly string[]): string | undefined {
  return recordDaysOf(names)[0];
}

export function isTrimDay(text: string): boolean {
  return DAY.test(text);
}

/** The record a file holds; undefined when it is no record (a file a session could write is read as untrusted). */
export function parseTrimRecord(text: string): TrimRecord | undefined {
  const record = parseObject(text);
  const day = record === undefined ? undefined : stringField(record, 'day');
  const runs = record?.['runs'];
  if (day === undefined || !DAY.test(day) || !Array.isArray(runs)) {
    return undefined;
  }
  const parsed = runs.map(runOf);
  return parsed.every((run) => run !== undefined) ? { day, runs: parsed.filter((run) => run !== undefined) } : undefined;
}

function runOf(value: unknown): TrimRun | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const stamp = stringField(value, 'stamp');
  const by = stringField(value, 'by');
  const mode = TRIM_MODES.find((known) => known === stringField(value, 'mode'));
  const forecastPct = numberField(value, 'forecastPct');
  const afterPct = numberField(value, 'afterPct');
  const undone = stringField(value, 'undone');
  const moves = listOf(value['moves'], moveOf);
  const parts = value['parts'] === undefined ? [] : listOf(value['parts'], partOf);
  const from = value['from'] === undefined ? null : fromOf(value['from']);
  if (stamp === undefined || by === undefined || mode === undefined || forecastPct === undefined || afterPct === undefined || moves === undefined || parts === undefined || from === undefined) {
    return undefined;
  }
  return {
    stamp,
    by,
    mode,
    forecastPct,
    afterPct,
    moves,
    ...(undone === undefined ? {} : { undone }),
    ...(value['parts'] === undefined ? {} : { parts }),
    ...(from === null ? {} : { from }),
  };
}

/** Every item of `value` read by `read`; undefined when it is no list or any item is not read. */
function listOf<T>(value: unknown, read: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: T[] = [];
  for (const item of value) {
    const parsed = read(item);
    if (parsed === undefined) {
      return undefined;
    }
    items.push(parsed);
  }
  return items;
}

function partOf(value: unknown): TrimPart | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const team = stringField(value, 'team');
  const quotaPct = numberField(value, 'quotaPct');
  const moves = listOf(value['moves'], partMoveOf);
  return team === undefined || quotaPct === undefined || moves === undefined ? undefined : { team, quotaPct, moves };
}

function partMoveOf(value: unknown): TrimPartMove | undefined {
  const move = moveOf(value);
  if (move === undefined || !isRecord(value)) {
    return undefined;
  }
  const status = value['status'];
  const priority = numberField(value, 'priority');
  return isTaskStatus(status) && priority !== undefined ? { ...move, status, priority } : undefined;
}

function fromOf(value: unknown): TrimRunFrom | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const team = stringField(value, 'team');
  const day = stringField(value, 'day');
  const stamp = stringField(value, 'stamp');
  return team === undefined || day === undefined || !DAY.test(day) || stamp === undefined ? undefined : { team, day, stamp };
}

function moveOf(value: unknown): TrimRecordMove | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = stringField(value, 'id');
  const weekBefore = stringField(value, 'weekBefore');
  const weekAfter = stringField(value, 'weekAfter');
  return id === undefined || weekBefore === undefined || weekAfter === undefined ? undefined : { id, weekBefore, weekAfter };
}

export function trimRecordText(record: TrimRecord): string {
  const json: JsonRecord = { day: record.day, runs: record.runs };
  return `${JSON.stringify(json, null, 2)}\n`;
}

/** The day's record with one more run; a day of no record yet starts one. */
export function withRun(record: TrimRecord | undefined, day: string, run: TrimRun): TrimRecord {
  return { day, runs: [...(record?.runs ?? []), run] };
}

export interface UndoRestore {
  readonly id: string;
  readonly week: string;
}

export interface UndoSkip {
  readonly id: string;
  readonly why: string;
}

export type UndoPlan =
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'plan'; readonly run: number; readonly restore: readonly UndoRestore[]; readonly skipped: readonly UndoSkip[] };

/**
 * What undoing the day's newest standing run does: each moved task back to its tag before, except a task that is gone
 * or whose tag changed since the trim (someone replanned it by hand, and that choice stands). Refused when every run
 * of the day is undone already.
 */
export function planTrimUndo(record: TrimRecord, tasks: ReadonlyMap<string, Task>): UndoPlan {
  const index = record.runs.findLastIndex((run) => run.undone === undefined);
  const run = record.runs[index];
  if (run === undefined) {
    return { kind: 'refused', reason: `every week trim of ${record.day} is undone already` };
  }
  const restore: UndoRestore[] = [];
  const skipped: UndoSkip[] = [];
  for (const move of run.moves) {
    const task = tasks.get(move.id);
    if (task === undefined) {
      skipped.push({ id: move.id, why: 'no such task any more' });
    } else if (task.week !== move.weekAfter) {
      skipped.push({ id: move.id, why: `replanned since: week ${task.week ?? 'none'}, not ${move.weekAfter}` });
    } else {
      restore.push({ id: move.id, week: move.weekBefore });
    }
  }
  return { kind: 'plan', run: index, restore, skipped };
}

/** A standing run of the root team's record that holds a part for `team`, with that part. */
export interface PartToApply {
  readonly run: TrimRun;
  readonly part: TrimPart;
}

/**
 * The parts of the root's record `root` that `team` has still to apply: each standing run's part for it, less a run
 * whose part the team's own record of the same day (`own`) already applied. A part is applied once, whatever its outcome.
 */
export function partsToApply(root: TrimRecord, team: string, own: TrimRecord | undefined): PartToApply[] {
  const applied = new Set((own?.runs ?? []).flatMap((run) => (run.from === undefined ? [] : [run.from.stamp])));
  return root.runs.flatMap((run) => {
    const part = run.undone === undefined && !applied.has(run.stamp) ? run.parts?.find((each) => each.team === team) : undefined;
    return part === undefined ? [] : [{ run, part }];
  });
}

export interface PartPlan {
  readonly apply: readonly TrimRecordMove[];
  readonly skipped: readonly UndoSkip[];
}

/** What the sub-team checks a part against: its own register and config, and the mode of the root's run. */
export interface PartApplyInput {
  readonly tasks: ReadonlyMap<string, Task>;
  /** The tasks the keep rules keep in this register now, from `keptAt`. */
  readonly kept: ReadonlyMap<string, TrimKept>;
  /** The root run's mode: an `auto` run asked no one, so it never moves an owner-ordered task. */
  readonly mode: TrimMode;
  /** The sub-team's `register.ownerSource`. */
  readonly ownerSource: string;
}

/** Whether a recorded move goes to the week right after its own, the only move a trim makes; false when either is no day. */
export function movesToNextWeek(move: TrimRecordMove): boolean {
  return addUtcDays(move.weekBefore, 7) === move.weekAfter;
}

/**
 * What applying a part does in the sub-team's register: each move whose task is as the root picked it. The root's
 * record is untrusted, so a move to any week but the next is skipped, as is an owner-ordered task in an `auto` run's
 * part and a task the keep rules keep in this register now (it may have become exempted, due, a blocker or needed
 * since). So is one that is gone, or that was replanned, started or re-prioritised since: the sub-team's lead changed
 * it after the card, and that choice stands.
 */
export function planPartApply(part: TrimPart, input: PartApplyInput): PartPlan {
  const apply: TrimRecordMove[] = [];
  const skipped: UndoSkip[] = [];
  for (const move of part.moves) {
    const why = partSkipOf(move, input);
    if (why === undefined) {
      apply.push({ id: move.id, weekBefore: move.weekBefore, weekAfter: move.weekAfter });
    } else {
      skipped.push({ id: move.id, why });
    }
  }
  return { apply, skipped };
}

function partSkipOf(move: TrimPartMove, { tasks, kept, mode, ownerSource }: PartApplyInput): string | undefined {
  const task = tasks.get(move.id);
  if (task === undefined) {
    return 'no such task any more';
  }
  if (!movesToNextWeek(move)) {
    return `wrong target: week ${move.weekAfter} is not the one after ${move.weekBefore}`;
  }
  const keep = kept.get(move.id);
  if (keep !== undefined) {
    return `kept: ${keep.reason}${keep.by === undefined ? '' : `, needed by ${keep.by}`}`;
  }
  if (mode === 'auto' && task.source === ownerSource) {
    return "owner-ordered: an auto run never moves it without the owner's answer";
  }
  if (task.week !== move.weekBefore) {
    return `replanned since: week ${task.week ?? 'none'}, not ${move.weekBefore}`;
  }
  if (task.status !== move.status) {
    return `changed since: ${task.status}, not ${move.status}`;
  }
  if (task.priority !== move.priority) {
    return `re-prioritised since: p${task.priority}, not p${move.priority}`;
  }
  return undefined;
}

/** The record with run `index` marked undone at `stamp`. */
export function markUndone(record: TrimRecord, index: number, stamp: string): TrimRecord {
  return { day: record.day, runs: record.runs.map((run, at) => (at === index ? { ...run, undone: stamp } : run)) };
}
