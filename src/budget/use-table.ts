import { TASK_WORK_CLASSES, type TeamDayRollup, type UseRow } from './rollup-file.ts';

/**
 * The usage table of `teamrig budget --usage --by session`: each session's W over a span of the daily rollups, with
 * how much of it did task work, how much of that task work named no task, its top tasks, and its W over the span
 * before, so a reader ranks the sessions and sees which are rising. Pure: the caller reads the rollup files and
 * weighs them (`weighedDays`), since the rollup holds raw W. `--by project` and `--by task` regroup the same
 * rollups (`groupUse`, `taskUse`).
 */

/** What one raw W of a use row costs against the week, as `budget` counts it: its model's weight, a helper's times the subagent weight. */
export type RowWeight = (row: UseRow) => number;

/**
 * `days` with their W weighed as `budget` counts it: each use row's W times `weightOf`, and each task row's, which
 * names no model or class, scaled by its session-day's weighted to raw ratio over the task-work classes, an estimate.
 */
export function weighedDays(days: readonly TeamDayRollup[], weightOf: RowWeight): TeamDayRollup[] {
  return days.map((day) => {
    const raw = new Map<string, number>();
    const weighed = new Map<string, number>();
    const rows = day.rows.map((row) => {
      const w = Math.round(row.w * weightOf(row));
      if (TASK_WORK_CLASSES.has(row.useClass)) {
        raw.set(row.session, (raw.get(row.session) ?? 0) + row.w);
        weighed.set(row.session, (weighed.get(row.session) ?? 0) + w);
      }
      return { ...row, w };
    });
    const ratioOf = (session: string): number => {
      const before = raw.get(session) ?? 0;
      return before === 0 ? 1 : (weighed.get(session) ?? 0) / before;
    };
    return { ...day, rows, tasks: day.tasks.map((task) => ({ ...task, w: Math.round(task.w * ratioOf(task.session)) })) };
  });
}

/** The most tasks a session's row names. */
export const TOP_TASKS = 3;

/** A task's W and active time in a session's span. */
export interface TaskUse {
  readonly task: string;
  readonly w: number;
  readonly seconds: number;
}

/** One session's use over the span. */
export interface SessionUse {
  readonly team: string;
  readonly session: string;
  readonly w: number;
  readonly seconds: number;
  readonly turns: number;
  /** W of the classes that do a task's work; the rest is coordination. */
  readonly taskW: number;
  /** Task work of turns that named no task. */
  readonly noTaskW: number;
  /** The session's W over the span before, 0 when it used none there; null when no day of that span is rolled up. */
  readonly previousW: number | null;
  /** Its tasks by W, most first, at most `TOP_TASKS`. */
  readonly tasks: readonly TaskUse[];
}

/** The usage table of a span. */
export interface UseTable {
  readonly w: number;
  readonly seconds: number;
  readonly turns: number;
  /** The span before's W, null when no day of it is rolled up. */
  readonly previousW: number | null;
  /** The sessions by W, most first, then by team and id. */
  readonly sessions: readonly SessionUse[];
}

/** Which sessions a table holds: every one, or one team's one session. */
export interface UseFilter {
  readonly team: string;
  readonly session: string;
}

interface Tally {
  w: number;
  seconds: number;
  turns: number;
  taskW: number;
  noTaskW: number;
  readonly tasks: Map<string, { w: number; seconds: number }>;
}

const keyOf = (team: string, session: string): string => `${team}\u0000${session}`;

function tallies(days: readonly TeamDayRollup[], filter: UseFilter | undefined): Map<string, Tally> {
  const by = new Map<string, Tally>();
  const tallyOf = (team: string, session: string): Tally | undefined => {
    if (filter !== undefined && (filter.team !== team || filter.session !== session)) {
      return undefined;
    }
    const key = keyOf(team, session);
    const found = by.get(key);
    if (found !== undefined) {
      return found;
    }
    const made: Tally = { w: 0, seconds: 0, turns: 0, taskW: 0, noTaskW: 0, tasks: new Map() };
    by.set(key, made);
    return made;
  };
  for (const day of days) {
    for (const row of day.rows) {
      const tally = tallyOf(day.team, row.session);
      if (tally === undefined) {
        continue;
      }
      tally.w += row.w;
      tally.seconds += row.seconds;
      tally.turns += row.turns;
      if (TASK_WORK_CLASSES.has(row.useClass)) {
        tally.taskW += row.w;
      }
    }
    for (const row of day.tasks) {
      const tally = tallyOf(day.team, row.session);
      if (tally === undefined) {
        continue;
      }
      if (row.task === null) {
        tally.noTaskW += row.w;
        continue;
      }
      const task = tally.tasks.get(row.task) ?? { w: 0, seconds: 0 };
      task.w += row.w;
      task.seconds += row.seconds;
      tally.tasks.set(row.task, task);
    }
  }
  return by;
}

/**
 * The table of `days`, against `previous`, the rollups of the span before of the same length; `previous` empty means
 * none of that span is rolled up, so no session has a trend.
 */
export function useTable(days: readonly TeamDayRollup[], previous: readonly TeamDayRollup[], filter?: UseFilter): UseTable {
  const now = tallies(days, filter);
  const before = previous.length === 0 ? undefined : tallies(previous, filter);
  const sessions = [...now.entries()].map(([key, tally]): SessionUse => {
    const [team = '', session = ''] = key.split('\u0000');
    const tasks = [...tally.tasks.entries()]
      .map(([task, use]) => ({ task, w: use.w, seconds: use.seconds }))
      .sort((a, b) => b.w - a.w || a.task.localeCompare(b.task))
      .slice(0, TOP_TASKS);
    return { team, session, w: tally.w, seconds: tally.seconds, turns: tally.turns, taskW: tally.taskW, noTaskW: tally.noTaskW, previousW: before === undefined ? null : (before.get(key)?.w ?? 0), tasks };
  });
  sessions.sort((a, b) => b.w - a.w || a.team.localeCompare(b.team) || a.session.localeCompare(b.session));
  const sum = (field: 'w' | 'seconds' | 'turns'): number => sessions.reduce((total, row) => total + row[field], 0);
  const previousW = before === undefined ? null : [...before.values()].reduce((total, tally) => total + tally.w, 0);
  return { w: sum('w'), seconds: sum('seconds'), turns: sum('turns'), previousW, sessions };
}

/** A session's part of a group's or a task's W. */
export interface SessionPart {
  readonly team: string;
  readonly session: string;
  readonly w: number;
}

/** One group of sessions' use over the span, such as the sessions working in one project folder. */
export interface GroupUse {
  readonly group: string;
  readonly w: number;
  readonly seconds: number;
  readonly turns: number;
  readonly previousW: number | null;
  readonly sessions: number;
  /** Its sessions by W, most first, at most `TOP_TASKS`. */
  readonly top: readonly SessionPart[];
}

const byW = <T extends { readonly w: number }>(rows: readonly T[], name: (row: T) => string): T[] => [...rows].sort((a, b) => b.w - a.w || name(a).localeCompare(name(b)));

/**
 * The table's sessions grouped by `groupOf`, each group's W, time, turns and trend the sum of its sessions'. The span
 * before counts a session in the group it is in now, as `previousW` is per session.
 */
export function groupUse(table: UseTable, groupOf: (use: SessionUse) => string): GroupUse[] {
  const groups = new Map<string, SessionUse[]>();
  for (const use of table.sessions) {
    const group = groupOf(use);
    groups.set(group, [...(groups.get(group) ?? []), use]);
  }
  const rows = [...groups.entries()].map(([group, uses]): GroupUse => {
    const sum = (field: 'w' | 'seconds' | 'turns'): number => uses.reduce((total, use) => total + use[field], 0);
    const previousW = table.previousW === null ? null : uses.reduce((total, use) => total + (use.previousW ?? 0), 0);
    const top = uses.slice(0, TOP_TASKS).map(({ team, session, w }) => ({ team, session, w }));
    return { group, w: sum('w'), seconds: sum('seconds'), turns: sum('turns'), previousW, sessions: uses.length, top };
  });
  return byW(rows, (row) => row.group);
}

/** One task's use over the span: the task work of the turns that named it. */
export interface TaskSpan {
  readonly team: string;
  readonly task: string;
  readonly w: number;
  readonly seconds: number;
  readonly previousW: number | null;
  /** The sessions that spent it, by W, most first, at most `TOP_TASKS`. */
  readonly top: readonly SessionPart[];
}

/** Each task's W over `days`, most first, against `previous` as in `useTable`; work that named no task is left out. */
export function taskUse(days: readonly TeamDayRollup[], previous: readonly TeamDayRollup[], filter?: UseFilter): TaskSpan[] {
  const fold = (read: readonly TeamDayRollup[]): Map<string, { w: number; seconds: number; parts: Map<string, number> }> => {
    const by = new Map<string, { w: number; seconds: number; parts: Map<string, number> }>();
    for (const day of read) {
      for (const row of day.tasks) {
        if (row.task === null || (filter !== undefined && (filter.team !== day.team || filter.session !== row.session))) {
          continue;
        }
        const key = keyOf(day.team, row.task);
        const task = by.get(key) ?? { w: 0, seconds: 0, parts: new Map<string, number>() };
        task.w += row.w;
        task.seconds += row.seconds;
        task.parts.set(row.session, (task.parts.get(row.session) ?? 0) + row.w);
        by.set(key, task);
      }
    }
    return by;
  };
  const now = fold(days);
  const before = previous.length === 0 ? undefined : fold(previous);
  const rows = [...now.entries()].map(([key, use]): TaskSpan => {
    const [team = '', task = ''] = key.split('\u0000');
    const parts = byW([...use.parts.entries()].map(([session, w]) => ({ team, session, w })), (part) => part.session).slice(0, TOP_TASKS);
    return { team, task, w: use.w, seconds: use.seconds, previousW: before === undefined ? null : (before.get(key)?.w ?? 0), top: parts };
  });
  return byW(rows, (row) => `${row.team}\u0000${row.task}`);
}
