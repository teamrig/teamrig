import { caseBody, FIELD_MAX, TITLE_MAX } from "./record.js";
/** Who decided a finished task: the owner's own decision on its card, or the owner's request it came from. */
export const OWNER_DECIDER = 'owner';
/** True when the task was done, then opened again, before this done: a reopened task. */
export function wasReopened(statuses) {
    const firstDone = statuses.indexOf('done');
    return firstDone >= 0 && statuses.slice(firstDone + 1, -1).some((status) => status !== 'done' && status !== 'dropped');
}
/**
 * The kind of draft a task set done gets, or undefined for one that gets none. One draft a done, by the first that
 * fits: an incident or bug, then a reopen, then an owner's decision, since a bug's review says the most.
 */
export function doneCaseKind(facts) {
    if (facts.bug) {
        return facts.critical ? 'incident' : 'bug';
    }
    if (wasReopened(facts.statuses)) {
        return 'reopen';
    }
    return facts.ownerDecided ? 'decision' : undefined;
}
/** A text cut to `max` characters, so a long note never makes a header the schema refuses. */
export function cut(text, max) {
    const one = text.replace(/\s+/g, ' ').trim();
    return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}
/** The web links a text names, each once, in order, held to the header's field length. */
export function linksIn(text) {
    const found = text.match(/https?:\/\/[^\s<>()"'`]+/g) ?? [];
    return [...new Set(found.map((link) => link.replace(/[.,;:]+$/, '')))].filter((link) => link.length <= FIELD_MAX);
}
function parts(...texts) {
    return texts
        .filter((text) => text !== null && text !== undefined && text.trim() !== '')
        .map((text) => text.trim())
        .join('\n\n');
}
/**
 * The draft record of a task set done, from its note, evidence and review. `## Why` stays empty: the owning
 * session adds it in the one step that confirms the record (`teamrig case confirm`).
 */
export function doneDraft(task, kind, decidedBy, context, at) {
    const { review } = task;
    const body = {
        Situation: parts(`${task.id}: ${task.title}`, review['cause'] === undefined ? undefined : `Cause: ${review['cause']}`),
        'What was done': parts(task.note, task.evidence === null ? undefined : `Evidence: ${task.evidence}`),
        'What failed': parts(review['how'], review['missedTest'], review['missedMonitor'], review['missedLog']),
        'What changed': parts(review['prevent'], review['harden']),
    };
    return {
        header: {
            kind,
            title: cut(task.title, TITLE_MAX),
            tasks: [task.id],
            links: linksIn(parts(task.note, task.evidence)),
            areas: [],
            decidedBy: cut(decidedBy, FIELD_MAX),
            at,
            context,
            supersedes: [],
        },
        body: caseBody(kind, body),
    };
}
