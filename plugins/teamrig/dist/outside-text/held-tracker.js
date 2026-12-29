import { heldOrFailed, withReads } from "./held-port.js";
function heldList(tracker, listed) {
    const texts = listed.kind === 'listed' ? listed.issues.flatMap(({ title, body, authorName }) => [["an issue's title", title], ["an issue's body", body], ["an author's name", authorName]]) : [];
    return heldOrFailed(tracker.name, listed, texts);
}
function heldThread(tracker, got) {
    if (got.kind !== 'read') {
        return got;
    }
    const { title, body } = got.thread;
    return heldOrFailed(tracker.name, got, [["a thread's body", body], ...(title === undefined ? [] : [["a thread's title", title]])]);
}
function heldThreadRead(tracker, got) {
    return heldOrFailed(tracker.name, got, got.kind === 'read' ? [["a thread's title", got.read.title], ["a thread's body", got.read.body]] : []);
}
function heldSearch(tracker, got) {
    return heldOrFailed(tracker.name, got, got.kind === 'found' ? got.issues.map(({ title }) => ["a found issue's title", title]) : []);
}
function heldComment(tracker, got) {
    return heldOrFailed(tracker.name, got, got.kind === 'read' ? [["a comment's text", got.body]] : []);
}
function heldComments(tracker, got) {
    return heldOrFailed(tracker.name, got, got.kind === 'read' ? got.comments.map(({ body }) => ["a comment's text", body]) : []);
}
/** The text reads of `tracker`, each checked. A capability it leaves out stays left out, so a command still says so. */
function checkedReads(tracker) {
    return {
        list: async (repo, closedSince, request) => heldList(tracker, await tracker.list(repo, closedSince, request)),
        thread: async (target) => heldThread(tracker, await tracker.thread(target)),
        get threadReads() {
            const { threadReads } = tracker;
            return threadReads === undefined ? undefined : { threadRead: async (target) => heldThreadRead(tracker, await threadReads.threadRead(target)) };
        },
        get search() {
            const { search } = tracker;
            return search === undefined ? undefined : { searchIssues: async (repo, query) => heldSearch(tracker, await search.searchIssues(repo, query)) };
        },
        get commentEdits() {
            const { commentEdits } = tracker;
            return commentEdits === undefined
                ? undefined
                : {
                    commentId: (text) => commentEdits.commentId(text),
                    commentOf: async (target, id) => heldComment(tracker, await commentEdits.commentOf(target, id)),
                    editComment: (target, id, body) => commentEdits.editComment(target, id, body),
                };
        },
        get commentReads() {
            const { commentReads } = tracker;
            return commentReads === undefined ? undefined : { threadComments: async (target) => heldComments(tracker, await commentReads.threadComments(target)) };
        },
    };
}
/** `tracker` with its text reads checked and all else as the connector built it (`withReads`). */
export function heldTracker(tracker) {
    return withReads(tracker, checkedReads(tracker));
}
