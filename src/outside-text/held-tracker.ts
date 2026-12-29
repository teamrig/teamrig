import type { CommentEdits, CommentReads, HostList, HostPostedComment, HostSearch, HostThread, HostThreadComments, HostThreadRead, IssueSearch, ThreadReads, Tracker } from '../issues/host.ts';
import { heldOrFailed, withReads, type GivenText } from './held-port.ts';

/**
 * A connector's tracker as the core is given it: a read whose text the connector did not hold ends as failed. The
 * types already ask for a held text, but a connector is loaded at run time and may have been built without them.
 */

/** The reads of a tracker that give text someone outside wrote. A read added to the port that gives one belongs here. */
type TextReads = { readonly [Name in 'list' | 'thread' | 'threadReads' | 'search' | 'commentEdits' | 'commentReads']: Tracker[Name] };

function heldList(tracker: Tracker, listed: HostList): HostList {
  const texts = listed.kind === 'listed' ? listed.issues.flatMap(({ title, body, authorName }): GivenText[] => [["an issue's title", title], ["an issue's body", body], ["an author's name", authorName]]) : [];
  return heldOrFailed(tracker.name, listed, texts);
}

function heldThread(tracker: Tracker, got: HostThread): HostThread {
  if (got.kind !== 'read') {
    return got;
  }
  const { title, body } = got.thread;
  return heldOrFailed(tracker.name, got, [["a thread's body", body], ...(title === undefined ? [] : [["a thread's title", title] as const])]);
}

function heldThreadRead(tracker: Tracker, got: HostThreadRead): HostThreadRead {
  return heldOrFailed(tracker.name, got, got.kind === 'read' ? [["a thread's title", got.read.title], ["a thread's body", got.read.body]] : []);
}

function heldSearch(tracker: Tracker, got: HostSearch): HostSearch {
  return heldOrFailed(tracker.name, got, got.kind === 'found' ? got.issues.map(({ title }) => ["a found issue's title", title] as const) : []);
}

function heldComment(tracker: Tracker, got: HostPostedComment): HostPostedComment {
  return heldOrFailed(tracker.name, got, got.kind === 'read' ? [["a comment's text", got.body]] : []);
}

function heldComments(tracker: Tracker, got: HostThreadComments): HostThreadComments {
  return heldOrFailed(tracker.name, got, got.kind === 'read' ? got.comments.map(({ body }) => ["a comment's text", body] as const) : []);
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

/** `tracker` with its text reads checked and all else as the connector built it (`withReads`). */
export function heldTracker(tracker: Tracker): Tracker {
  return withReads(tracker, checkedReads(tracker));
}
