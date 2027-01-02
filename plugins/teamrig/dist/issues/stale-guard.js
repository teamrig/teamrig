import { postHash } from "../outside-text/hash.js";
import { targetText } from "./host.js";
import { markOf, staleCheck } from "./seen.js";
import { seenRef } from "./seen-store.js";
/**
 * The stale-write gate (T3211, an owner order): a tracker whose every write on a thread first checks that the thread
 * is as this session last read it (`teamrig issue read`), so a session never writes over a comment, a push, a review
 * or an edit it has not seen. It reads each thread whole once per run (the inner tracker's `threadReads`), before its
 * first write there, and refuses that write and every later one on the thread, naming each change since the read, or
 * that the session never read it. A tracker with no whole read stops every guarded write, as nothing can show the
 * thread fresh. Each write it lets through and the tracker takes moves the mark by what the write did (a comment one
 * more, the new body, the labels added), so the session's own writes never refuse its next one while anyone else's
 * change does. A write on no thread (opening an issue or a discussion, making a label), the issue fields (the status
 * push's, which no issue command writes) and every read pass straight through.
 */
export class StaleGuardTracker {
    name;
    fields;
    search;
    clocks;
    threadReads;
    reopen;
    renames;
    discussions;
    commentEdits;
    commentReads;
    transfers;
    removeSubIssue;
    inner;
    seen;
    now;
    checks = new Map();
    marks = new Map();
    /** `seen` is the session's marks by ref (SeenStore.marks); `now` the time a mark it keeps is dated. */
    constructor(inner, seen, now) {
        this.name = inner.name;
        this.inner = inner;
        this.seen = seen;
        this.now = now;
        if (inner.fields !== undefined) {
            this.fields = inner.fields;
        }
        if (inner.search !== undefined) {
            this.search = inner.search;
        }
        if (inner.clocks !== undefined) {
            this.clocks = inner.clocks;
        }
        if (inner.threadReads !== undefined) {
            this.threadReads = inner.threadReads;
        }
        if (inner.commentReads !== undefined) {
            this.commentReads = inner.commentReads;
        }
        if (inner.renames !== undefined) {
            this.renames = inner.renames;
        }
        if (inner.discussions !== undefined) {
            this.discussions = inner.discussions;
        }
        const reopen = inner.reopen;
        if (reopen !== undefined) {
            this.reopen = {
                reopenIssue: (target) => this.guarded(target, () => reopen.reopenIssue(target), (mark) => ({ ...mark, state: 'open' })),
            };
        }
        const transfers = inner.transfers;
        if (transfers !== undefined) {
            this.transfers = { transferIssue: (target, toRepo) => this.guardedMove(target, () => transfers.transferIssue(target, toRepo)) };
        }
        const edits = inner.commentEdits;
        if (edits !== undefined) {
            // A mark counts comments and keeps no comment's text, so an edit moves nothing; it still needs the thread fresh.
            this.commentEdits = {
                commentId: (text) => edits.commentId(text),
                commentOf: (target, id) => edits.commentOf(target, id),
                editComment: (target, id, body) => this.guarded(target, () => edits.editComment(target, id, body), (mark) => mark),
            };
        }
        const remove = inner.removeSubIssue?.bind(inner);
        if (remove !== undefined) {
            // A link is no field of the mark, so it moves nothing; it still needs the thread fresh.
            this.removeSubIssue = (parent, childId) => this.guarded(parent, () => remove(parent, childId), (mark) => mark);
        }
    }
    /**
     * Whether this run may write on `target`: undefined when the thread is as the session read it, else why not. Read
     * once per run; a command that writes elsewhere first (the register) asks before it, so a refusal writes nothing.
     */
    async check(target) {
        const checked = await this.checked(target);
        return 'reason' in checked ? checked : undefined;
    }
    /** The marks to keep for the session: each thread this run checked fresh, after its writes, dated now. */
    kept() {
        return [...this.marks].map(([ref, mark]) => ({ ref, at: this.now, mark }));
    }
    checked(target) {
        const ref = seenRef(target);
        const known = this.checks.get(ref);
        if (known !== undefined) {
            return known;
        }
        const check = this.firstCheck(target, ref);
        this.checks.set(ref, check);
        return check;
    }
    async firstCheck(target, ref) {
        const shown = targetText(target);
        const reads = this.inner.threadReads;
        if (reads === undefined) {
            return { kind: 'failed', reason: `${this.inner.name} cannot read a thread whole (tracker.threadReads), so no write on ${shown} can be checked as you read it` };
        }
        const read = await reads.threadRead(target);
        if (read.kind === 'missing') {
            return { kind: 'failed', reason: `found no ${shown} to check it is as you read it` };
        }
        if (read.kind === 'failed') {
            return { kind: 'failed', reason: `could not read ${shown} to check it is as you read it: ${read.reason}` };
        }
        const now = markOf(read.read);
        const check = staleCheck(this.seen.get(ref), now);
        if (check.kind === 'unread') {
            return { kind: 'stale', reason: `this session has not read ${shown}: run teamrig issue read ${shown}, then write again` };
        }
        if (check.kind === 'changed') {
            return { kind: 'stale', reason: `${shown} changed since your read (${check.changes.join('; ')}): run teamrig issue read ${shown}, then write again` };
        }
        this.marks.set(ref, now);
        return now;
    }
    /** Runs `write` once the thread checks fresh, then moves its mark by `effect` when the tracker took it. */
    async guarded(target, write, effect) {
        const checked = await this.checked(target);
        if ('reason' in checked) {
            return { kind: 'failed', reason: checked.reason };
        }
        const end = await write();
        const ref = seenRef(target);
        const mark = this.marks.get(ref);
        if (end.kind === 'done' && mark !== undefined) {
            this.marks.set(ref, effect(mark));
        }
        return end;
    }
    /**
     * Runs a move once the thread checks fresh. A stale thread is refused, as nothing was written; a move the tracker
     * took drops the thread's mark, as the issue is no longer at that place and its new one holds no read yet.
     */
    async guardedMove(target, move) {
        const checked = await this.checked(target);
        if ('reason' in checked) {
            return { kind: 'refused', reason: checked.reason };
        }
        const end = await move();
        if (end.kind === 'moved') {
            this.marks.delete(seenRef(target));
        }
        return end;
    }
    comment(target, body) {
        return this.guarded(target, () => this.inner.comment(target, body), (mark) => ({ ...mark, comments: mark.comments + 1 }));
    }
    editBody(target, body) {
        return this.guarded(target, () => this.inner.editBody(target, body), (mark) => ({ ...mark, bodyHash: postHash(body) }));
    }
    close(target, reason, duplicateId) {
        return this.guarded(target, () => this.inner.close(target, reason, duplicateId), (mark) => ({ ...mark, state: 'closed' }));
    }
    addLabels(target, labels) {
        return this.guarded(target, () => this.inner.addLabels(target, labels), (mark) => ({ ...mark, labels: added(mark.labels, labels) }));
    }
    removeLabel(target, label) {
        return this.guarded(target, () => this.inner.removeLabel(target, label), (mark) => ({ ...mark, labels: taken(mark.labels, label) }));
    }
    assign(target, logins) {
        return this.guarded(target, () => this.inner.assign(target, logins), (mark) => ({ ...mark, assignees: added(mark.assignees, logins) }));
    }
    unassign(target, login) {
        return this.guarded(target, () => this.inner.unassign(target, login), (mark) => ({ ...mark, assignees: taken(mark.assignees, login) }));
    }
    /** A link is no field of the mark, so it moves nothing; it still needs the thread fresh. */
    addSubIssue(parent, childId) {
        return this.guarded(parent, () => this.inner.addSubIssue(parent, childId), (mark) => mark);
    }
    addBlockedBy(target, blockerId) {
        return this.guarded(target, () => this.inner.addBlockedBy(target, blockerId), (mark) => mark);
    }
    reach(repo, use) {
        return this.inner.reach(repo, use);
    }
    list(repo, closedSince, request) {
        return request === undefined ? this.inner.list(repo, closedSince) : this.inner.list(repo, closedSince, request);
    }
    open(draft) {
        return this.inner.open(draft);
    }
    issueId(target) {
        return this.inner.issueId(target);
    }
    thread(target) {
        return this.inner.thread(target);
    }
    newComments(target, since) {
        return this.inner.newComments(target, since);
    }
    labelName(label) {
        return this.inner.labelName(label);
    }
    labelExists(repo, label) {
        return this.inner.labelExists(repo, label);
    }
    createLabel(repo, label) {
        return this.inner.createLabel(repo, label);
    }
    issueLabels(target) {
        return this.inner.issueLabels(target);
    }
    assigneeExists(repo, login) {
        return this.inner.assigneeExists(repo, login);
    }
    viewer(repo) {
        return this.inner.viewer(repo);
    }
    assignableOn(target, login) {
        return this.inner.assignableOn(target, login);
    }
    links(repo) {
        return this.inner.links(repo);
    }
    watch(repo, marks) {
        return this.inner.watch(repo, marks);
    }
}
/** `names` added to the sorted `list`, each only when no name on it matches whatever the case (the host's matching). */
function added(list, names) {
    const out = [...list];
    for (const name of names) {
        if (!out.some((one) => one.toLowerCase() === name.toLowerCase())) {
            out.push(name);
        }
    }
    return out.sort();
}
function taken(list, name) {
    return list.filter((one) => one.toLowerCase() !== name.toLowerCase());
}
