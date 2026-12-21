import { withAudit } from "./hand-step.js";
import { namesApprovedHead, namesUnapprovedCommit } from "./head-sha.js";
import { WAIT_STATUSES } from "./model.js";
import { namesNewWait, sameWait } from "./waits.js";
/** The trail of a task that never asked for an approval. */
export const NO_APPROVALS = { asked: [], decided: null };
/** `trail` with the approvals `waits` ask for added to what it asked. */
function askedIn(trail, waits) {
    const named = waits.flatMap((reason) => (reason.kind === 'approval' ? [reason.who] : []));
    const asked = [...new Set([...trail.asked, ...named])];
    return asked.length === trail.asked.length ? trail : { ...trail, asked };
}
/** Who each approval wait of `held` named that `left` no longer holds: the approvals a Decided gave. */
function approvalsDropped(held, left) {
    return held.flatMap((reason) => (reason.kind === 'approval' && !left.some((kept) => sameWait(kept, reason)) ? [reason.who] : []));
}
/** The numeric part of a task id (`T12` → 12). */
export function taskNumber(id) {
    return Number(id.slice(1));
}
/**
 * Replays events in write order, one at a time. A task's state depends on its own events only, so
 * replaying one task's events gives the same task as replaying the whole log: a compaction keeps the
 * events of the tasks it keeps and nothing else (compaction.ts). A moved event takes its task out of the
 * register: the id is the other team's from then on, and any event on it here is an orphan, a create too.
 */
export class RegisterFold {
    tasks;
    moved;
    orphans;
    maxId;
    /**
     * `from`: the state to go on from (its tasks are copied, never changed). `seenIds` are ids found on
     * lines that did not parse (damaged or newer records): they still count towards the next id, so an
     * id is never handed out twice.
     */
    constructor(from, seenIds = []) {
        this.tasks = new Map(from?.tasks);
        this.moved = new Map(from?.moved);
        this.orphans = from?.orphans ?? 0;
        const floor = from === undefined ? 0 : taskNumber(from.nextId) - 1;
        this.maxId = seenIds.reduce((max, id) => Math.max(max, taskNumber(id)), floor);
    }
    /** Applies one event; false when it names no task, creates one twice or names one that moved: an orphan, counted and ignored. */
    apply(event) {
        this.maxId = Math.max(this.maxId, taskNumber(event.id));
        if (this.moved.has(event.id)) {
            return this.orphan();
        }
        const current = this.tasks.get(event.id);
        if (event.type === 'create') {
            if (current !== undefined) {
                return this.orphan();
            }
            this.tasks.set(event.id, created(event.id, event.task, event.at, event.by));
            return true;
        }
        if (current === undefined) {
            return this.orphan();
        }
        if (event.type === 'moved') {
            this.tasks.delete(event.id);
            this.moved.set(event.id, event.to);
            return true;
        }
        if (event.type === 'imported') {
            this.tasks.set(event.id, imported(current, event));
            return true;
        }
        this.tasks.set(event.id, event.type === 'status' ? withStatus(current, event) : withChanges(current, event));
        return true;
    }
    /**
     * One task as the events so far left it; undefined for an id never created here, or one that moved. A replay that
     * reads each task before and after its events asks this, as {@link state} copies the whole register each time.
     */
    task(id) {
        return this.tasks.get(id);
    }
    /** The state so far. Its maps are copies, so later events never change a state already handed out. */
    state() {
        return { tasks: new Map(this.tasks), orphans: this.orphans, nextId: `T${this.maxId + 1}`, moved: new Map(this.moved) };
    }
    orphan() {
        this.orphans += 1;
        return false;
    }
}
/** Replays events in write order, from an empty register or from `from`; `seenIds` as in RegisterFold. */
export function foldEvents(events, seenIds = [], from) {
    const fold = new RegisterFold(from, seenIds);
    events.forEach((event) => fold.apply(event));
    return fold.state();
}
function created(id, fields, at, by) {
    return {
        ...fields,
        id,
        status: 'open',
        descriptionCut: null,
        note: null,
        evidence: null,
        skill: null,
        waits: [],
        card: null,
        answer: null,
        decided: null,
        approvals: NO_APPROVALS,
        proof: null,
        watch: null,
        reparks: 0,
        followups: [],
        review: {},
        sizeBase: null,
        audits: [],
        securityVerdict: null,
        startedAt: null,
        createdAt: at,
        createdBy: by,
        updatedAt: at,
        updatedBy: by,
        assignedAt: at,
        statusAt: at,
        inProgressMs: 0,
        waitsAt: at,
        priorityAt: at,
        ownerSeenAt: by === fields.owner ? at : null,
    };
}
/**
 * The answer a status keeps: an approval, when the task stays waiting and names the approved wait again. A new hold
 * behind another task or a time (T2117) keeps it while its note names no commit the approval's note does not, and
 * `check` flags the task READY once the hold clears, the owner's wake to merge. The same waits set again keep it only
 * when the note names the approved head (T3044, T3094): say a merge a classifier
 * refused, logged with the head. A restated wait with no head in its note reads as "new head ready, please
 * re-approve", the way to ask anew, so it clears the answer and the lead is asked; a note naming another head is a new
 * ask too, as `ship.ts merge` takes only the head the answer's note names. A decision or approval of someone other
 * than the approver, say the owner's hand step before the merge (T7126), holds the task the same way and keeps it: the
 * approver is asked nothing new and the head is unchanged. Any other status, a new decision or approval of the
 * approver, or a declined answer clears it.
 */
function keptAnswer(task, status, waits, note) {
    const { answer } = task;
    if (answer === null || answer.verdict !== 'approved' || status !== 'waiting' || task.status !== 'waiting') {
        return null;
    }
    const approved = { kind: 'approval', who: answer.by };
    const holds = [task.waits, waits].every((each) => each.some((reason) => sameWait(reason, approved)));
    const added = waits.filter((reason) => !task.waits.some((held) => sameWait(held, reason)));
    const sameHead = added.length === 0 ? namesApprovedHead(note, answer.note) : !namesUnapprovedCommit(note, answer.note);
    return holds && sameHead && added.every((reason) => holdsBeside(reason, answer.by)) ? answer : null;
}
/** True when `reason` holds an approved task without asking its approver (`by`) anything new: a task, a time, or another person's step. */
function holdsBeside(reason, by) {
    return reason.kind === 'task' || reason.kind === 'time' || reason.who !== by;
}
/** The statuses that end the step an approval was for: the change merged and waits on its proof, landed, or was given up. */
const STEP_ENDS = ['verifying', 'done', 'dropped'];
/**
 * The approval a status change would clear before its step ends (T3207): a set that only records progress, such as
 * in-progress with a note once the approved merge is queued, clears the approval as any new status does, and the merge
 * is then refused. Null when the task holds no approval, the status ends its step, or it keeps the answer (`keptAnswer`,
 * which reads the set's note for a head the approval does not name).
 */
export function droppedApproval(task, status, waits, note) {
    const { answer } = task;
    if (answer === null || answer.verdict !== 'approved' || STEP_ENDS.includes(status)) {
        return null;
    }
    return keptAnswer(task, status, waits, note) === null ? answer : null;
}
function withStatus(task, event) {
    const waits = WAIT_STATUSES.includes(event.status) ? (event.waits ?? []) : [];
    const answer = keptAnswer(task, event.status, waits, event.note);
    return {
        ...task,
        status: event.status,
        statusAt: event.status === task.status ? task.statusAt : event.at,
        inProgressMs: event.status === task.status ? task.inProgressMs : timeInProgress(task, Date.parse(event.at)),
        waitsAt: namesNewWait(task.answer === null || answer !== null ? task.waits : [], waits) ? event.at : task.waitsAt,
        note: event.note,
        evidence: event.evidence ?? task.evidence,
        skill: event.skill,
        waits,
        card: WAIT_STATUSES.includes(event.status) ? (event.card ?? null) : null,
        answer,
        decided: null,
        approvals: askedIn(task.approvals, waits),
        proof: event.status === 'verifying' ? (event.proof ?? null) : null,
        watch: event.status === 'done' ? (event.watch ?? null) : null,
        reparks: reparksAfter(task, event),
        followups: event.followups === undefined ? task.followups : [...new Set([...task.followups, ...event.followups])],
        review: event.review === undefined ? task.review : { ...task.review, ...event.review },
        startedAt: task.startedAt ?? (event.status === 'in-progress' || event.status === 'verifying' ? event.at : null),
        updatedAt: event.at,
        updatedBy: event.by,
        ownerSeenAt: event.by === task.owner ? event.at : task.ownerSeenAt,
    };
}
/**
 * The milliseconds the task has spent in progress up to `at` (T5043): the stretches before its current status, plus the
 * current one while it is in progress. A clock that went back before the status change counts the current stretch as 0.
 */
export function timeInProgress(task, at) {
    return task.status === 'in-progress' ? task.inProgressMs + Math.max(0, at - Date.parse(task.statusAt)) : task.inProgressMs;
}
/** True when setting `status` with `waits` re-parks the task's proof, as {@link Task.reparks} counts it. */
export function isRepark(task, status, waits) {
    return status === 'verifying' && task.status === 'verifying' && task.waits.length > 0 && namesNewWait(task.waits, waits);
}
function reparksAfter(task, event) {
    if (event.status !== 'verifying') {
        return 0;
    }
    return isRepark(task, event.status, event.waits ?? []) ? task.reparks + 1 : task.reparks;
}
/**
 * A task a team import carried here (T5950): what was audited, asked or answered on the old machine is cleared, as
 * its audits pin bytes the import rewrote and its card, decision, approval and verdict were given there; its status
 * and waits stay, so the task asks anew.
 */
function imported(task, { at, by }) {
    return { ...task, audits: [], card: null, answer: null, decided: null, securityVerdict: null, updatedAt: at, updatedBy: by, ownerSeenAt: by === task.owner ? at : task.ownerSeenAt };
}
/**
 * An update's note from the task's owner is its note from then on, as a restated one on `set` is, so show and the
 * waiting text print it at once; a note from any other session adds context to the history only, since the note a
 * task shows is its owner's (T630). An update with a `verdict` is the lead's answer to the task's approval wait, its
 * note what the lead checked (T684). An update's `waits` (a Later, T1295, or a Decided, T1366) replace a waiting or
 * verifying task's, so the time the owner put it off to is one of its waits, or the owner's wait is gone; a Decided
 * marks the task `decided`. On a task in any other status they mean nothing. A pin holds for the owner it was set for:
 * handing the task on clears it, unless the same update pins it (T637). An update that gives a size, or clears it,
 * gives its size base too (T649). An update with an `audit` pins a hand step file for the task, by the session that
 * wrote it (T2312). An update that gives a description, or clears it, ends the mark of a cut one (T4781): the task
 * holds its text whole again. An update's `card` (#3699) replaces a waiting or verifying task's card, its waits kept.
 */
function withChanges(task, { changes, note, at, by, verdict, waits, decided, decidedOf, ownerProof, answer: ownerAnswer, sizeBase, audit, securityVerdict, card }) {
    const priorityAt = changes.priority === undefined || changes.priority === task.priority ? task.priorityAt : at;
    const shown = note !== null && by === task.owner ? note : task.note;
    const answer = verdict === undefined ? task.answer : { verdict, by, at, note };
    const waitable = WAIT_STATUSES.includes(task.status);
    const kept = waits !== undefined && waitable ? waits : task.waits;
    const decision = decided === true && waitable
        ? {
            by,
            at,
            note,
            ...(decidedOf === undefined ? {} : { of: decidedOf }),
            ...(ownerProof === undefined ? {} : { ownerProof }),
            ...(ownerAnswer === undefined ? {} : { answer: ownerAnswer }),
        }
        : task.decided;
    const cleared = decided === true && waitable ? approvalsDropped(task.waits, kept) : [];
    const asked = waits !== undefined && waitable ? askedIn(task.approvals, kept) : task.approvals;
    const approvals = cleared.length > 0 && decision !== null ? { ...asked, decided: { ...decision, cleared } } : asked;
    const base = changes.size === undefined ? task.sizeBase : (sizeBase ?? null);
    const next = {
        ...task,
        ...changes,
        descriptionCut: changes.description === undefined ? task.descriptionCut : null,
        note: shown,
        answer,
        decided: decision,
        approvals,
        waits: kept,
        card: card !== undefined && waitable ? card : task.card,
        waitsAt: namesNewWait(task.waits, kept) ? at : task.waitsAt,
        sizeBase: base,
        audits: audit === undefined ? task.audits : withAudit(task.audits, { ...audit, by, at }),
        securityVerdict: securityVerdict === undefined ? task.securityVerdict : { ...securityVerdict, by, at },
        updatedAt: at,
        updatedBy: by,
        priorityAt,
    };
    if (next.owner !== task.owner) {
        return { ...next, pin: changes.pin ?? null, assignedAt: at, ownerSeenAt: by === next.owner ? at : null };
    }
    return { ...next, ownerSeenAt: by === next.owner ? at : task.ownerSeenAt };
}
