import { join } from 'node:path';
import { numberField, stringField } from "../core/guards.js";
import { KIT_NAME } from "../core/home.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
import { inboxLineOf } from "../inbox/inbox.js";
import { lineHash } from "../inbox/line-hash.js";
import { costText, idsText, wakePrompt, wakeToast } from "./decide.js";
/** The hash of the inbox line an ask was posted beside. */
export function askLineOf(ask) {
    return ask.by?.line ?? lineHash(inboxLineOf(new Date(ask.at), ask.from, ask.text));
}
/**
 * The format of a plain ask's file, which an older teamrig reads as well; one in another format, or damaged, reads as
 * no ask and goes at the next check.
 */
export const WAKE_ASK_FORMAT = 1;
/** The format of a timed ask's file (T1148): a plain ask's fields, and `dueAt` and `line` for its `by`. */
export const TIMED_ASK_FORMAT = 2;
/**
 * The format of a quiet ask's file (T7657): a plain ask's fields and `quiet`. An older teamrig reads it as damaged and
 * drops it, which leaves its inbox line unwoken rather than waking a session that is no longer quiet.
 */
export const QUIET_ASK_FORMAT = 3;
/**
 * The format of a put-back ask's file: a plain ask's fields, `quiet` for a quiet one, `dueAt` and `line` for a timed
 * one, and `droppedAt` and `heldUntil`. An older teamrig reads it as damaged and drops it, as it dropped every ask of
 * a dropped wake.
 */
export const PUT_BACK_ASK_FORMAT = 4;
export function formatWakeAsk(ask) {
    const plain = { from: ask.from, text: ask.text, at: ask.at };
    const timed = ask.by === undefined ? {} : { dueAt: ask.by.at, line: ask.by.line };
    if (ask.putBack !== undefined) {
        const { droppedAt, heldUntil } = ask.putBack;
        return toJsonlLine({ [VERSION_FIELD]: PUT_BACK_ASK_FORMAT, ...plain, ...(ask.quiet === true ? { quiet: true } : {}), ...timed, droppedAt, heldUntil });
    }
    if (ask.by !== undefined) {
        return toJsonlLine({ [VERSION_FIELD]: TIMED_ASK_FORMAT, ...plain, ...timed });
    }
    return ask.quiet === true ? toJsonlLine({ [VERSION_FIELD]: QUIET_ASK_FORMAT, ...plain, quiet: true }) : toJsonlLine({ [VERSION_FIELD]: WAKE_ASK_FORMAT, ...plain });
}
/** An ask file's content; undefined when it is damaged or from another format. */
export function parseWakeAsk(text) {
    const record = parseObject(text.trim());
    const format = record?.[VERSION_FIELD];
    if (record === undefined || (format !== WAKE_ASK_FORMAT && format !== TIMED_ASK_FORMAT && format !== QUIET_ASK_FORMAT && format !== PUT_BACK_ASK_FORMAT)) {
        return undefined;
    }
    const from = stringField(record, 'from');
    const said = stringField(record, 'text');
    const at = numberField(record, 'at');
    if (from === undefined || said === undefined || at === undefined) {
        return undefined;
    }
    if (format === WAKE_ASK_FORMAT) {
        return { from, text: said, at };
    }
    if (format === QUIET_ASK_FORMAT) {
        return record['quiet'] === true ? { from, text: said, at, quiet: true } : undefined;
    }
    const dueAt = numberField(record, 'dueAt');
    const line = stringField(record, 'line');
    const by = dueAt === undefined || line === undefined ? undefined : { at: dueAt, line };
    if (format === TIMED_ASK_FORMAT) {
        return by === undefined ? undefined : { from, text: said, at, by };
    }
    const droppedAt = numberField(record, 'droppedAt');
    const heldUntil = numberField(record, 'heldUntil');
    if (droppedAt === undefined || heldUntil === undefined) {
        return undefined;
    }
    return { from, text: said, at, ...(by === undefined ? {} : { by }), ...(record['quiet'] === true ? { quiet: true } : {}), putBack: { droppedAt, heldUntil } };
}
/** `<at>-<n>.json`: the post time, then a count that keeps two asks posted in one millisecond apart. */
const ASK_FILE = /^(\d+)-(\d+)\.json$/;
/** The most asks one session gets in one millisecond; past it a post fails rather than look on for a free name. */
export const ASKS_PER_MS = 100;
/** The post time and count of an ask file's name; undefined for any other file (a write's temporary sibling). */
function orderOf(name) {
    const match = ASK_FILE.exec(name);
    return match === null ? undefined : [Number(match[1]), Number(match[2])];
}
/** The folder that holds the session's asks, which an idle tab of the session watches (src/mod/wake-hand.ts). */
export function asksFolderOf(folder, id) {
    return join(folder, id);
}
/**
 * Each session's asks, one file each (`<id>/<at>-<n>.json`), created whole (`createExclusive`), so a check that
 * takes the asks it read never takes, nor loses, one posted meanwhile. Ids are session ids, checked by the roster, so
 * they are safe in a path.
 */
export class WakeAsks {
    files;
    folder;
    constructor(files, folder) {
        this.files = files;
        this.folder = folder;
    }
    async post(id, ask) {
        const text = formatWakeAsk(ask);
        for (let n = 0; n < ASKS_PER_MS; n += 1) {
            if (await this.files.createExclusive(join(asksFolderOf(this.folder, id), `${ask.at}-${n}.json`), text)) {
                return;
            }
        }
        throw new Error(`${id} already has ${ASKS_PER_MS} asks posted at ${new Date(ask.at).toISOString()}`);
    }
    /** The session's asks, oldest first. */
    async read(id) {
        const named = (await this.files.list(asksFolderOf(this.folder, id))).flatMap((name) => {
            const order = orderOf(name);
            return order === undefined ? [] : [{ name, order }];
        });
        named.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]);
        const stored = [];
        for (const { name } of named) {
            const text = await this.files.read(join(asksFolderOf(this.folder, id), name));
            if (text !== undefined) {
                stored.push({ name, ask: parseWakeAsk(text) });
            }
        }
        return stored;
    }
    /** Removes the asks read, and only those. */
    async remove(id, stored) {
        for (const { name } of stored) {
            await this.files.remove(join(asksFolderOf(this.folder, id), name));
        }
    }
}
/**
 * How long after a drop the dropped prompt's own hook may still mark its lines as shown: the time
 * plugins/teamrig/hooks/hooks.json gives the prompt hook, to which a spec holds this. No put-back ask is judged before
 * it is over: each is held for {@link PUT_BACK_MIN_MS} at least.
 */
export const PUT_BACK_GRACE_MS = 60_000;
/**
 * Sorts the stored asks at `now`. A plain ask whose line the session already saw (`seen`) is spent, and so is a quiet
 * one older than the tab's last turn (`lastTurnAt`, undefined where the host reads no turns). A timed ask is
 * absent until its time, then present only while its line is among the session's unseen lines: `unseen` hands their
 * hashes (lines neither read nor shown at a prompt), and is called only once a timed ask is due, since it reads the
 * inbox. `seen` is read once, at the first plain ask.
 *
 * A put-back ask of any kind is absent until its time. Its dropped prompt reached no session, yet that prompt's hook
 * may have marked the line as shown, before the drop was reported or just after, and no later prompt nor `inbox read`
 * shows it then. So a line shown by {@link PUT_BACK_GRACE_MS} after the drop does not spend the ask (`seen` takes that
 * time and leaves such lines out), nor does a turn up to then spend a quiet one: rather one wake too many than a line
 * its session never got.
 */
export async function asksNowOf(stored, now, unseen, seen, lastTurnAt) {
    const asks = [];
    const taken = [];
    const spent = [];
    const waiting = [];
    let unseenLines;
    const seenLines = new Map();
    const wasSeen = async (ask, notShownBy) => {
        const lines = seenLines.get(notShownBy) ?? (await seen?.(notShownBy)) ?? new Set();
        seenLines.set(notShownBy, lines);
        return lines.has(askLineOf(ask));
    };
    for (const each of stored) {
        const { ask } = each;
        const settledAt = ask?.putBack === undefined ? undefined : ask.putBack.droppedAt + PUT_BACK_GRACE_MS;
        if (ask === undefined) {
            spent.push(each);
        }
        else if (ask.quiet === true && lastTurnAt !== undefined && lastTurnAt > (settledAt ?? ask.at)) {
            // The session ran a turn after the line said it was quiet: it is working, so a wake for being quiet is stale.
            spent.push(each);
        }
        else if (ask.putBack !== undefined && now < ask.putBack.heldUntil) {
            waiting.push(ask.putBack.heldUntil);
        }
        else if (ask.by === undefined || settledAt !== undefined) {
            // A plain ask is also an inbox line (the same line `inbox add` posts); once the session has read or been shown
            // it, listing it again would replay lines it already acted on, so the ask is spent. An ask with no such
            // line (posted without one) stays, as nothing says it was seen.
            if (await wasSeen(ask, settledAt)) {
                spent.push(each);
            }
            else {
                asks.push(ask);
                taken.push(each);
            }
        }
        else if (now < ask.by.at) {
            waiting.push(ask.by.at);
        }
        else {
            unseenLines ??= await unseen();
            if (unseenLines.has(ask.by.line)) {
                asks.push(ask);
                taken.push(each);
            }
            else {
                spent.push(each);
            }
        }
    }
    return { asks, taken: [...taken, ...spent], spent, nextAt: waiting.length === 0 ? undefined : Math.min(...waiting) };
}
/** The least and the most an ask put back after a dropped wake waits before it wakes its session again. */
export const PUT_BACK_MIN_MS = 60_000;
export const PUT_BACK_MAX_MS = 30 * 60_000;
/**
 * An ask a wake took, whose prompt the host then dropped, as it is put back at `now`: due again after as long as the
 * ask is old, within the bounds above. What made the host drop the prompt often lasts (a session the person stopped,
 * a prompt hook that refuses), so each further drop doubles the wait instead of waking the tab at every look.
 */
export function putBackAsk(ask, now) {
    return { ...ask, putBack: { droppedAt: now, heldUntil: now + Math.min(PUT_BACK_MAX_MS, Math.max(PUT_BACK_MIN_MS, now - ask.at)) } };
}
/** `an urgent line from <sender>`, or `<n> urgent lines from <senders>`, each sender once. */
export function urgentLinesText(asks) {
    const senders = [...new Set(asks.map((ask) => ask.from))].join(', ');
    return `${asks.length === 1 ? 'an urgent line' : `${asks.length} urgent lines`} from ${senders}`;
}
/**
 * The asks found wake the session once the oldest plain one is `batchMs` old (`wake.batchSeconds`), so the asks posted
 * together (the closes one idle pass starts at once) wake it once, and at once for a timed ask due, its time being the
 * sender's; the minimum gap between wakes does not hold them, since each is urgent by its sender's choice. A timed
 * ask not yet due sets when to look again.
 */
export function askVerdictOf(found, now, batchMs) {
    const { asks, nextAt } = found;
    if (asks.length === 0) {
        return nextAt === undefined ? { kind: 'none' } : { kind: 'later', at: nextAt };
    }
    const at = Math.min(...asks.map((ask) => ask.by?.at ?? ask.at + batchMs));
    return now < at ? { kind: 'later', at: Math.min(at, nextAt ?? at) } : { kind: 'wake', asks };
}
/** `- HH:MM <sender>: <text>`, one line each, on the team's clock. */
function quotedLines(asks, zone) {
    return asks.map((ask) => `- ${zone.clock(new Date(ask.at))} ${ask.from}: ${ask.text}`).join('\n');
}
/** The wake's prompt: the asks quoted one a line, on the team's clock, then the work handed meanwhile, if any. */
export function handedPrompt(session, tasks, asks, cost, zone) {
    if (asks.length === 0) {
        return wakePrompt(session, tasks, cost);
    }
    const rest = tasks.length === 0 ? `This wake costs ${costText(cost)}.` : wakePrompt(session, tasks, cost);
    return `Urgent lines were posted for you while this tab was idle; act on each now:\n${quotedLines(asks, zone)}\n${rest}`;
}
/**
 * The first prompt of a session reopened with urgent lines posted while it was closed (T1100): the lines quoted on
 * the team's clock ahead of its own first prompt (`prompt`), so it acts on them first; when that is over `max`
 * characters, their count and senders instead, since each is also an inbox line.
 */
export function urgentFirstPrompt(asks, prompt, zone, max) {
    if (asks.length === 0) {
        return prompt;
    }
    const quoted = `Urgent lines were posted for you while you were closed; act on each first:\n${quotedLines(asks, zone)}\n${prompt}`;
    return quoted.length <= max ? quoted : `Posted for you while you were closed, in your inbox: ${urgentLinesText(asks)}; act on each first.\n${prompt}`;
}
/** The person's toast: which lines and tasks woke the tab and what it costs. */
export function handedToast(tasks, asks, cost) {
    if (asks.length === 0) {
        return wakeToast(tasks, cost);
    }
    const lines = urgentLinesText(asks);
    // The tasks first, so the senders' list ends the sentence and no id reads as a sender.
    const what = tasks.length === 0 ? lines : `${idsText(tasks)} and ${lines}`;
    return `${KIT_NAME} woke this tab for ${what} (${costText(cost)})`;
}
