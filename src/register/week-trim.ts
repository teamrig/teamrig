import { median } from '../core/quantile.ts';
import { addUtcDays, parseDayStart } from '../core/time.ts';
import { FIT_STATUSES } from './fit.ts';
import type { Task } from './fold.ts';
import { BLOCKER_PRIORITY_ID, priorityText } from './model.ts';
import { needsOf, type TaskTree, type TasksElsewhere } from './tree.ts';
import { sizeText, taskLabel } from './views.ts';
import { exemptedWork, waitedOnByOthers } from './waited-on.ts';

/**
 * The week trim (T7480): when the week's forecast (its use so far plus the work still planned for it) passes the
 * team's target, the lowest-priority planned tasks move to next week, the fewest that bring it back under. This file
 * is the read-only half: the forecast and the pick, over one register read; nothing here writes.
 */

/** With fewer sized to-do tasks than this, their median is too thin to stand for the unsized ones: history is read. */
export const MIN_SIZED_FOR_TYPICAL = 3;

/** How many week tags back, the current one included, the done tasks that stand in for a thin week are read from. */
export const HISTORY_WEEKS = 4;

/** Where an unsized task's estimate came from: this week's sized to-do tasks, or the done ones of the last weeks. */
export type TypicalFrom = 'week' | 'history';

/** Why there is no forecast: no status-line reading of the week, or unsized work and no size to estimate it by. */
export type NoForecastWhy = 'no-reading' | 'no-sizes';

export interface ReadForecast {
  readonly kind: 'read';
  /** % of the weekly limit used so far. */
  readonly usedPct: number;
  /** % of the weekly limit the week's to-do tasks still take, the unsized ones at {@link typicalPct}. */
  readonly plannedPct: number;
  readonly forecastPct: number;
  /** What one unsized task counts; undefined when every to-do task has a size, so none was needed. */
  readonly typicalPct: number | undefined;
  readonly typicalFrom: TypicalFrom | undefined;
  /** To-do tasks with a size. */
  readonly sized: number;
  /** To-do tasks counted at {@link typicalPct}. */
  readonly estimated: number;
}

export interface NoForecast {
  readonly kind: 'none';
  readonly why: NoForecastWhy;
  /** To-do tasks without a size. */
  readonly unsized: number;
}

export type TrimForecast = ReadForecast | NoForecast;

/** Why a to-do task never moves: the owner's list of what a trim leaves alone (design T7480 §2). */
export const KEEP_REASONS = ['blocker', 'p0', 'in-progress', 'waited-on', 'exempted', 'due', 'named', 'needed'] as const;
export type KeepReason = (typeof KEEP_REASONS)[number];

export interface TrimKept {
  readonly task: Task;
  readonly reason: KeepReason;
  /** For `needed`: the kept task that needs it first. */
  readonly by?: string;
}

export interface TrimMove {
  readonly task: Task;
  /** What moving it saves: its size, or the typical size when it has none. */
  readonly pct: number;
  /** True when {@link pct} is the typical size, not its own. */
  readonly estimated: boolean;
  /** The moved task it needs first, so it moves with that one: it could not run this week anyway. */
  readonly with?: string;
}

export interface WeekTrim {
  readonly week: string;
  /** The tag the moved tasks get: the current one plus 7 days, the day the week plan uses. */
  readonly nextWeek: string;
  readonly targetPct: number;
  readonly forecast: TrimForecast;
  /** The moves, in the order they were picked; empty when the forecast is unknown or within the target. */
  readonly moves: readonly TrimMove[];
  /** The to-do tasks a trim never moves, each with its first reason. */
  readonly kept: readonly TrimKept[];
  /** The forecast after the moves; undefined with no forecast. */
  readonly afterPct: number | undefined;
  /** How far over the target the forecast stays after every task that may move did: 0 when the moves are enough. */
  readonly gapPct: number;
}

export interface TrimInput {
  /** The register's tasks, every status: done ones give the history an unsized task may be estimated by. */
  readonly tasks: ReadonlyMap<string, Task>;
  /** The register's tree, ranked, so plan order and parking read as in `plan`. */
  readonly tree: TaskTree;
  /** The tasks of the team tree's other registers, whose waits keep a task here. */
  readonly elsewhere: TasksElsewhere;
  /** The week tag in force, `YYYY-MM-DD`. */
  readonly week: string;
  /** The week's use, % of the weekly limit; undefined with no reading. */
  readonly usedPct: number | undefined;
  /** `budget.targetPct`: the share of the week the team chose to use, the line the trim brings the forecast under. */
  readonly targetPct: number;
  /** `config.ownerSource`: a task of that source is moved after the others of its priority. */
  readonly ownerSource: string;
  /** Tasks the caller named to keep (`trim apply --keep`): never moved, as the owner's "move some" answer asks. */
  readonly keep?: ReadonlySet<string>;
}

/** The week's forecast and the tasks that would move to bring it within the target. */
export function weekTrim(input: TrimInput): WeekTrim {
  const { tasks, tree, week, targetPct } = input;
  const { nextWeek, nextStart } = nextWeekOf(week, tree);
  const toDo = toDoOf(tasks, tree, week);
  const forecast = forecastOf(input, toDo);
  const kept = keptOf(input, toDo, nextStart);
  if (forecast.kind === 'none') {
    return { week, nextWeek, targetPct, forecast, moves: [], kept, afterPct: undefined, gapPct: 0 };
  }
  const moves = forecast.forecastPct > targetPct ? pickMoves(input, toDo, kept, forecast) : [];
  const afterPct = forecast.forecastPct - moves.reduce((sum, move) => sum + move.pct, 0);
  return { week, nextWeek, targetPct, forecast, moves, kept, afterPct, gapPct: Math.max(0, afterPct - targetPct) };
}

/** What {@link keptAt} reads: a register, its tree and the week whose to-do tasks it keeps. */
export type KeepInput = Pick<TrimInput, 'tasks' | 'tree' | 'elsewhere' | 'week' | 'keep'>;

/**
 * The to-do tasks of `week` a trim never moves, by id, read from the register as it stands: a sub-team applying its
 * part of the root's trim re-runs the same keep rules in its own register, since the root's pick may be stale or wrong.
 */
export function keptAt(input: KeepInput): ReadonlyMap<string, TrimKept> {
  const { nextStart } = nextWeekOf(input.week, input.tree);
  const kept = keptOf(input, toDoOf(input.tasks, input.tree, input.week), nextStart);
  return new Map(kept.map((entry) => [entry.task.id, entry]));
}

/** The tag a moved task gets, and when that week starts in the tree's zone, in ms. */
function nextWeekOf(week: string, tree: TaskTree): { nextWeek: string; nextStart: number } {
  const nextWeek = addUtcDays(week, 7);
  const nextStart = nextWeek === undefined ? undefined : parseDayStart(nextWeek, tree.zone);
  if (nextWeek === undefined || nextStart === undefined) {
    throw new RangeError(`week tag ${week} is not a day`);
  }
  return { nextWeek, nextStart: nextStart.getTime() };
}

/** The week's to-do tasks: tagged with it, of a status that fits the week, and not parked. */
function toDoOf(tasks: ReadonlyMap<string, Task>, tree: TaskTree, week: string): Task[] {
  return [...tasks.values()].filter((task) => task.week === week && FIT_STATUSES.includes(task.status) && !tree.isParked(task));
}

function forecastOf({ tasks, week, usedPct }: TrimInput, toDo: readonly Task[]): TrimForecast {
  const sizes = toDo.flatMap((task) => (task.size === null ? [] : [task.size]));
  const unsized = toDo.length - sizes.length;
  if (usedPct === undefined) {
    return { kind: 'none', why: 'no-reading', unsized };
  }
  const typical = unsized === 0 ? undefined : typicalOf(tasks, week, sizes);
  if (unsized > 0 && typical === undefined) {
    return { kind: 'none', why: 'no-sizes', unsized };
  }
  const plannedPct = sizes.reduce((sum, size) => sum + size, 0) + unsized * (typical?.pct ?? 0);
  return {
    kind: 'read',
    usedPct,
    plannedPct,
    forecastPct: usedPct + plannedPct,
    typicalPct: typical?.pct,
    typicalFrom: typical?.from,
    sized: sizes.length,
    estimated: unsized,
  };
}

/**
 * The size an unsized task counts: the median of this week's sized to-do tasks, or with fewer than
 * {@link MIN_SIZED_FOR_TYPICAL} of them, the median of the done sized tasks of the last {@link HISTORY_WEEKS} week tags.
 * Counting unsized work as 0 would hide the very overrun the trim is for.
 */
function typicalOf(tasks: ReadonlyMap<string, Task>, week: string, sizes: readonly number[]): { pct: number; from: TypicalFrom } | undefined {
  const own = sizes.length >= MIN_SIZED_FOR_TYPICAL ? median(sizes) : null;
  if (own !== null) {
    return { pct: own, from: 'week' };
  }
  const oldest = addUtcDays(week, -7 * (HISTORY_WEEKS - 1)) ?? week;
  const done = [...tasks.values()].flatMap((task) =>
    task.status === 'done' && task.size !== null && task.week !== null && task.week >= oldest && task.week <= week ? [task.size] : [],
  );
  const past = median(done);
  return past === null ? undefined : { pct: past, from: 'history' };
}

/** Each to-do task the trim never moves, with its first reason, then those a kept task needs first. */
function keptOf({ tasks, tree, elsewhere, keep }: Omit<KeepInput, 'week'>, toDo: readonly Task[], nextStart: number): TrimKept[] {
  const waitedOn = waitedOnByOthers(tasks, elsewhere);
  const exempted = exemptedWork(tasks, elsewhere);
  const reasonOf = (task: Task): KeepReason | undefined => {
    const due = tree.dueTime(task);
    if (task.priority === BLOCKER_PRIORITY_ID) {
      return 'blocker';
    }
    if (task.priority === 0) {
      return 'p0';
    }
    if (task.status === 'in-progress') {
      return 'in-progress';
    }
    if (waitedOn.has(task.id)) {
      return 'waited-on';
    }
    if (exempted.has(task.id)) {
      return 'exempted';
    }
    // Moved past its due, the task would be late by plan: next week starts after it.
    if (due !== undefined && due < nextStart) {
      return 'due';
    }
    return keep?.has(task.id) === true ? 'named' : undefined;
  };
  const kept = new Map<string, TrimKept>();
  for (const task of toDo) {
    const reason = reasonOf(task);
    if (reason !== undefined) {
      kept.set(task.id, { task, reason });
    }
  }
  // A kept task left waiting on a moved one could not run either: what it needs first, down the tree, stays.
  const toDoById = new Map(toDo.map((task) => [task.id, task]));
  const pending = [...kept.values()].map(({ task }) => task);
  for (let needer = pending.pop(); needer !== undefined; needer = pending.pop()) {
    for (const id of needsOf(needer)) {
      const needed = toDoById.get(id);
      if (needed !== undefined && !kept.has(id)) {
        kept.set(id, { task: needed, reason: 'needed', by: needer.id });
        pending.push(needed);
      }
    }
  }
  return [...kept.values()];
}

/**
 * The moves, lowest priority first, an owner-sourced task after the others of its priority (moving the owner's
 * order is the owner's call), then the task plan order reaches last; each takes the to-do tasks that need it with
 * it, until the forecast is within the target or no task is left to move.
 */
function pickMoves({ tree, targetPct, ownerSource }: TrimInput, toDo: readonly Task[], kept: readonly TrimKept[], forecast: ReadForecast): TrimMove[] {
  const keptIds = new Set(kept.map(({ task }) => task.id));
  const candidates = toDo.filter((task) => !keptIds.has(task.id));
  const candidateIds = new Set(candidates.map((task) => task.id));
  const ownerSourced = (task: Task): number => (task.source === ownerSource ? 1 : 0);
  const order = [...candidates].sort((a, b) => b.priority - a.priority || ownerSourced(a) - ownerSourced(b) || tree.byPlanOrder(b, a));
  // Every to-do task has a size or counts the typical one: the forecast is unknown otherwise.
  const pctOf = (task: Task): number => task.size ?? forecast.typicalPct ?? 0;
  const moved = new Map<string, TrimMove>();
  let left = forecast.forecastPct;
  for (const task of order) {
    if (left <= targetPct) {
      break;
    }
    if (moved.has(task.id)) {
      continue;
    }
    const group: TrimMove[] = [{ task, pct: pctOf(task), estimated: task.size === null }];
    // The loop reads the moves it adds, so a task that needs a dependent moves too, down the whole tree.
    for (const head of group) {
      for (const needer of tree.neededBy(head.task.id)) {
        if (candidateIds.has(needer.id) && !moved.has(needer.id) && !group.some((move) => move.task.id === needer.id)) {
          group.push({ task: needer, pct: pctOf(needer), estimated: needer.size === null, with: head.task.id });
        }
      }
    }
    for (const move of group) {
      moved.set(move.task.id, move);
      left -= move.pct;
    }
  }
  return [...moved.values()];
}

/**
 * The trim as `teamrig trim` prints it: the forecast and what it is made of, then the moves and the forecast after
 * them, the gap when they are not enough, and the kept tasks by reason.
 */
export function trimLines(trim: WeekTrim): string[] {
  const { forecast } = trim;
  const target = `the week's target (${sizeText(trim.targetPct)})`;
  if (forecast.kind === 'none') {
    return [noForecastLine(forecast)];
  }
  const head = `forecast: ${sizeText(forecast.forecastPct)} of the weekly limit (used ${sizeText(forecast.usedPct)} + planned ${sizeText(forecast.plannedPct)})`;
  const lines = [head, ...estimateLines(forecast)];
  if (forecast.forecastPct <= trim.targetPct) {
    return [...lines, `within ${target}: nothing to move`, ...keptLines(trim.kept)];
  }
  const savedPct = trim.moves.reduce((sum, move) => sum + move.pct, 0);
  const movesHead =
    trim.moves.length === 0
      ? `over ${target}, and no planned task may move`
      : `move ${trim.moves.length} task(s) (${sizeText(savedPct)}) to next week (${trim.nextWeek}): forecast ${sizeText(trim.afterPct ?? forecast.forecastPct)}`;
  const gap = trim.gapPct > 0 ? [`not enough: ${sizeText(trim.gapPct)} over ${target} after every task that may move`] : [];
  return [...lines, movesHead, ...trim.moves.map(trimMoveLine), ...gap, ...keptLines(trim.kept)];
}

/**
 * Why `forecast` says too little to trim by: there is none, or no to-do task is left in the plan, so it is only the
 * use so far. Undefined for a forecast with planned work in it.
 */
export function thinForecastLine(forecast: TrimForecast): string | undefined {
  if (forecast.kind === 'none') {
    return noForecastLine(forecast);
  }
  return forecast.sized + forecast.estimated === 0 ? `forecast: ${sizeText(forecast.forecastPct)} counts no planned work (no task to do is tagged with the week)` : undefined;
}

function noForecastLine(forecast: NoForecast): string {
  return forecast.why === 'no-reading'
    ? 'forecast: unknown (no status-line reading of the week yet)'
    : `forecast: unknown (${forecast.unsized} to do without a size, and no sized task this week or done in the last ${HISTORY_WEEKS} weeks to estimate them by)`;
}

function estimateLines(forecast: ReadForecast): string[] {
  if (forecast.estimated === 0 || forecast.typicalPct === undefined) {
    return [];
  }
  const from = forecast.typicalFrom === 'history' ? `done tasks of the last ${HISTORY_WEEKS} weeks` : "this week's sized tasks";
  return [`${forecast.estimated} without a size counted at ${sizeText(forecast.typicalPct)} each, the median of ${from}`];
}

/** A move as the dry run lists it: the task, its priority, owner and size, and why it moves with another. */
export function trimMoveLine(move: TrimMove): string {
  const { task } = move;
  const marks = [...(move.estimated ? ['estimated'] : []), ...(move.with === undefined ? [] : [`with ${move.with}`])];
  const tail = marks.length > 0 ? ` (${marks.join(', ')})` : '';
  return `  ${taskLabel(task)} ${priorityText(task.priority)} ${task.owner} ${sizeText(move.pct)}${tail} | ${task.title}`;
}

function keptLines(kept: readonly TrimKept[]): string[] {
  if (kept.length === 0) {
    return [];
  }
  const counts = KEEP_REASONS.flatMap((reason) => {
    const count = kept.filter((entry) => entry.reason === reason).length;
    return count > 0 ? [`${reason} ${count}`] : [];
  });
  return [`kept ${kept.length}: ${counts.join(' · ')}`];
}
