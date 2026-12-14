import { ServedText } from "./text.js";
/**
 * The `decisions` document's body. Every text is scanned; a cut names a call by its task's id, a hold by its kind,
 * session and time (`stop:alpha:2030-01-07T10:00:00.000Z`).
 */
export function decisionsBody(input) {
    const served = new ServedText(input.shapes);
    const calls = input.rows.map((row) => servedCall(row, input.tasks.get(row.task), served, input.connectors));
    const inWindow = (at) => at >= input.since && at <= input.until;
    const holds = [
        ...input.budgetCuts.filter((cut) => inWindow(cut.at)).map((cut) => holdOf(cut, cut.stop ? 'stop' : 'cut', null)),
        ...input.lifts.filter((lift) => inWindow(lift.at)).map((lift) => holdOf(lift, 'lift', lift)),
    ]
        .sort((a, b) => a.at - b.at)
        .map((hold) => servedHold(hold, served));
    return {
        since: new Date(input.since).toISOString(),
        until: new Date(input.until).toISOString(),
        meetingEnded: input.meetingEnded === null ? null : new Date(input.meetingEnded).toISOString(),
        calls,
        holds,
        cuts: served.cuts,
    };
}
function holdOf(given, kind, lift) {
    return { session: given.session, group: lift?.group ?? false, kind, at: given.at, by: given.by, endsAt: given.endsAt, lift, reason: given.reason };
}
/** A hold names its call by kind, session and time, as no task id is there to name it by. */
function servedHold(hold, served) {
    const at = new Date(hold.at).toISOString();
    return {
        session: hold.session,
        group: hold.group,
        kind: hold.kind,
        at,
        by: hold.by,
        endsAt: new Date(hold.endsAt).toISOString(),
        partPct: hold.lift?.partPct ?? null,
        stopPct: hold.lift?.stopPct ?? null,
        why: served.plainOrNull(`${hold.kind}:${hold.session}:${at}`, 'why', hold.reason === '' ? null : hold.reason),
    };
}
function servedCall(row, task, served, connectors) {
    const record = row.task;
    const imported = task !== undefined && connectors.some((connector) => connector.id === task.source);
    return {
        task: row.task,
        title: task === undefined ? null : served.marked(record, 'title', task.title, imported ? 'outside' : 'team'),
        at: new Date(row.at).toISOString(),
        by: row.by,
        kind: row.kind,
        category: row.category,
        changes: row.changes.map(({ field, from, to }) => ({
            field,
            from: served.plainOrNull(record, `changes.${field}.from`, from),
            to: served.plainOrNull(record, `changes.${field}.to`, to),
        })),
        why: served.plainOrNull(record, 'why', row.why),
        ownerSet: row.ownerSet,
        outcome: task?.status ?? null,
    };
}
