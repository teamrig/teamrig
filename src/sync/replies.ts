/**
 * The owed replies (T5797, slice 2 of #2596): the running response clocks (sync/clock.ts) as rows a session answers,
 * apart from its task list. Pure: `teamrig replies` reads and writes the replies file under the sync lock
 * (src/cli/commands/replies.ts), the start note prints `owedLine`. A row is owed by its answerer (`answererOf`: the
 * session a lead assigned it to, else the routed owner) and listed by when its answer target falls.
 */

import type { LeadTree } from '../config/lead-tree.ts';
import type { ReplyTargetHours } from '../config/types.ts';
import { KIT_NAME } from '../core/home.ts';
import { plainLine } from '../core/printable.ts';
import type { TimeZone } from '../core/zone.ts';
import { answererOf, dueAt, isLate, namedRefs, waitedHours, type Clock } from './clock.ts';

/** One owed reply: the clock, the session answering it, when its target falls and whether that passed. */
export interface OwedReply {
  readonly clock: Clock;
  readonly answerer: string;
  readonly due: number;
  readonly late: boolean;
}

/** The rows `session` owes, or every row for undefined (the lead's view), by when each falls due, the oldest wait first on a tie. */
export function owedReplies(clocks: ReadonlyMap<string, Clock>, session: string | undefined, now: number, targets: ReplyTargetHours): OwedReply[] {
  return [...clocks.values()]
    .map((clock) => ({ clock, answerer: answererOf(clock), due: dueAt(clock, targets), late: isLate(clock, now, targets) }))
    .filter((row) => session === undefined || row.answerer === session)
    .sort((a, b) => a.due - b.due || a.clock.since - b.clock.since);
}

/** The clocks with `ref`'s wait assigned to `to`, or undefined when no clock runs on `ref`. Assigning its routed owner clears the assignment. */
export function assignReply(clocks: ReadonlyMap<string, Clock>, ref: string, to: string): Map<string, Clock> | undefined {
  const clock = clocks.get(ref);
  if (clock === undefined) {
    return undefined;
  }
  return new Map([...clocks, [ref, { ...clock, assignedTo: to === clock.owner ? '' : to }]]);
}

/**
 * Why `caller` may not move a wait from `answerer` to `to`, or undefined when it may. Routing replies is a leader's
 * call (T5218 slice 2): the lead moves any wait; a sub-lead only between itself and the sessions under it, so it never
 * takes work from, or hands work to, a session another leader runs; any other session is refused.
 */
export function assignRefusal(tree: Pick<LeadTree, 'lead' | 'isLeader' | 'leads'>, caller: string, answerer: string, to: string): string | undefined {
  if (caller === tree.lead) {
    return undefined;
  }
  if (!tree.isLeader(caller)) {
    return `only a leader routes a reply, and ${caller} leads no session; ask ${tree.lead} or the sub-lead over ${answerer}`;
  }
  const outside = [...new Set([answerer, to])].filter((id) => id !== caller && !tree.leads(caller, id));
  if (outside.length > 0) {
    return `${caller} routes replies only among the sessions it leads, and ${outside.join(' and ')} ${outside.length > 1 ? 'are' : 'is'} not among them; ask ${tree.lead}`;
  }
  return undefined;
}

/** A row as `teamrig replies` prints it: ref, kind, answerer, title and author (outside input, on one plain line), the wait and the due time. */
export function replyRowText(row: OwedReply, now: number, zone: TimeZone): string {
  const { clock } = row;
  const assigned = clock.assignedTo === '' ? '' : `, assigned from ${clock.owner}`;
  const title = plainLine(clock.title);
  const author = plainLine(clock.author);
  return (
    `${clock.ref} (${clock.kind}, ${row.answerer}${assigned})${title === '' ? '' : ` ${JSON.stringify(title)}`}` +
    `${author === '' ? '' : ` by ${author}`}: waited ${waitedHours(clock, now)} h, ${row.late ? 'LATE, was due' : 'due'} ${zone.shortMinute(new Date(row.due))}`
  );
}

/**
 * The start note's one line for a session owing replies, undefined when it owes none: the count, how many passed
 * their target, when the first falls due, and the first few refs. `rows` in due order, as owedReplies gives them.
 */
export function owedLine(rows: readonly OwedReply[], zone: TimeZone): string | undefined {
  const [first] = rows;
  if (first === undefined) {
    return undefined;
  }
  const late = rows.filter((row) => row.late).length;
  const when = `${late > 0 ? `${late} past target; ` : ''}first due ${zone.shortMinute(new Date(first.due))}`;
  return `REPLIES OWED ${rows.length} (${when}): ${namedRefs(rows.map((row) => row.clock), (clock) => clock.ref)}; \`${KIT_NAME} replies\` lists them`;
}
