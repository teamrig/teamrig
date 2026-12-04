import { servedRefOf } from "./ref.js";
import { ServedText } from "./text.js";
/**
 * The `replies` document's body. Title and author are the tracker's, so they are served as outside text. A cut names
 * its reply by ref, unless the ref is what was cut: then by its place, `row <n>`, so the cut never repeats it.
 */
export function repliesBody(input) {
    const served = new ServedText(input.shapes);
    const replies = input.rows.map((row, index) => servedReply(row, served.wouldCut(row.ref) ? `row ${index + 1}` : row.ref, served, input.connectors));
    return { replies, cuts: served.cuts };
}
function servedReply(row, record, served, connectors) {
    return {
        ref: servedRefOf(served, record, row.ref, connectors),
        kind: row.kind,
        title: served.marked(record, 'title', row.title, 'outside'),
        author: served.marked(record, 'author', row.author, 'outside'),
        active: row.active,
        owner: row.owner,
        assignedTo: row.assignedTo,
        answerer: row.answerer,
        waitingSince: new Date(row.since).toISOString(),
        due: new Date(row.due).toISOString(),
    };
}
