import { isOutsideText } from "./outside-text.js";
/** `result`, or the failed read that names the first of `texts` that is not held, and never a word of it. */
function heldOrFailed(tracker, result, texts) {
    const unheld = texts.find(([, value]) => !isOutsideText(value));
    if (unheld === undefined) {
        return result;
    }
    return { kind: 'failed', reason: `the ${tracker.name} connector gave ${unheld[0]} it did not hold: it must pass each text it reads through outsideText` };
}
function heldList(tracker, listed) {
    const texts = listed.kind === 'listed' ? listed.issues.flatMap(({ title, body, authorName }) => [["an issue's title", title], ["an issue's body", body], ["an author's name", authorName]]) : [];
    return heldOrFailed(tracker, listed, texts);
}
function heldThread(tracker, got) {
    if (got.kind !== 'read') {
        return got;
    }
    const { title, body } = got.thread;
    return heldOrFailed(tracker, got, [["a thread's body", body], ...(title === undefined ? [] : [["a thread's title", title]])]);
}
function heldThreadRead(tracker, got) {
    return heldOrFailed(tracker, got, got.kind === 'read' ? [["a thread's title", got.read.title], ["a thread's body", got.read.body]] : []);
}
function heldSearch(tracker, got) {
    return heldOrFailed(tracker, got, got.kind === 'found' ? got.issues.map(({ title }) => ["a found issue's title", title]) : []);
}
function heldComment(tracker, got) {
    return heldOrFailed(tracker, got, got.kind === 'read' ? [["a comment's text", got.body]] : []);
}
function heldComments(tracker, got) {
    return heldOrFailed(tracker, got, got.kind === 'read' ? got.comments.map(({ body }) => ["a comment's text", body]) : []);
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
/**
 * `tracker` with its text reads checked and all else as the connector built it. A proxy and not a copy, so a
 * capability added to the port later is never lost here, and a tracker that is a class instance keeps its methods.
 * Each method runs on the tracker itself, since one with private fields refuses any other `this`.
 */
export function heldTracker(tracker) {
    const reads = checkedReads(tracker);
    // The proxy stands on an empty object: over a frozen tracker the language would refuse any value but the tracker's own.
    const shell = Object.create(tracker);
    return new Proxy(shell, {
        get(_shell, name) {
            if (Object.hasOwn(reads, name)) {
                return Reflect.get(reads, name);
            }
            const value = Reflect.get(tracker, name);
            return typeof value === 'function' ? value.bind(tracker) : value;
        },
    });
}
