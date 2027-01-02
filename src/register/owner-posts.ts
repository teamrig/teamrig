import { isRecord } from '../core/guards.ts';

// No node: import here: the card, the fold and the card's digest reach this file, and the read entry (src/read) runs
// without Node's built-ins.

/** Where a post may go. A closed list: a kind of place nobody weighed is never approved by a card. */
export const OWNER_POST_KINDS = ['issue', 'change-request', 'advisory'] as const;

export type OwnerPostKind = (typeof OWNER_POST_KINDS)[number];

/** What a post may do there. A closed list, for the same reason. */
export const OWNER_POST_ACTIONS = ['comment'] as const;

export type OwnerPostAction = (typeof OWNER_POST_ACTIONS)[number];

/** The account a post goes out under. */
export interface OwnerPostAccount {
  /** The tracker's fixed id of the account, which a rename keeps: what the signed-in account is compared with. */
  readonly id: string;
  /** The account's name as the owner knows it, shown beside the id and never compared alone. */
  readonly name: string;
}

/** One post a card asks the owner to approve (T8018): exactly one text, at one place, under one account. */
export interface OwnerPost {
  /** The connector the place is on, by its id. */
  readonly tracker: string;
  /** The repository or project, as the connector's targets spell it: exact and in lowercase, never a pattern. */
  readonly repository: string;
  readonly kind: OwnerPostKind;
  /** The one thread: an issue's or change request's number, an advisory's id. */
  readonly thread: string;
  readonly account: OwnerPostAccount;
  readonly action: OwnerPostAction;
  /** The absolute path of the file that holds the whole text, which the owner is shown before the answer. */
  readonly file: string;
  /** The sha256 of the text as it goes out, lowercase hex. */
  readonly sha256: string;
}

/** The posts one owner's approval covers, and how long it holds. */
export interface OwnerPosts {
  readonly rows: readonly OwnerPost[];
  /** How many hours after the owner's answer the posts may still go out. */
  readonly hours: number;
}

/** The most posts one card asks for: the owner reads each text whole before one answer covers them all. */
export const MAX_OWNER_POSTS = 10;

/** The longest an answer holds, in hours: an old yes to a post is a stale one. */
export const MAX_OWNER_POST_HOURS = 24;

const TRACKER_ID = /^[a-z][a-z0-9-]*$/;
/** Path segments of plain characters, none of them `.` or `..` alone, so no wildcard and no way out of the place named. */
const REPOSITORY = /^(?!\.{1,2}(?:\/|$))[a-z0-9._-]+(?:\/(?!\.{1,2}(?:\/|$))[a-z0-9._-]+)*$/;
const THREAD_NUMBER = /^[1-9][0-9]{0,9}$/;
const THREAD_ID = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?$/;
/** An account id: one word with no control, invisible or space character. */
const ACCOUNT_ID = /^[^\p{C}\p{Z}]{1,128}$/u;
/** One line a person can read as it is: no control or invisible character and no line break. */
const PLAIN_LINE = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;
const MAX_ACCOUNT_NAME = 128;
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** What each kind of place takes as its one thread, and whether only the people let into it read what is posted there. */
const THREADS: Readonly<Record<OwnerPostKind, { readonly shape: RegExp; readonly words: string; readonly invited: boolean }>> = {
  issue: { shape: THREAD_NUMBER, words: "an issue's number", invited: false },
  'change-request': { shape: THREAD_NUMBER, words: "a change request's number", invited: false },
  advisory: { shape: THREAD_ID, words: "an advisory's id", invited: true },
};

/**
 * The number of the first post that goes to a place only the people let into it read, or undefined: the task that asks
 * for such a post stays off the tracker (RegisterPolicy), as its card names the place.
 */
export function invitedPostOf(posts: OwnerPosts | undefined): number | undefined {
  const index = posts?.rows.findIndex((row) => THREADS[row.kind].invited) ?? -1;
  return index === -1 ? undefined : index + 1;
}

/**
 * Why `posts` cannot stand on a card, or undefined: at least one row and at most MAX_OWNER_POSTS, each naming one
 * exact place, account, file and whole sha256, no post twice, and an end within MAX_OWNER_POST_HOURS. A refusal names
 * the row by its number and never its place or text, as a row may be about a private thread.
 */
export function ownerPostsProblem(posts: OwnerPosts): string | undefined {
  if (!Number.isInteger(posts.hours) || posts.hours < 1 || posts.hours > MAX_OWNER_POST_HOURS) {
    return `posts hours is not a whole number from 1 to ${MAX_OWNER_POST_HOURS}`;
  }
  if (posts.rows.length === 0 || posts.rows.length > MAX_OWNER_POSTS) {
    return `posts lists ${posts.rows.length} rows: a card asks for 1 to ${MAX_OWNER_POSTS}`;
  }
  for (const [index, row] of posts.rows.entries()) {
    const problem = rowProblem(row);
    if (problem !== undefined) {
      return `post ${index + 1}: ${problem}`;
    }
  }
  const sent = posts.rows.map((row) => JSON.stringify([row.tracker, row.repository, row.kind, row.thread, row.action, row.sha256]));
  const twice = sent.findIndex((key, index) => sent.indexOf(key) !== index);
  return twice === -1 ? undefined : `post ${twice + 1}: the same text at the same place as post ${sent.indexOf(sent[twice] ?? '') + 1}`;
}

/** Why one row names no exact post, or undefined. */
function rowProblem(row: OwnerPost): string | undefined {
  const thread = THREADS[row.kind];
  const checks: readonly (readonly [boolean, string])[] = [
    [TRACKER_ID.test(row.tracker), "tracker is not a connector's id"],
    [REPOSITORY.test(row.repository), 'repository is not one exact repository in lowercase'],
    [thread.shape.test(row.thread), `thread is not ${thread.words}`],
    [ACCOUNT_ID.test(row.account.id), "account id is not one account's fixed id"],
    [row.account.name.trim() !== '' && row.account.name.length <= MAX_ACCOUNT_NAME && PLAIN_LINE.test(row.account.name), 'account name is not one plain line'],
    [ABSOLUTE_PATH.test(row.file) && PLAIN_LINE.test(row.file), 'file is not an absolute path on one plain line'],
    [SHA256_HEX.test(row.sha256), 'sha256 is not 64 lowercase hex characters'],
  ];
  return checks.find(([passes]) => !passes)?.[1];
}

/**
 * The posts a register line gives, or why they are not ones. Judged whole on every read (ownerPostsProblem), not on
 * write alone: a line written by hand must not carry a looser post than the command takes.
 */
export function parseOwnerPosts(value: unknown): OwnerPosts | string {
  if (!isRecord(value) || typeof value['hours'] !== 'number' || !Array.isArray(value['rows'])) {
    return 'posts needs rows as a list and hours as a number';
  }
  const rows: OwnerPost[] = [];
  const given: readonly unknown[] = value['rows'];
  for (const [index, item] of given.entries()) {
    const row = parseRow(item);
    if (typeof row === 'string') {
      return `post ${index + 1}: ${row}`;
    }
    rows.push(row);
  }
  const posts: OwnerPosts = { rows, hours: value['hours'] };
  return ownerPostsProblem(posts) ?? posts;
}

/** One row by its types alone, or why it is not one. */
function parseRow(value: unknown): OwnerPost | string {
  if (!isRecord(value)) {
    return 'not an object';
  }
  const { tracker, repository, thread, account, file, sha256 } = value;
  const kind = OWNER_POST_KINDS.find((known) => known === value['kind']);
  if (kind === undefined) {
    return `kind is none of ${OWNER_POST_KINDS.join(', ')}`;
  }
  const action = OWNER_POST_ACTIONS.find((known) => known === value['action']);
  if (action === undefined) {
    return `action is none of ${OWNER_POST_ACTIONS.join(', ')}`;
  }
  if (typeof tracker !== 'string' || typeof repository !== 'string' || typeof thread !== 'string' || typeof file !== 'string' || typeof sha256 !== 'string') {
    return 'tracker, repository, thread, file and sha256 are not all text';
  }
  if (!isRecord(account) || typeof account['id'] !== 'string' || typeof account['name'] !== 'string') {
    return 'account needs id and name as text';
  }
  return { tracker, repository, kind, thread, account: { id: account['id'], name: account['name'] }, action, file, sha256 };
}

/**
 * Every part of `posts` in one fixed order, as plain JSON values: what the card's digest reads and what two lists are
 * compared by, so a part added to a row is bound by both or by neither.
 */
export function ownerPostsParts(posts: OwnerPosts): readonly unknown[] {
  return [posts.rows.map((row) => [row.tracker, row.repository, row.kind, row.thread, row.account.id, row.account.name, row.action, row.file, row.sha256]), posts.hours];
}

/** True when both ask for the same posts in the same order for as long, or neither asks for any. */
export function sameOwnerPosts(a: OwnerPosts | undefined, b: OwnerPosts | undefined): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  return JSON.stringify(ownerPostsParts(a)) === JSON.stringify(ownerPostsParts(b));
}

/** The posts as a card prints them, one line each with the whole sha256, then how long an approval holds. */
export function ownerPostsLines(posts: OwnerPosts): string[] {
  return [
    ...posts.rows.map(
      (row, index) =>
        `post ${index + 1}: ${row.action} on ${row.kind} ${row.thread} of ${row.repository} (${row.tracker}) as ${row.account.name} (account ${row.account.id}): ${row.file}, sha256 ${row.sha256}`,
    ),
    `posts hold: ${posts.hours} h from the answer`,
  ];
}
