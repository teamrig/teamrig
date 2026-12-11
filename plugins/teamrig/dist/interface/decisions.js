import { ServedText } from "./text.js";
/** The `decisions` document's body. Every text is scanned and a cut names its call by the task's id. */
export function decisionsBody(input) {
    const served = new ServedText(input.shapes);
    const calls = input.rows.map((row) => servedCall(row, input.tasks.get(row.task), served, input.connectors));
    return {
        since: new Date(input.since).toISOString(),
        until: new Date(input.until).toISOString(),
        meetingEnded: input.meetingEnded === null ? null : new Date(input.meetingEnded).toISOString(),
        calls,
        cuts: served.cuts,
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
