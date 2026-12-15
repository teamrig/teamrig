/**
 * Who counts as an active contributor for the response clock (T5798): an outside author of a pull request into the
 * team's repositories opened or updated within [replies.activeDays], or a login the team listed
 * [replies.contributors]. A wait on one runs on the faster clock [replies.activeTargetHours] (sync/clock.ts). The pull
 * watch sees a merged or closed pull request only once, so the sync keeps each author's newest pull request time in a
 * file of its own (connector-state.ts `contributors`), pruned past the window. Pure: the sync reads and writes it.
 */
import { isRecord } from "../core/guards.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
import { MS_PER_DAY } from "../core/time.js";
import { isOurAuthor } from "./trust.js";
/** The account kind of an app or a workflow: its pull requests make no one a contributor. */
const BOT = 'Bot';
/** The oldest pull request time still inside the window at `now`. */
function windowStart(now, activeDays) {
    return now - activeDays * MS_PER_DAY;
}
/**
 * Whether `pull` comes from an outside person: an author the tracker still has, not a bot, and not ours by
 * sync/trust.ts isOurAuthor. Such a pull request makes its author a contributor here, and its work is never held for
 * budget (sync/pull-news.ts, T7170).
 */
export function isOutsidePerson(pull, ours) {
    return pull.author !== '' && pull.authorKind !== BOT && !isOurAuthor(pull.authorAssociation, pull.author, ours);
}
/**
 * The record after a read of `pulls`: each one by an outside person (`isOutsidePerson`) moves its author's time up to
 * its `updatedAt`; every author past the window at `now` is dropped, so the file never grows past the recent ones.
 */
export function recordAuthors(before, pulls, ours, now, activeDays) {
    const after = new Map(before);
    for (const pull of pulls) {
        const at = Date.parse(pull.updatedAt);
        if (!isOutsidePerson(pull, ours) || !Number.isFinite(at)) {
            continue;
        }
        const login = pull.author.toLowerCase();
        after.set(login, Math.max(at, after.get(login) ?? at));
    }
    const start = windowStart(now, activeDays);
    return new Map([...after].filter(([, at]) => at >= start));
}
/** Whether `login` is an active contributor at `now`: listed by the team, or the author of a pull request inside the window. */
export function isActiveContributor(login, record, rule, now) {
    const key = login.toLowerCase();
    if (key === '') {
        return false;
    }
    const at = record.get(key);
    return rule.contributors.includes(key) || (at !== undefined && at >= windowStart(now, rule.activeDays));
}
/** The format of the contributors file; a file of another, or damaged, reads as no author seen (the next reads refill it). */
export const CONTRIBUTORS_FILE_FORMAT = 1;
export function parseAuthors(text) {
    const record = parseObject(text.trim());
    const authors = record?.[VERSION_FIELD] === CONTRIBUTORS_FILE_FORMAT ? record['authors'] : undefined;
    if (!isRecord(authors)) {
        return new Map();
    }
    return new Map(Object.entries(authors).flatMap(([login, at]) => (typeof at === 'number' && Number.isFinite(at) ? [[login.toLowerCase(), at]] : [])));
}
export function formatAuthors(record) {
    return toJsonlLine({ [VERSION_FIELD]: CONTRIBUTORS_FILE_FORMAT, authors: Object.fromEntries([...record].sort(([a], [b]) => a.localeCompare(b))) });
}
