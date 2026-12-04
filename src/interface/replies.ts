import type { Connector } from './connector.ts';
import { servedRefOf, type ServedRef } from './ref.ts';
import { ServedText, type Cut, type MarkedText, type SecretShapes } from './text.ts';

/**
 * The kinds of thread a reply is owed on, each with its own answer target. The response clock's own list
 * (sync/clock.ts THREAD_KINDS) must fit in it: the command passes a clock's kind here, so a kind added there and not
 * here fails to compile.
 */
export type ServedThreadKind = 'security' | 'bug' | 'pull' | 'comment' | 'feature';

/**
 * One reply the team owes: a tracker thread an outsider has waited on for an answer of ours in words, as
 * `teamrig replies` lists it. Whether it is late is left out: that moves with the clock and no file, so a reader
 * compares `due` with its own clock, as it does an inbox line's `--since` window.
 */
export interface ServedReply {
  /** The thread, with its tracker's page when a tracker knows the ref. */
  readonly ref: ServedRef;
  readonly kind: ServedThreadKind;
  /** The thread's title as the tracker has it; empty for a wait an older teamrig started, which kept none. */
  readonly title: MarkedText;
  /** The tracker login of the post the wait started at; empty as `title` is. */
  readonly author: MarkedText;
  /** Whether that author is an active contributor, whose wait runs on the team's faster target. */
  readonly active: boolean;
  /** The session the routing gives the thread to. */
  readonly owner: string;
  /** The session a leader assigned this wait to in place of `owner` (`teamrig replies assign`); null for none. */
  readonly assignedTo: string | null;
  /** The session that answers it: `assignedTo`, else `owner`. */
  readonly answerer: string;
  /** When the wait started, and when its answer target falls, ISO in UTC. */
  readonly waitingSince: string;
  readonly due: string;
}

/** The `replies` document's own fields. */
export interface RepliesBody {
  /** In the order given: the first due first, the oldest wait first on a tie, as `teamrig replies` prints them. */
  readonly replies: readonly ServedReply[];
  readonly cuts: readonly Cut[];
}

/** One owed reply as the command read it from the replies file. Times are epoch milliseconds. */
export interface ReplyInput {
  readonly ref: string;
  readonly kind: ServedThreadKind;
  readonly title: string;
  readonly author: string;
  readonly active: boolean;
  readonly owner: string;
  readonly assignedTo: string | null;
  readonly answerer: string;
  readonly since: number;
  readonly due: number;
}

export interface RepliesInput {
  readonly rows: readonly ReplyInput[];
  readonly connectors: readonly Connector[];
  readonly shapes: SecretShapes;
}

/**
 * The `replies` document's body. Title and author are the tracker's, so they are served as outside text. A cut names
 * its reply by ref, unless the ref is what was cut: then by its place, `row <n>`, so the cut never repeats it.
 */
export function repliesBody(input: RepliesInput): RepliesBody {
  const served = new ServedText(input.shapes);
  const replies = input.rows.map((row, index) => servedReply(row, served.wouldCut(row.ref) ? `row ${index + 1}` : row.ref, served, input.connectors));
  return { replies, cuts: served.cuts };
}

function servedReply(row: ReplyInput, record: string, served: ServedText, connectors: readonly Connector[]): ServedReply {
  return {
    ref: servedRefOf(served, record, row.ref, connectors),
    kind: row.kind,
    title: served.marked(record, 'title', row.title, 'outside'),
    author: served.marked(record, 'author', row.author, 'outside'),
    active: row.active,
    owner: row.owner,
    assignedTo: row.assignedTo,
    answerer: row.answerer,
    waitingSince: new Date(row.since).toISOString(),
    due: new Date(row.due).toISOString(),
  };
}
