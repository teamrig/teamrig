import { RegisterFold } from "./fold.js";
/**
 * What a call is about. `order` is a task the owner asked for; `decision` the owner's answer to a card; `approval` a
 * verdict on an approval wait; the rest are task fields a leader changed on a task it does not own.
 */
export const CALL_CATEGORIES = ['order', 'decision', 'approval', 'priority', 'dates', 'scope', 'budget'];
/** The fields each category of a leader's call watches; any other field (a title, a size) is no call. */
const FIELD_CATEGORIES = new Map([
    ['priority', 'priority'],
    ['pin', 'priority'],
    ['critical', 'priority'],
    ['due', 'dates'],
    ['week', 'dates'],
    ['owner', 'scope'],
    ['goals', 'scope'],
    ['after', 'scope'],
    ['workClass', 'budget'],
    ['exempt', 'budget'],
]);
function fieldText(field, value) {
    if (value === undefined || value === null || value === false) {
        return null;
    }
    if (value === true) {
        return 'yes';
    }
    if (typeof value === 'number') {
        return field === 'priority' ? `p${value}` : String(value);
    }
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.length === 0 ? null : value.join(', ');
    }
    return null;
}
/** The fields an update changed that a call watches, each with its category, from the task before it. */
function changedFields(before, changes) {
    return [...FIELD_CATEGORIES].flatMap(([name, category]) => {
        if (!(name in changes)) {
            return [];
        }
        const from = fieldText(name, before[name]);
        const to = fieldText(name, changes[name]);
        return from === to ? [] : [{ name, field: name, category, from, to }];
    });
}
class CallReader {
    input;
    setters = new Map();
    constructor(input) {
        this.input = input;
    }
    rows() {
        const fold = new RegisterFold({ tasks: this.input.atStart, orphans: 0, nextId: 'T1', moved: new Map() });
        return this.input.events.flatMap((event) => {
            const before = fold.task(event.id);
            if (!fold.apply(event)) {
                return [];
            }
            const after = fold.task(event.id);
            const inWindow = this.inWindow(event.at);
            const rows = inWindow ? this.rowsOf(event, before, after) : [];
            this.noteSetters(event);
            return rows;
        });
    }
    inWindow(at) {
        const time = Date.parse(at);
        return time >= this.input.since && time <= this.input.until;
    }
    kindOf(by) {
        if (by === this.input.ownerSource) {
            return 'owner';
        }
        return this.input.isLeader(by) ? 'lead' : undefined;
    }
    rowsOf(event, before, after) {
        switch (event.type) {
            case 'create':
                return this.orderOf(event.id, event.at, event.by, event.task);
            case 'update':
                return before === undefined ? [] : this.updateRows(event, before);
            case 'status':
                return before === undefined || after === undefined ? [] : this.statusRows(event, before);
            case 'moved':
            case 'imported':
                return [];
        }
    }
    orderOf(task, at, by, fields) {
        if (fields.source !== this.input.ownerSource) {
            return [];
        }
        return [{ task, at, by, kind: 'owner', category: 'order', changes: [], why: null, ownerSet: false }];
    }
    updateRows(event, before) {
        const { id: task, at, by, note: why } = event;
        const rows = [];
        if (event.decided === true) {
            // A leader answering its own decision wait (T4325) settles scope; any other Decided is the owner's answer.
            const own = event.decidedOf !== undefined;
            const kind = own ? this.kindOf(by) : 'owner';
            if (kind !== undefined) {
                rows.push({ task, at, by, kind, category: own ? 'scope' : 'decision', changes: [], why, ownerSet: own && this.ownerAsked(before) });
            }
        }
        const kind = this.kindOf(by);
        if (kind === undefined) {
            return rows;
        }
        if (event.verdict !== undefined) {
            rows.push({ task, at, by, kind, category: 'approval', changes: [{ field: 'verdict', from: null, to: event.verdict }], why, ownerSet: false });
        }
        if (kind === 'lead' && before.owner === by) {
            return rows;
        }
        const fields = changedFields(before, event.changes);
        const categories = [...new Set(fields.map((change) => change.category))];
        return [
            ...rows,
            ...categories.map((category) => {
                const own = fields.filter((change) => change.category === category);
                const ownerSet = kind === 'lead' && (this.ownerAsked(before) || own.some((change) => this.setters.get(task)?.get(change.name) === this.input.ownerSource));
                return { task, at, by, kind, category, changes: own.map(({ field, from, to }) => ({ field, from, to })), why, ownerSet };
            }),
        ];
    }
    statusRows(event, before) {
        const { id: task, at, by, note: why } = event;
        const lead = `${this.input.ownerSource} decided:`;
        const askedOwner = before.waits.some((reason) => (reason.kind === 'decision' || reason.kind === 'approval') && reason.who === this.input.ownerSource);
        if (askedOwner && why !== null && why.trimStart().startsWith(lead)) {
            return [{ task, at, by, kind: 'owner', category: 'decision', changes: [], why, ownerSet: false }];
        }
        const kind = this.kindOf(by);
        if (event.status !== 'dropped' || before.status === 'dropped' || kind === undefined || (kind === 'lead' && before.owner === by)) {
            return [];
        }
        const change = { field: 'status', from: before.status, to: 'dropped' };
        return [{ task, at, by, kind, category: 'scope', changes: [change], why, ownerSet: kind === 'lead' && this.ownerAsked(before) }];
    }
    ownerAsked(task) {
        return task.source === this.input.ownerSource;
    }
    noteSetters(event) {
        if (event.type !== 'update') {
            return;
        }
        const set = this.setters.get(event.id) ?? new Map();
        for (const name of FIELD_CATEGORIES.keys()) {
            if (name in event.changes) {
                set.set(name, event.by);
            }
        }
        this.setters.set(event.id, set);
    }
}
/**
 * Every decision and call in the window, oldest first: the owner's orders, decisions and edits, and each leader's
 * approvals and its changes to the priority, dates, scope or budget of a task it does not own. An update that changes
 * fields of several categories gives one row per category. A decision is counted where it was recorded: a Decided
 * update, or a status whose note starts `<owner> decided:` on a task that waited on the owner (the meeting's way).
 */
export function callRows(input) {
    return new CallReader(input).rows();
}
/**
 * The leaders' calls a write made with no note on a task the owner asked for (T5682): those the owner overview and the
 * meeting's agenda show marked `!` with `why: none given`, so `update` warns the leader as it writes (only a task's
 * owner sets its status, so a leader's drop never comes through `set`). Read from the write alone, so a field the
 * owner set last on a task someone else asked for is left to the overview, which replays the window: finding it here
 * would replay the task's whole history on every write.
 */
export function notelessOwnerCalls(write, ownerSource, isLeader) {
    return callRows({
        atStart: new Map([[write.before.id, write.before]]),
        events: write.events,
        since: Number.NEGATIVE_INFINITY,
        until: Number.POSITIVE_INFINITY,
        ownerSource,
        isLeader,
    }).filter((row) => row.kind === 'lead' && row.ownerSet && row.why === null);
}
