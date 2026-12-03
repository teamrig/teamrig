import { isNonNegativeInteger, isRecord } from "../core/guards.js";
import { parseOwnerProofRecord } from "../owner-proof/record.js";
import { parseCard } from "./card.js";
import { parseOwnerAnswer } from "./owner-answer.js";
import { parseDescriptionCut } from "./description-cut.js";
import { diskPriority, isApprovalVerdict, parseCompleteTaskFields, parseFollowups, parseSizeBase } from "./events.js";
import { NO_APPROVALS } from "./fold.js";
import { parseAuditPin } from "./hand-step.js";
import { isTaskStatus, TASK_ID } from "./model.js";
import { parseReview } from "./review.js";
import { parseSecurityVerdictPin } from "./security-verdict.js";
import { parseWaits } from "./waits.js";
// No node: import here: the layout reads task lines, and the read entry (src/read) runs without Node's modules.
/**
 * A task's folded state as one line of the snapshot (T4076): the snapshot keeps one such line per task instead of its
 * events, so its size follows the tasks kept, not their history. The line holds the task whole, `{type: 'task', task}`
 * (the task has a `type` of its own), and reads back to exactly the task written. A line missing a field this code
 * folds is no task line: a snapshot written before a new fold field existed is then skipped for the history, which
 * folds it, until the next compaction writes the field. The one exception is `inProgressMs` (#2584): a snapshot
 * written before it existed (before 0.508.0) is only rewritten at the next archive, so skipping it folded the whole
 * history on every read for days. Its absence reads as 0, which only drops in-progress stretches that ended before the
 * snapshot (the current one counts from `statusAt`); `teamrig compact --from-history` restores them exactly. So is
 * `approvals` (T5900): its absence reads as no approval asked, which only forgets asks from before the snapshot.
 */
/** The `type` of a task line. */
export const TASK_LINE_TYPE = 'task';
/**
 * The record a task line holds, under the layout version `v` the snapshot it sits in was written at. Its priority is
 * written as an event line writes it (a blocker as p0 with its mark), since parseTaskLine reads it with the same
 * field parser (T5541).
 */
export function taskLineRecord(v, task) {
    return { v, type: TASK_LINE_TYPE, task: diskPriority(task) };
}
/** True for a record a task line holds, whatever it says of its task. */
export function isTaskLine(record) {
    return record['type'] === TASK_LINE_TYPE;
}
const TEXT_KEYS = ['createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'assignedAt', 'statusAt', 'waitsAt', 'priorityAt'];
const NULLABLE_TEXT_KEYS = ['note', 'evidence', 'skill', 'proof', 'watch', 'startedAt', 'ownerSeenAt'];
function textsOf(record) {
    const texts = { createdAt: '', createdBy: '', updatedAt: '', updatedBy: '', assignedAt: '', statusAt: '', waitsAt: '', priorityAt: '' };
    for (const key of TEXT_KEYS) {
        const value = record[key];
        if (typeof value !== 'string') {
            return `${key} is not text`;
        }
        texts[key] = value;
    }
    return texts;
}
function nullableTextsOf(record) {
    const texts = { note: null, evidence: null, skill: null, proof: null, watch: null, startedAt: null, ownerSeenAt: null };
    for (const key of NULLABLE_TEXT_KEYS) {
        const value = record[key];
        if (value !== null && typeof value !== 'string') {
            return `${key} is neither text nor null`;
        }
        texts[key] = value;
    }
    return texts;
}
/** Who wrote a part and when, as an answer, a decision, an audit and a verdict each carry them. */
function signed(value) {
    const { by, at } = value;
    return typeof by === 'string' && typeof at === 'string' ? { by, at } : undefined;
}
function noteOf(value) {
    const note = value['note'];
    return note === null || typeof note === 'string' ? note : undefined;
}
function parseAnswer(value) {
    if (value === null) {
        return null;
    }
    const by = isRecord(value) ? signed(value) : undefined;
    const note = isRecord(value) ? noteOf(value) : undefined;
    if (!isRecord(value) || by === undefined || note === undefined || !isApprovalVerdict(value['verdict'])) {
        return `bad answer ${JSON.stringify(value)}`;
    }
    return { verdict: value['verdict'], ...by, note };
}
function parseDecided(value) {
    if (value === null) {
        return null;
    }
    const by = isRecord(value) ? signed(value) : undefined;
    const note = isRecord(value) ? noteOf(value) : undefined;
    if (by === undefined || note === undefined) {
        return `bad decision ${JSON.stringify(value)}`;
    }
    const storedAnswer = isRecord(value) ? value['answer'] : undefined;
    const answer = storedAnswer === undefined ? undefined : parseOwnerAnswer(storedAnswer);
    if (typeof answer === 'string') {
        return `bad decision: ${answer}`;
    }
    const storedOf = isRecord(value) ? value['of'] : undefined;
    if (storedOf !== undefined && (typeof storedOf !== 'string' || storedOf === '')) {
        return `bad decision: of is ${JSON.stringify(storedOf)}, not a leader`;
    }
    const answered = { ...(answer === undefined ? {} : { answer }), ...(storedOf === undefined ? {} : { of: storedOf }) };
    const stored = isRecord(value) ? value['ownerProof'] : undefined;
    if (stored === undefined) {
        return { ...by, note, ...answered };
    }
    const ownerProof = parseOwnerProofRecord(stored);
    return typeof ownerProof === 'string' ? `bad decision: ${ownerProof}` : { ...by, note, ownerProof, ...answered };
}
function isTextList(value) {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
/** A task line's approval trail (T5900); absent on a line written before it existed, read as none, see the file comment. */
function parseApprovals(task) {
    if (!Object.hasOwn(task, 'approvals')) {
        return NO_APPROVALS;
    }
    const value = task['approvals'];
    if (!isRecord(value) || !isTextList(value['asked'])) {
        return `bad approvals ${JSON.stringify(value)}`;
    }
    const stored = value['decided'];
    if (stored === null) {
        return { asked: value['asked'], decided: null };
    }
    const decision = parseDecided(stored);
    const cleared = isRecord(stored) ? stored['cleared'] : undefined;
    if (typeof decision === 'string' || decision === null || !isTextList(cleared)) {
        return typeof decision === 'string' ? `bad approvals: ${decision}` : `bad approvals ${JSON.stringify(value)}`;
    }
    return { asked: value['asked'], decided: { ...decision, cleared } };
}
function parseCardOrNull(value) {
    const card = parseCard(value);
    return card ?? null;
}
function parseSizeBaseOrNull(value) {
    return value === null ? null : parseSizeBase(value);
}
function parseAudits(value) {
    if (!Array.isArray(value)) {
        return 'audits is not a list';
    }
    const audits = [];
    for (const item of value) {
        const pin = parseAuditPin(item);
        const by = isRecord(item) ? signed(item) : undefined;
        if (typeof pin === 'string' || by === undefined) {
            return typeof pin === 'string' ? pin : `bad audit ${JSON.stringify(item)}`;
        }
        audits.push({ ...pin, ...by });
    }
    return audits;
}
function parseVerdict(value) {
    if (value === null) {
        return null;
    }
    const pin = parseSecurityVerdictPin(value);
    const by = isRecord(value) ? signed(value) : undefined;
    if (typeof pin === 'string' || by === undefined) {
        return typeof pin === 'string' ? pin : `bad security verdict ${JSON.stringify(value)}`;
    }
    return { ...pin, ...by };
}
/** The task a task line's record holds, or why it holds none. Never throws. */
export function parseTaskLine(record) {
    const task = record['task'];
    if (!isTaskLine(record) || !isRecord(task)) {
        return 'not a task line';
    }
    const { id, status, reparks } = task;
    // Absent on a line written before 0.508.0 (#2584): read as none spent, see the file comment.
    const inProgressMs = Object.hasOwn(task, 'inProgressMs') ? task['inProgressMs'] : 0;
    if (typeof id !== 'string' || !TASK_ID.test(id)) {
        return `id ${JSON.stringify(id)} is not a task id`;
    }
    const problem = (text) => `${id}: ${text}`;
    if (!isTaskStatus(status)) {
        return problem(`status ${JSON.stringify(status)} is not a status`);
    }
    if (!isNonNegativeInteger(reparks)) {
        return problem('reparks is not a count');
    }
    if (!isNonNegativeInteger(inProgressMs)) {
        return problem('inProgressMs is not a count');
    }
    const fields = parseCompleteTaskFields(task);
    if (typeof fields === 'string') {
        return problem(fields);
    }
    const texts = textsOf(task);
    if (typeof texts === 'string') {
        return problem(texts);
    }
    const nullable = nullableTextsOf(task);
    if (typeof nullable === 'string') {
        return problem(nullable);
    }
    const waits = parseWaits(task['waits']);
    if (typeof waits === 'string') {
        return problem(waits);
    }
    const card = parseCardOrNull(task['card']);
    if (typeof card === 'string') {
        return problem(card);
    }
    const answer = parseAnswer(task['answer']);
    if (typeof answer === 'string') {
        return problem(answer);
    }
    const decided = parseDecided(task['decided']);
    if (typeof decided === 'string') {
        return problem(decided);
    }
    const approvals = parseApprovals(task);
    if (typeof approvals === 'string') {
        return problem(approvals);
    }
    const followups = parseFollowups(task['followups']) ?? 'followups is missing';
    if (typeof followups === 'string') {
        return problem(followups);
    }
    const review = parseReview(task['review']) ?? 'review is missing';
    if (typeof review === 'string') {
        return problem(review);
    }
    const sizeBase = parseSizeBaseOrNull(task['sizeBase']);
    if (typeof sizeBase === 'string') {
        return problem(sizeBase);
    }
    const audits = parseAudits(task['audits']);
    if (typeof audits === 'string') {
        return problem(audits);
    }
    const securityVerdict = parseVerdict(task['securityVerdict']);
    if (typeof securityVerdict === 'string') {
        return problem(securityVerdict);
    }
    const descriptionCut = parseDescriptionCut(task['descriptionCut']);
    if (typeof descriptionCut === 'string') {
        return problem(descriptionCut);
    }
    if (descriptionCut !== null && fields.description !== null) {
        return problem('holds a description and the mark of a cut one');
    }
    return { ...fields, id, status, descriptionCut, ...nullable, waits, card, answer, decided, approvals, reparks, inProgressMs, followups, review, sizeBase, audits, securityVerdict, ...texts };
}
