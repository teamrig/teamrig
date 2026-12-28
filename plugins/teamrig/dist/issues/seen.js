import { isRecord, isStringArray } from "../core/guards.js";
import { parseObject, VERSION_FIELD } from "../core/jsonl.js";
import { hashOf } from "../outside-text/hash.js";
export const SEEN_STATE_FORMAT = 1;
export function markOf(read) {
    const { title, body, labels, assignees, ...rest } = read;
    return { ...rest, labels: [...labels].sort(), assignees: [...assignees].sort(), titleHash: hashOf(title), bodyHash: hashOf(body) };
}
/** Each change from `seen` to `now`, in the order a reader weighs them: what was pushed, said, reviewed, then edited. */
export function markChanges(seen, now) {
    const changes = [];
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
function pullChanges(seen, now) {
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
function countChange(what, seen, now) {
    return seen === now ? [] : [`${what} ${seen} -> ${now}`];
}
function setChange(what, seen, now) {
    const added = now.filter((item) => !seen.includes(item)).map((item) => `+${item}`);
    const taken = seen.filter((item) => !now.includes(item)).map((item) => `-${item}`);
    return added.length + taken.length === 0 ? [] : [`${what} ${[...added, ...taken].join(', ')}`];
}
/** The check before a write: one never read is refused as unread, one read and changed since names each change. */
export function staleCheck(seen, now) {
    if (seen === undefined) {
        return { kind: 'unread' };
    }
    const changes = markChanges(seen.mark, now);
    return changes.length === 0 ? { kind: 'fresh' } : { kind: 'changed', changes };
}
/** One session's marks, by ref; a damaged or other-format file, or entry, reads as unread. */
export function parseSeen(text) {
    const record = parseObject(text.trim());
    const list = record?.[VERSION_FIELD] === SEEN_STATE_FORMAT ? record['seen'] : undefined;
    const seen = Array.isArray(list) ? list.flatMap(seenOf) : [];
    return new Map(seen.map((entry) => [entry.ref, entry]));
}
export function formatSeen(seen) {
    return `${JSON.stringify({ [VERSION_FIELD]: SEEN_STATE_FORMAT, seen: [...seen.values()] })}\n`;
}
function seenOf(value) {
    if (!isRecord(value)) {
        return [];
    }
    const { ref, at, mark } = value;
    const read = markIn(mark);
    return typeof ref === 'string' && isCount(at) && read !== undefined ? [{ ref, at, mark: read }] : [];
}
function markIn(value) {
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
function pullIn(value) {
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
function isCount(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
