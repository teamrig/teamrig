import type { GroupUse, SessionPart, SessionUse, TaskSpan, UseTable } from '../budget/use-table.ts';
import { ServedText, type Cut, type SecretShapes } from './text.ts';

/** A session's part of a project's or a task's W. */
export interface ServedSessionPart {
  readonly team: string;
  readonly session: string;
  readonly w: number;
}

/** One session's use over the range, as `budget --usage --by session` shows it. */
export interface ServedSessionUse {
  readonly team: string;
  readonly session: string;
  readonly w: number;
  readonly seconds: number;
  readonly turns: number;
  /** W of the classes that do a task's work; the rest of `w` is coordination. */
  readonly taskW: number;
  /** Task work of turns that named no task. */
  readonly noTaskW: number;
  /** W over the same number of days before: 0 when it used none there, null when none of those days is rolled up. */
  readonly previousW: number | null;
  /** Its top three tasks by W. */
  readonly tasks: readonly { readonly task: string; readonly w: number; readonly seconds: number }[];
}

/** The sessions of one project folder summed, as `--by project` shows them. */
export interface ServedProjectUse {
  /** The folder, the user's home as `~`; `no project` when neither the session nor its team sets one. */
  readonly project: string;
  readonly w: number;
  readonly seconds: number;
  readonly turns: number;
  readonly previousW: number | null;
  readonly sessions: number;
  readonly top: readonly ServedSessionPart[];
}

/** One task's W from the turns that named it, as `--by task` shows it. */
export interface ServedTaskUse {
  readonly team: string;
  readonly task: string;
  readonly w: number;
  readonly seconds: number;
  readonly previousW: number | null;
  /** The sessions that spent it, at most three, most W first. */
  readonly top: readonly ServedSessionPart[];
}

/**
 * The `usage` document's own fields: where the W of a range of days went, from the daily rollups, cut three ways at
 * once so a view switches cuts with no second read. W is weighted, as `budget` counts it. Each cut holds at most
 * `budget --usage`'s 20 rows; the rest are folded into its `other`.
 */
export interface UsageBody {
  /** The first and last day of the range (UTC days, as the rollups are kept), its length and how many are rolled up. */
  readonly first: string;
  readonly last: string;
  readonly days: number;
  readonly rolledUp: number;
  readonly previousRolledUp: number;
  /** W per percent of one account's week, on a range of up to 7 days; null on a longer one or while none is known. */
  readonly wPerPct: number | null;
  readonly w: number;
  readonly seconds: number;
  readonly turns: number;
  readonly previousW: number | null;
  /** Each cut's rows, most W first. */
  readonly sessions: readonly ServedSessionUse[];
  readonly projects: readonly ServedProjectUse[];
  readonly tasks: readonly ServedTaskUse[];
  /** Each cut's rows past its first 20, folded: how many, their W and active time; null for a cut with no more. */
  readonly other: ServedOthers;
  /** When the range moves to the next day, ISO in UTC: the clock alone makes the answer stale then. */
  readonly validUntil: string;
  readonly cuts: readonly Cut[];
}

/** A cut's folded rows. */
export interface ServedOther {
  readonly rows: number;
  readonly w: number;
  readonly seconds: number;
}

/** The folded rows of each cut. */
export interface ServedOthers {
  readonly sessions: ServedOther | null;
  readonly projects: ServedOther | null;
  readonly tasks: ServedOther | null;
}

export interface UsageBodyInput {
  readonly table: Omit<UseTable, 'sessions'>;
  readonly first: string;
  readonly last: string;
  readonly days: number;
  readonly rolledUp: number;
  readonly previousRolledUp: number;
  readonly wPerPct: number | null;
  readonly sessions: readonly SessionUse[];
  readonly projects: readonly GroupUse[];
  readonly tasks: readonly TaskSpan[];
  readonly other: ServedOthers;
  /** Epoch milliseconds. */
  readonly validUntil: number;
  readonly shapes: SecretShapes;
}

/** The `usage` document's body. A project folder is the team's own text, scanned for a secret's shape as any. */
export function usageBody(input: UsageBodyInput): UsageBody {
  const served = new ServedText(input.shapes);
  const parts = (top: readonly SessionPart[]): ServedSessionPart[] => top.map(({ team, session, w }) => ({ team, session, w }));
  return {
    first: input.first,
    last: input.last,
    days: input.days,
    rolledUp: input.rolledUp,
    previousRolledUp: input.previousRolledUp,
    wPerPct: input.wPerPct,
    w: input.table.w,
    seconds: input.table.seconds,
    turns: input.table.turns,
    previousW: input.table.previousW,
    // Each field by name: one added to SessionUse reaches the document only with a doc line and a minor raise.
    sessions: input.sessions.map((use) => ({
      team: use.team,
      session: use.session,
      w: use.w,
      seconds: use.seconds,
      turns: use.turns,
      taskW: use.taskW,
      noTaskW: use.noTaskW,
      previousW: use.previousW,
      tasks: use.tasks.map(({ task, w, seconds }) => ({ task, w, seconds })),
    })),
    projects: input.projects.map((use, index) => ({
      project: served.plain(`project ${index + 1}`, 'project', use.group),
      w: use.w,
      seconds: use.seconds,
      turns: use.turns,
      previousW: use.previousW,
      sessions: use.sessions,
      top: parts(use.top),
    })),
    tasks: input.tasks.map((use) => ({ team: use.team, task: use.task, w: use.w, seconds: use.seconds, previousW: use.previousW, top: parts(use.top) })),
    other: { sessions: input.other.sessions, projects: input.other.projects, tasks: input.other.tasks },
    validUntil: new Date(input.validUntil).toISOString(),
    cuts: served.cuts,
  };
}
