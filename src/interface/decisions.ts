import type { CallCategory, CallKind, CallRow } from '../register/calls.ts';
import type { Task } from '../register/fold.ts';
import type { TaskStatus } from '../register/model.ts';
import type { ConnectorName } from './connector.ts';
import { ServedText, type Cut, type MarkedText, type SecretShapes } from './text.ts';

/** One field a call changed, each side as text (`p2`, `2030-01-09`, `T4, T5`); null for none. */
export interface ServedFieldChange {
  readonly field: string;
  readonly from: string | null;
  readonly to: string | null;
}

/**
 * One decision or call (T5682): the owner's order, decision, approval or edit, or a leader's approval or change to
 * the priority, dates, scope or budget of a task it does not own, as `teamrig overview` lists it.
 */
export interface ServedCall {
  readonly task: string;
  /** The task's title now; null for a task the register no longer holds in its working set. */
  readonly title: MarkedText | null;
  /** When it was written, ISO in UTC. */
  readonly at: string;
  /** The session that wrote it: the owner's source word, a leader's id, or a parent team's `<team>/<id>`. */
  readonly by: string;
  readonly kind: CallKind;
  readonly category: CallCategory;
  /** What it changed; empty for an order or a decision, which change no field. */
  readonly changes: readonly ServedFieldChange[];
  /** The note it was written with, verbatim; null when it gave none, which a reader shows as missing. */
  readonly why: string | null;
  /** A leader's call on what the owner set: a task the owner asked for, or a field the owner set last. */
  readonly ownerSet: boolean;
  /** What came of it: the task's status now; null as `title` is. */
  readonly outcome: TaskStatus | null;
}

/**
 * What a leader's budget call did to a session: `cut` it to its own daily budget, `stop` it (held whatever its use), or
 * `lift` its daily budget (a sub-lead's whole group's when `group`).
 */
export type HoldKind = 'cut' | 'stop' | 'lift';

/**
 * One budget call a leader made (T5682, interface 1.21): a `teamrig budget cut`, `cut --stop` or `lift`. These are
 * records of their own, in the budget's cut and lift logs, not register events, so they name a session, not a task.
 */
export interface ServedHold {
  /** The session it holds or lifts; `<team>/<id>` for one of a team below; for a group lift, the sub-lead. */
  readonly session: string;
  /** A lift of the sub-lead's whole group rather than the session alone; false for a cut or a stop. */
  readonly group: boolean;
  readonly kind: HoldKind;
  /** When it was given, ISO in UTC. */
  readonly at: string;
  /** The leader that gave it. */
  readonly by: string;
  /** When it ends at the latest, ISO in UTC: a lift may end sooner, at its stop %, and a cut at a lift after it. */
  readonly endsAt: string;
  /** A lift's part of its parent's daily budget, in percent; null for a cut or a stop. */
  readonly partPct: number | null;
  /** The week's use, in percent, at which a lift ends; null for a cut or a stop. */
  readonly stopPct: number | null;
  /** The reason it was given with, verbatim; null when it gave none. */
  readonly why: string | null;
}

/** The `decisions` document's own fields. */
export interface DecisionsBody {
  /** The window the calls were written in, ISO in UTC: it opens at the last meeting's end or a week back, the earlier. */
  readonly since: string;
  readonly until: string;
  /**
   * When the owner's last finished meeting ended (or lapsed), ISO in UTC; null when none has. A reader showing
   * "since the meeting" keeps the calls from it on; one showing the last day keeps those of the last 24 hours.
   */
  readonly meetingEnded: string | null;
  /** Oldest first, as the register wrote them. */
  readonly calls: readonly ServedCall[];
  /** The leaders' budget cuts, stops and lifts given in the window, oldest first (1.21). */
  readonly holds: readonly ServedHold[];
  readonly cuts: readonly Cut[];
}

/**
 * The fields of a budget cut record that `decisions` reads, times in epoch ms. Declared here rather than imported, so
 * the interface reaches none of the budget's log code and its Node built-ins; the budget's own `Cut` has them all.
 */
export interface BudgetCut {
  readonly session: string;
  readonly endsAt: number;
  /** A stop: held whatever its use, not only past its part. */
  readonly stop: boolean;
  readonly reason: string;
  readonly by: string;
  readonly at: number;
}

/** The fields of a budget lift record that `decisions` reads, as `BudgetCut` is: the budget's own `Lift` has them all. */
export interface BudgetLift {
  readonly session: string;
  readonly group: boolean;
  readonly partPct: number;
  readonly stopPct: number;
  readonly endsAt: number;
  readonly reason: string;
  readonly by: string;
  readonly at: number;
}

export interface DecisionsInput {
  /** The window, epoch milliseconds. */
  readonly since: number;
  readonly until: number;
  readonly meetingEnded: number | null;
  readonly rows: readonly CallRow[];
  /** The register's tasks now, by id, for each call's title and outcome. */
  readonly tasks: ReadonlyMap<string, Task>;
  /** The budget's cut and lift logs, whole: those given in the window are served. */
  readonly budgetCuts: readonly BudgetCut[];
  readonly lifts: readonly BudgetLift[];
  /** The trackers whose imports wrote tasks: such a task's title is its author's, served as outside text. */
  readonly connectors: readonly ConnectorName[];
  readonly shapes: SecretShapes;
}

/**
 * The `decisions` document's body. Every text is scanned; a cut names a call by its task's id, a hold by its kind,
 * session and time (`stop:alpha:2030-01-07T10:00:00.000Z`).
 */
export function decisionsBody(input: DecisionsInput): DecisionsBody {
  const served = new ServedText(input.shapes);
  const calls = input.rows.map((row) => servedCall(row, input.tasks.get(row.task), served, input.connectors));
  const inWindow = (at: number): boolean => at >= input.since && at <= input.until;
  const holds = [
    ...input.budgetCuts.filter((cut) => inWindow(cut.at)).map((cut) => holdOf(cut, cut.stop ? 'stop' : 'cut', null)),
    ...input.lifts.filter((lift) => inWindow(lift.at)).map((lift) => holdOf(lift, 'lift', lift)),
  ]
    .sort((a, b) => a.at - b.at)
    .map((hold) => servedHold(hold, served));
  return {
    since: new Date(input.since).toISOString(),
    until: new Date(input.until).toISOString(),
    meetingEnded: input.meetingEnded === null ? null : new Date(input.meetingEnded).toISOString(),
    calls,
    holds,
    cuts: served.cuts,
  };
}

/** A cut or a lift before it is served: its own times, still epoch ms, which the holds are sorted by. */
interface HoldRecord {
  readonly session: string;
  readonly group: boolean;
  readonly kind: HoldKind;
  readonly at: number;
  readonly by: string;
  readonly endsAt: number;
  readonly lift: BudgetLift | null;
  readonly reason: string;
}

function holdOf(given: BudgetCut | BudgetLift, kind: HoldKind, lift: BudgetLift | null): HoldRecord {
  return { session: given.session, group: lift?.group ?? false, kind, at: given.at, by: given.by, endsAt: given.endsAt, lift, reason: given.reason };
}

/** A hold names its call by kind, session and time, as no task id is there to name it by. */
function servedHold(hold: HoldRecord, served: ServedText): ServedHold {
  const at = new Date(hold.at).toISOString();
  return {
    session: hold.session,
    group: hold.group,
    kind: hold.kind,
    at,
    by: hold.by,
    endsAt: new Date(hold.endsAt).toISOString(),
    partPct: hold.lift?.partPct ?? null,
    stopPct: hold.lift?.stopPct ?? null,
    why: served.plainOrNull(`${hold.kind}:${hold.session}:${at}`, 'why', hold.reason === '' ? null : hold.reason),
  };
}

function servedCall(row: CallRow, task: Task | undefined, served: ServedText, connectors: readonly ConnectorName[]): ServedCall {
  const record = row.task;
  const imported = task !== undefined && connectors.some((connector) => connector.id === task.source);
  return {
    task: row.task,
    title: task === undefined ? null : served.marked(record, 'title', task.title, imported ? 'outside' : 'team'),
    at: new Date(row.at).toISOString(),
    by: row.by,
    kind: row.kind,
    category: row.category,
    changes: row.changes.map(({ field, from, to }) => ({
      field,
      from: served.plainOrNull(record, `changes.${field}.from`, from),
      to: served.plainOrNull(record, `changes.${field}.to`, to),
    })),
    why: served.plainOrNull(record, 'why', row.why),
    ownerSet: row.ownerSet,
    outcome: task?.status ?? null,
  };
}
