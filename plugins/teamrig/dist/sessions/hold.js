import { formatEndTime } from "../budget/format.js";
import { stringField } from "../core/guards.js";
import { assertWritable, parseJsonl, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
/**
 * A leader's hold on its group (T6838): while it is in force the idle pass neither wakes nor reopens a session under
 * that leader for work it could start, so a team-wide freeze, such as a repository move, holds whatever the budget
 * settings (a budget cut holds nothing under `budget.overAction` `warn`, #922, and is for budget, not a freeze). An
 * urgent line still reopens a held session: it is someone's ask, not work the pass starts. A hold always has an end
 * (`--until`), so a forgotten one never keeps a team asleep; a newer hold of the same leader's group replaces an
 * older one, and `--end` is a hold that ends at once. The leader itself is not held: it gave the hold and runs it.
 */
/** The format of the hold log's records; any other is skipped on read, and a newer one refuses a write. */
export const HOLD_FORMAT = 1;
/**
 * Why `by` may not hold `leader`'s group; undefined when it may: the leader itself, or a leader above it. Only a
 * leader leads a group, so a session that leads none is refused as a target.
 */
export function holdRefusalOf(tree, nameOf, by, leader) {
    if (!tree.isLeader(leader)) {
        return `a hold covers a leader's group, and ${nameOf(leader)} leads none`;
    }
    if (by === leader || tree.leads(by, leader)) {
        return undefined;
    }
    return `${nameOf(leader)}'s group is held only by ${[leader, ...tree.chainOf(leader)].map(nameOf).join(' or ')}`;
}
/** Whether the hold may be given: a hold needs an end still to come, an `--end` takes none. */
export function decideHold(request, zone) {
    const { leader, until, end, reason, by, now } = request;
    if (end) {
        return until === undefined ? { kind: 'hold', hold: { leader, endsAt: now, reason, by, at: now } } : { kind: 'refused', reason: '--end ends the hold now and takes no --until' };
    }
    if (until === undefined) {
        return { kind: 'refused', reason: 'a hold needs its end: --until <HH:MM|date>' };
    }
    if (until <= now) {
        return { kind: 'refused', reason: `--until ${zone.minute(new Date(until))} has passed` };
    }
    return { kind: 'hold', hold: { leader, endsAt: until, reason, by, at: now } };
}
/**
 * The hold over `session` in force at `now`, the one ending last when several leaders above it hold their groups:
 * for each leader, its newest hold given by now, while it has not ended.
 */
export function holdOver(holds, tree, session, now) {
    const newest = new Map();
    for (const hold of holds) {
        if (hold.at <= now) {
            newest.set(hold.leader, hold);
        }
    }
    return [...newest.values()].filter((hold) => now < hold.endsAt && tree.leads(hold.leader, session)).sort((a, b) => b.endsAt - a.endsAt)[0];
}
/** Why a held session is left, as the idle pass's lines say it: `held by teamrig until 22:00 IST: repo move`. */
export function holdClause(hold, nameOf, zone) {
    return `held by ${nameOf(hold.by)} until ${formatEndTime(hold.endsAt, zone)}: ${hold.reason}`;
}
/** What a given hold does, as `teamrig hold` prints it. */
export function holdText(hold, nameOf, zone) {
    if (hold.endsAt <= hold.at) {
        return `${nameOf(hold.leader)}'s group: its hold ended; the idle pass wakes and reopens its sessions for their work again.`;
    }
    return `${nameOf(hold.leader)}'s group until ${formatEndTime(hold.endsAt, zone)}: the idle pass neither wakes nor reopens its sessions for work, an urgent line still reopens one, and \`teamrig hold ${nameOf(hold.leader)} --end\` ends it sooner.`;
}
function holdRecord(hold) {
    return {
        [VERSION_FIELD]: HOLD_FORMAT,
        leader: hold.leader,
        endsAt: new Date(hold.endsAt).toISOString(),
        reason: hold.reason,
        by: hold.by,
        at: new Date(hold.at).toISOString(),
    };
}
function instantOf(record, key) {
    const text = stringField(record, key);
    const at = text === undefined ? Number.NaN : Date.parse(text);
    return Number.isNaN(at) ? undefined : at;
}
/** One record as a hold; undefined when it is damaged. */
export function parseHold(record) {
    const leader = stringField(record, 'leader');
    const reason = stringField(record, 'reason');
    const by = stringField(record, 'by');
    const endsAt = instantOf(record, 'endsAt');
    const at = instantOf(record, 'at');
    if (leader === undefined || reason === undefined || by === undefined || endsAt === undefined || at === undefined) {
        return undefined;
    }
    return { leader, endsAt, reason, by, at };
}
/** The team's append-only log of holds, `<state>/holds.jsonl`, oldest first. */
export class HoldLog {
    files;
    path;
    constructor(files, path) {
        this.files = files;
        this.path = path;
    }
    async read() {
        const parse = parseJsonl((await this.files.read(this.path)) ?? '');
        const holds = [];
        for (const { record, version } of parse.records) {
            const hold = version === HOLD_FORMAT ? parseHold(record) : undefined;
            if (hold !== undefined) {
                holds.push(hold);
            }
        }
        return { holds, skipped: parse.unreadable + parse.records.length - holds.length };
    }
    /** One whole line in one append; refused beside records from a newer teamrig. */
    async append(hold) {
        const text = (await this.files.read(this.path)) ?? '';
        assertWritable(this.path, parseJsonl(text), HOLD_FORMAT);
        const separator = text === '' || text.endsWith('\n') ? '' : '\n';
        await this.files.append(this.path, `${separator}${toJsonlLine(holdRecord(hold))}`);
    }
}
