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
  readonly cuts: readonly Cut[];
}

export interface DecisionsInput {
  /** The window, epoch milliseconds. */
  readonly since: number;
  readonly until: number;
  readonly meetingEnded: number | null;
  readonly rows: readonly CallRow[];
  /** The register's tasks now, by id, for each call's title and outcome. */
  readonly tasks: ReadonlyMap<string, Task>;
  /** The trackers whose imports wrote tasks: such a task's title is its author's, served as outside text. */
  readonly connectors: readonly ConnectorName[];
  readonly shapes: SecretShapes;
}

/** The `decisions` document's body. Every text is scanned and a cut names its call by the task's id. */
export function decisionsBody(input: DecisionsInput): DecisionsBody {
  const served = new ServedText(input.shapes);
  const calls = input.rows.map((row) => servedCall(row, input.tasks.get(row.task), served, input.connectors));
  return {
    since: new Date(input.since).toISOString(),
    until: new Date(input.until).toISOString(),
    meetingEnded: input.meetingEnded === null ? null : new Date(input.meetingEnded).toISOString(),
    calls,
    cuts: served.cuts,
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
