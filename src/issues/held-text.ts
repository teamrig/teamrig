import { shownLine, type OutsideRead } from '../outside-text/gateway.ts';
import type { OutsideText } from '../outside-text/outside-text.ts';
import { targetText, type CommentReads, type IssueTarget, type Tracker } from './host.ts';
import { authorText, commentSource, contextOf, heldFlags, sayFlags, sayText, tieOf, type ScreenReading } from './read.ts';

/**
 * How the read of one text that may be held ended. `held` has the texts as the tracker gave them, in the order
 * heldTextHash takes them; `ended` is a read that failed or found nothing, its line said already.
 */
export type HeldTextRead =
  | { readonly kind: 'held'; readonly texts: readonly OutsideText[] }
  | { readonly kind: 'nothing-held' }
  /** The title and body of an issue, which are never held. */
  | { readonly kind: 'issue-text' }
  | { readonly kind: 'no-comment'; readonly count: number; readonly more: boolean }
  | { readonly kind: 'ended' };

const ENDED: HeldTextRead = { kind: 'ended' };

/**
 * Reads one text of a thread for the person who may clear it: the comment `comment` names, by its number in the lines of
 * showIssue, or else a pull request's title and body. It is said whole with its flags, whether or not it is held or was
 * cleared, as the person judges the very words their key then signs; what is not drawn in it stands as an escape.
 */
export async function readHeldText(tracker: Tracker, target: IssueTarget, reading: ScreenReading, comment: number | undefined, say: (line: string) => void): Promise<HeldTextRead> {
  const shown = targetText(target);
  const comments = tracker.commentReads;
  if (comment !== undefined && comments === undefined) {
    say(`FAILED ${shown}: its tracker cannot read a thread's comments (tracker.comment-reads); nothing was read`);
    return ENDED;
  }
  const reach = await tracker.reach(target.repo, 'read');
  if (reach.kind === 'unreachable') {
    say(`FAILED ${shown}: ${reach.reason}; nothing was read`);
    return ENDED;
  }
  say(`ACCESS ${reach.access}`);
  return comment === undefined || comments === undefined
    ? readTitleAndBody(tracker, target, reading, say)
    : readComment(tracker, comments, target, reading, comment, say);
}

async function readTitleAndBody(tracker: Tracker, target: IssueTarget, reading: ScreenReading, say: (line: string) => void): Promise<HeldTextRead> {
  const read = await tracker.thread(target);
  if (read.kind !== 'read') {
    return sayEnd(target, read, say);
  }
  const { title, body, opener, pull } = read.thread;
  if (!pull) {
    return { kind: 'issue-text' };
  }
  const author = tieOf(tracker, opener, reading.team);
  const context = contextOf(author, reading);
  const bodyRead = reading.read(body, context);
  say(`AUTHOR ${authorText(author, opener)}`);
  if (title === undefined) {
    sayText('BODY', bodyRead.lines, say);
    sayFlags('body', bodyRead, say);
    return heldOr([bodyRead], [body]);
  }
  const titleRead = reading.read(title, context);
  say(`TITLE ${shownLine(title)}`);
  sayText('BODY', bodyRead.lines, say);
  sayFlags('title', titleRead, say);
  sayFlags('body', bodyRead, say);
  return heldOr([titleRead, bodyRead], [title, body]);
}

async function readComment(tracker: Tracker, reads: CommentReads, target: IssueTarget, reading: ScreenReading, number: number, say: (line: string) => void): Promise<HeldTextRead> {
  const read = await reads.threadComments(target);
  if (read.kind !== 'read') {
    return sayEnd(target, read, say);
  }
  const comment = read.comments[number - 1];
  if (comment === undefined) {
    return { kind: 'no-comment', count: read.comments.length, more: read.more };
  }
  const { head, context } = commentSource(tracker, comment, reading);
  const text = reading.read(comment.body, context);
  const name = `COMMENT ${number}`;
  say(`${name} ${head}`);
  sayText(name, text.lines, say);
  sayFlags(`comment ${number}`, text, say);
  return heldOr([text], [comment.body]);
}

/** Says why a thread or its comments could not be read. */
function sayEnd(target: IssueTarget, end: { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string }, say: (line: string) => void): HeldTextRead {
  const shown = targetText(target);
  say(end.kind === 'failed' ? `FAILED ${shown}: ${end.reason}` : `MISSING ${shown}: the tracker shows no such issue or pull request to this access`);
  return ENDED;
}

/** The raw `texts` when one of their `reads` holds them back. */
function heldOr(reads: readonly OutsideRead[], texts: readonly OutsideText[]): HeldTextRead {
  return heldFlags(reads).length === 0 ? { kind: 'nothing-held' } : { kind: 'held', texts };
}
