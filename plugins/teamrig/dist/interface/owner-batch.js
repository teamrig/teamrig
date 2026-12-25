import { MS_PER_DAY, parseDeadline } from "../core/time.js";
import { cardLabel, unblockedBy } from "../meeting/decision-order.js";
import { auditOf } from "../register/hand-step.js";
import { deferredUntil } from "../register/owner-waits.js";
import { servedCard } from "./card.js";
import { servedDue, servedNeed } from "./plan.js";
import { servedWait } from "./tasks.js";
import { ServedText } from "./text.js";
/**
 * The `owner-batch` document's body: the batch's waits served group by group in the batch's own order, so a reader
 * re-sorts nothing. It makes its own `ServedText`, so `cuts` lists this document's cuts and no other's.
 */
export function ownerBatchBody(input) {
    const { batch, now } = input;
    const served = new ServedText(input.shapes);
    const serve = (waits) => waits.map((wait) => servedOwnerWait(wait, served));
    const body = {
        pending: serve(batch.pending),
        overdue: serve(batch.overdue),
        weekly: serve(batch.weekly),
        dedicated: serve(batch.dedicated),
        later: serve(batch.later),
    };
    const turns = [...turnsOf(batch, now)].filter((at) => Number.isFinite(at) && at > now);
    return {
        at: new Date(now).toISOString(),
        validUntil: turns.length === 0 ? null : new Date(Math.min(...turns)).toISOString(),
        askedBy: input.askedBy,
        improvementsDay: batch.improvementsDay,
        trigger: batch.trigger === undefined ? null : servedTrigger(batch.trigger),
        nextBatchAt: batch.nextAt === undefined ? null : new Date(batch.nextAt).toISOString(),
        ...body,
        cuts: served.cuts,
    };
}
function servedOwnerWait({ task, team, tree }, served) {
    const key = cardLabel(team, task.id);
    const until = deferredUntil(task, tree.context);
    return {
        key,
        id: task.id,
        team: team ?? null,
        owner: task.owner,
        status: task.status,
        waits: task.waits.map(servedWait),
        due: servedDue(task.id, tree),
        // Its texts are scanned under the batch's key, so a cut names `web/T5` apart from the reader's own `T5`.
        card: task.card === null ? null : { ...servedCard(served, key, task.card, task.securityVerdict), run: servedRun(task.card.run, task.audits) },
        frees: unblockedBy(task, tree)
            .filter((freed) => freed.id !== task.id)
            .map((freed) => servedNeed(freed.id, tree)),
        later: until === undefined ? null : { until, at: parseDeadline(until, tree.zone)?.toISOString() ?? null },
    };
}
/** A run file by its last part, on either OS's separator, and the sha256 an audit on the task pins it at; null for no run, or one whose path names no file. */
function servedRun(run, audits) {
    const file = run?.split(/[\\/]+/).findLast((part) => part !== '');
    return run === undefined || file === undefined ? null : { file, sha256: auditOf(audits, run)?.sha256 ?? null };
}
function servedTrigger(trigger) {
    switch (trigger.kind) {
        case 'deadline':
            return { kind: 'deadline', key: cardLabel(trigger.team, trigger.task.id), at: new Date(trigger.due).toISOString() };
        case 'count':
            return { kind: 'count', pending: trigger.pending, batchAt: trigger.batchAt };
        case 'time':
            return { kind: 'time', at: new Date(trigger.at).toISOString() };
    }
}
/**
 * The moments the batch may turn at with no file moving: the next batch time, the next UTC midnight (the
 * Improvements day), each wait's effective due, and each put-off card's time. A moment that turns nothing only costs
 * a reader one early read.
 */
function* turnsOf(batch, now) {
    if (batch.nextAt !== undefined) {
        yield batch.nextAt;
    }
    yield (Math.floor(now / MS_PER_DAY) + 1) * MS_PER_DAY;
    for (const { task, tree } of [...batch.pending, ...batch.overdue, ...batch.weekly, ...batch.dedicated, ...batch.later]) {
        yield tree.dueTime(task) ?? Number.NaN;
        const until = deferredUntil(task, tree.context);
        yield until === undefined ? Number.NaN : (parseDeadline(until, tree.zone)?.getTime() ?? Number.NaN);
    }
}
