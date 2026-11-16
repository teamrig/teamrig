import { createHash } from 'node:crypto';
import { isRecord, isStringArray } from '../core/guards.ts';
import { parseObject, VERSION_FIELD } from '../core/jsonl.ts';

/**
 * The stale-write check's core (T3211, an owner order): a GitHub thread as one session last read it, kept as a mark
 * with no text (its title and body hashed), and the check a write runs first, which names each change since that read
 * so a session never writes over a comment, a push or a review it has not seen. Pure: the host read and the store's
 * file are the caller's.
 */

/** What a pull request has beyond an issue's fields. */
export interface PullMark {
  /** The head commit's sha: an approve or a merge binds to it. */
  readonly head: string;
  readonly base: string;
  readonly commits: number;
  readonly reviews: number;
  readonly reviewComments: number;
}

/** One issue or pull request as it was read, its text included. */
export interface ThreadRead {
  readonly state: 'open' | 'closed';
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly assignees: readonly string[];
  readonly comments: number;
  /** Null for an issue. */
  readonly pull: PullMark | null;
}

/** A thread read, as kept: the title and body as hashes, the labels and assignees sorted. */
export interface ThreadMark extends Omit<ThreadRead, 'title' | 'body'> {
  readonly titleHash: string;
  readonly bodyHash: string;
}

/** One session's mark of one thread, by its ref (`gh:owner/name#n`), and when it read it. */
export interface Seen {
  readonly ref: string;
  readonly at: number;
  readonly mark: ThreadMark;
}

/** What a write may do on a thread: go, or not, with why. */
export type StaleCheck =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'unread' }
  | { readonly kind: 'changed'; readonly changes: readonly string[] };

export const SEEN_STATE_FORMAT = 1;

/** A text's sha256, so a mark tells an edit apart without keeping words someone else wrote. */
export function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function markOf(read: ThreadRead): ThreadMark {
  const { title, body, labels, assignees, ...rest } = read;
  return { ...rest, labels: [...labels].sort(), assignees: [...assignees].sort(), titleHash: textHash(title), bodyHash: textHash(body) };
}

/** Each change from `seen` to `now`, in the order a reader weighs them: what was pushed, said, reviewed, then edited. */
export function markChanges(seen: ThreadMark, now: ThreadMark): string[] {
  const changes: string[] = [];
  if (seen.state !== now.state) {
    changes.push(`${now.state === 'closed' ? 'closed' : 'reopened'} since your read`);
  }
  changes.push(...pullChanges(seen.pull, now.pull));
  changes.push(...countChange('comments', seen.comments, now.comments));
  if (seen.titleHash !== now.titleHash) {
    changes.push('title edited');
  }
  if (seen.bodyHash !== now.bodyHash) {
    changes.push('body edited');
  }
  changes.push(...setChange('labels', seen.labels, now.labels), ...setChange('assignees', seen.assignees, now.assignees));
  return changes;
}

function pullChanges(seen: PullMark | null, now: PullMark | null): string[] {
  if (seen === null || now === null) {
    return seen === now ? [] : ['it is now read as a pull request it was not, or the other way'];
  }
  return [
    ...(seen.head === now.head ? [] : [`head ${seen.head.slice(0, 7)} -> ${now.head.slice(0, 7)}`]),
    ...countChange('commits', seen.commits, now.commits),
    ...countChange('reviews', seen.reviews, now.reviews),
    ...countChange('review comments', seen.reviewComments, now.reviewComments),
    ...(seen.base === now.base ? [] : [`base ${seen.base} -> ${now.base}`]),
  ];
}

function countChange(what: string, seen: number, now: number): string[] {
  return seen === now ? [] : [`${what} ${seen} -> ${now}`];
}

function setChange(what: string, seen: readonly string[], now: readonly string[]): string[] {
  const added = now.filter((item) => !seen.includes(item)).map((item) => `+${item}`);
  const taken = seen.filter((item) => !now.includes(item)).map((item) => `-${item}`);
  return added.length + taken.length === 0 ? [] : [`${what} ${[...added, ...taken].join(', ')}`];
}

/** The check before a write: one never read is refused as unread, one read and changed since names each change. */
export function staleCheck(seen: Seen | undefined, now: ThreadMark): StaleCheck {
  if (seen === undefined) {
    return { kind: 'unread' };
  }
  const changes = markChanges(seen.mark, now);
  return changes.length === 0 ? { kind: 'fresh' } : { kind: 'changed', changes };
}

/** One session's marks, by ref; a damaged or other-format file, or entry, reads as unread. */
export function parseSeen(text: string): Map<string, Seen> {
  const record = parseObject(text.trim());
  const list = record?.[VERSION_FIELD] === SEEN_STATE_FORMAT ? record['seen'] : undefined;
  const seen = Array.isArray(list) ? list.flatMap(seenOf) : [];
  return new Map(seen.map((entry) => [entry.ref, entry]));
}

export function formatSeen(seen: ReadonlyMap<string, Seen>): string {
  return `${JSON.stringify({ [VERSION_FIELD]: SEEN_STATE_FORMAT, seen: [...seen.values()] })}\n`;
}

function seenOf(value: unknown): Seen[] {
  if (!isRecord(value)) {
    return [];
  }
  const { ref, at, mark } = value;
  const read = markIn(mark);
  return typeof ref === 'string' && isCount(at) && read !== undefined ? [{ ref, at, mark: read }] : [];
}

function markIn(value: unknown): ThreadMark | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { state, titleHash, bodyHash, labels, assignees, comments } = value;
  const pull = pullIn(value['pull']);
  if ((state !== 'open' && state !== 'closed') || typeof titleHash !== 'string' || typeof bodyHash !== 'string' || !isStringArray(labels) || !isStringArray(assignees) || !isCount(comments) || pull === undefined) {
    return undefined;
  }
  return { state, titleHash, bodyHash, labels, assignees, comments, pull };
}

/** A kept pull request's fields, null for an issue, undefined when damaged. */
function pullIn(value: unknown): PullMark | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { head, base, commits, reviews, reviewComments } = value;
  return typeof head === 'string' && typeof base === 'string' && isCount(commits) && isCount(reviews) && isCount(reviewComments)
    ? { head, base, commits, reviews, reviewComments }
    : undefined;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
