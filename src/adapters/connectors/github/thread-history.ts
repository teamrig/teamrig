import { isRecord, type JsonRecord, type ThreadHistory } from '../../../plugin-api/index.ts';
import { labelEventOf, latestRename, namesOf, timeField } from './issues.ts';

/** What one answer to gh.ts THREAD_HISTORY_QUERY holds: the thread's history, none (GitHub answered null), or no answer of that shape. */
export type ThreadHistoryAnswer = { readonly kind: 'read'; readonly history: ThreadHistory } | { readonly kind: 'missing' } | { readonly kind: 'unreadable' };

const UNREADABLE: ThreadHistoryAnswer = { kind: 'unreadable' };

/**
 * The label history an answer to THREAD_HISTORY_QUERY names (T7895): `data.repository.issueOrPullRequest`, null when the
 * access sees no such thread. A label clears a held text on what this says, so nothing off its shape is left out as the
 * issue lists leave it out: an edit time that is no time, or an event without its time or label, makes the answer unreadable.
 */
export function threadHistoryIn(stdout: string): ThreadHistoryAnswer {
  const thread = threadOf(stdout);
  if (thread === null) {
    return { kind: 'missing' };
  }
  if (!isRecord(thread)) {
    return UNREADABLE;
  }
  const { labels, lastEditedAt, timelineItems } = thread;
  const events = eventsIn(timelineItems);
  const editedAt = timeField(thread, 'lastEditedAt');
  if (listIn(labels) === undefined || events === undefined || (lastEditedAt !== null && editedAt === undefined)) {
    return UNREADABLE;
  }
  return { kind: 'read', history: { labels: namesOf(labels, 'name'), labelEvents: events.flatMap(labelEventOf), editedAt, renamedAt: latestRename(events) } };
}

/** The answer's `issueOrPullRequest`; undefined when the answer has no such field. */
function threadOf(stdout: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const data = isRecord(parsed) ? parsed['data'] : undefined;
  const repository = isRecord(data) ? data['repository'] : undefined;
  return isRecord(repository) ? repository['issueOrPullRequest'] : undefined;
}

/** A connection's nodes; undefined when it has no list of them. */
function listIn(connection: unknown): readonly unknown[] | undefined {
  const nodes = isRecord(connection) ? connection['nodes'] : undefined;
  return Array.isArray(nodes) ? nodes : undefined;
}

/** The timeline's events; undefined when one of them is not a whole event of the two kinds the query asks for. */
function eventsIn(timeline: unknown): readonly JsonRecord[] | undefined {
  const nodes = listIn(timeline);
  const events = nodes?.filter(isRecord).filter(isWholeEvent);
  return events?.length === nodes?.length ? events : undefined;
}

/** True for a label event with its label and time, and for a change of title with its time. */
function isWholeEvent(event: JsonRecord): boolean {
  return labelEventOf(event).length > 0 || (event['__typename'] === 'RenamedTitleEvent' && timeField(event, 'createdAt') !== undefined);
}
