import type { CommentEdits, CommentReads, HostList, HostPostedComment, HostSearch, HostThread, HostThreadComments, HostThreadRead, IssueSearch, ThreadReads, Tracker } from '../issues/host.ts';
import { isOutsideText } from './outside-text.ts';

/**
 * A connector's tracker as the core is given it: a read whose text the connector did not hold ends as failed. The
 * types already ask for a held text, but a connector is loaded at run time and may have been built without them.
 */

/** The reads of a tracker that give text someone outside wrote. A read added to the port that gives one belongs here. */
type TextReads = { readonly [Name in 'list' | 'thread' | 'threadReads' | 'search' | 'commentEdits' | 'commentReads']: Tracker[Name] };

/** What a text is to its reader, beside the value the connector gave for it. */
type GivenText = readonly [what: string, value: unknown];

type Failed = { readonly kind: 'failed'; readonly reason: string };

/** `result`, or the failed read that names the first of `texts` that is not held, and never a word of it. */
function heldOrFailed<T>(tracker: Tracker, result: T, texts: readonly GivenText[]): T | Failed {
  const unheld = texts.find(([, value]) => !isOutsideText(value));
  if (unheld === undefined) {
    return result;
  }
  return { kind: 'failed', reason: `the ${tracker.name} connector gave ${unheld[0]} it did not hold: it must pass each text it reads through outsideText` };
}

function heldList(tracker: Tracker, listed: HostList): HostList {
  const texts = listed.kind === 'listed' ? listed.issues.flatMap(({ title, body, authorName }): GivenText[] => [["an issue's title", title], ["an issue's body", body], ["an author's name", authorName]]) : [];
  return heldOrFailed(tracker, listed, texts);
}

function heldThread(tracker: Tracker, got: HostThread): HostThread {
  if (got.kind !== 'read') {
    return got;
  }
  const { title, body } = got.thread;
  return heldOrFailed(tracker, got, [["a thread's body", body], ...(title === undefined ? [] : [["a thread's title", title] as const])]);
}

function heldThreadRead(tracker: Tracker, got: HostThreadRead): HostThreadRead {
  return heldOrFailed(tracker, got, got.kind === 'read' ? [["a thread's title", got.read.title], ["a thread's body", got.read.body]] : []);
}

function heldSearch(tracker: Tracker, got: HostSearch): HostSearch {
  return heldOrFailed(tracker, got, got.kind === 'found' ? got.issues.map(({ title }) => ["a found issue's title", title] as const) : []);
}

function heldComment(tracker: Tracker, got: HostPostedComment): HostPostedComment {
  return heldOrFailed(tracker, got, got.kind === 'read' ? [["a comment's text", got.body]] : []);
}

function heldComments(tracker: Tracker, got: HostThreadComments): HostThreadComments {
  return heldOrFailed(tracker, got, got.kind === 'read' ? got.comments.map(({ body }) => ["a comment's text", body] as const) : []);
}

/** The text reads of `tracker`, each checked. A capability it leaves out stays left out, so a command still says so. */
function checkedReads(tracker: Tracker): TextReads {
  return {
    list: async (repo, closedSince, request) => heldList(tracker, await tracker.list(repo, closedSince, request)),
    thread: async (target) => heldThread(tracker, await tracker.thread(target)),
    get threadReads(): ThreadReads | undefined {
      const { threadReads } = tracker;
      return threadReads === undefined ? undefined : { threadRead: async (target) => heldThreadRead(tracker, await threadReads.threadRead(target)) };
    },
    get search(): IssueSearch | undefined {
      const { search } = tracker;
      return search === undefined ? undefined : { searchIssues: async (repo, query) => heldSearch(tracker, await search.searchIssues(repo, query)) };
    },
    get commentEdits(): CommentEdits | undefined {
      const { commentEdits } = tracker;
      return commentEdits === undefined
        ? undefined
        : {
            commentId: (text) => commentEdits.commentId(text),
            commentOf: async (target, id) => heldComment(tracker, await commentEdits.commentOf(target, id)),
            editComment: (target, id, body) => commentEdits.editComment(target, id, body),
          };
    },
    get commentReads(): CommentReads | undefined {
      const { commentReads } = tracker;
      return commentReads === undefined ? undefined : { threadComments: async (target) => heldComments(tracker, await commentReads.threadComments(target)) };
    },
  };
}

/**
 * `tracker` with its text reads checked and all else as the connector built it. A proxy and not a copy, so a
 * capability added to the port later is never lost here, and a tracker that is a class instance keeps its methods.
 * Each method runs on the tracker itself, since one with private fields refuses any other `this`.
 */
export function heldTracker(tracker: Tracker): Tracker {
  const reads = checkedReads(tracker);
  // The proxy stands on an empty object: over a frozen tracker the language would refuse any value but the tracker's own.
  const shell: Tracker = Object.create(tracker);
  return new Proxy(shell, {
    get(_shell, name): unknown {
      if (Object.hasOwn(reads, name)) {
        return Reflect.get(reads, name);
      }
      const value: unknown = Reflect.get(tracker, name);
      return typeof value === 'function' ? value.bind(tracker) : value;
    },
  });
}
