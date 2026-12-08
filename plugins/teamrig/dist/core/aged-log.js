import { join } from 'node:path';
import { stringField } from "./guards.js";
import { parseObject } from "./jsonl.js";
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * The hooks' aged logs (cli/aged-logs.ts). A dedup record (inbox-shown, bind-hints) older than a week belongs to a
 * Claude Code session that has almost always ended; one still running past it is shown an unread line or a hint once
 * more. The prompt answers feed a daily triage, which a week of them covers.
 */
export const HOOK_LOG_AGE = { keepDays: 7, slackDays: 1 };
/**
 * The state logs a person or a proof reads back (wakes, idle-pass, cli/aged-logs.ts). Two weeks cover the 7-day
 * average of a wake's cost and a week of proofs twice over; older records stay readable in the archive.
 */
export const STATE_LOG_AGE = { keepDays: 14, slackDays: 1 };
/** A line's `at` in epoch milliseconds; undefined for a line that is not a record with a readable `at`. */
function dateOf(line) {
    const record = parseObject(line.trim());
    const at = record === undefined ? undefined : stringField(record, 'at');
    const ms = at === undefined ? Number.NaN : Date.parse(at);
    return Number.isNaN(ms) ? undefined : ms;
}
function countLines(lines) {
    return lines.filter((line) => line.trim() !== '').length;
}
/** The indexes of `lines` holding a record of a key that a later line holds again. */
function supersededIn(lines, keyOf) {
    const seen = new Set();
    const superseded = new Set();
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const record = parseObject((lines[index] ?? '').trim());
        const key = record === undefined ? undefined : keyOf(record);
        if (key !== undefined && seen.has(key)) {
            superseded.add(index);
        }
        else if (key !== undefined) {
            seen.add(key);
        }
    }
    return superseded;
}
/**
 * Splits a log at its first record dated at or after `cutoffMs`. Only that leading run moves by age, never an old
 * record written after a newer one: readers take a key's newest record by file order (inbox/shown.ts,
 * hooks/hint-log.ts), so every key that keeps a record keeps the same newest one. Given `keyOf`, a record a later one
 * of its key supersedes moves too, at any age: no reader takes it again, and the prompt hook writes one per prompt
 * that shows lines, so a busy team's week of them is mostly superseded.
 */
export function splitByAge(text, cutoffMs, keyOf) {
    const lines = text.split(/(?<=\n)/);
    const first = lines.findIndex((line) => (dateOf(line) ?? Number.NEGATIVE_INFINITY) >= cutoffMs);
    const end = first === -1 ? lines.length : first;
    const aged = lines.slice(0, end);
    const rest = lines.slice(end);
    const superseded = keyOf === undefined ? new Set() : supersededIn(rest, keyOf);
    const gone = rest.filter((_, index) => superseded.has(index));
    const kept = rest.filter((_, index) => !superseded.has(index));
    return {
        moved: [...aged, ...gone].join(''),
        movedLines: countLines(aged) + gone.length,
        supersededLines: gone.length,
        kept: kept.join(''),
        keptLines: countLines(kept),
    };
}
/**
 * A log whose writes keep it short: an append that finds its oldest record over `keepDays` + `slackDays` old moves
 * every record older than `keepDays` to the state archive, in the same lock (T336); given `keyOf`, that run also moves
 * every record a newer one of its key supersedes.
 */
export class AgedLogFile {
    deps;
    paths;
    policy;
    keyOf;
    constructor(deps, paths, policy = HOOK_LOG_AGE, keyOf) {
        this.deps = deps;
        this.paths = paths;
        this.policy = policy;
        this.keyOf = keyOf;
    }
    /** The file the log's writes append to, which an archive run rewrites. */
    get livePath() {
        return this.paths.live;
    }
    read() {
        return this.deps.files.read(this.paths.live);
    }
    /** Appends under the log's lock, then archives when due. A failed archive leaves the append saved; the next write retries it. */
    async append(text) {
        await this.deps.mutex.run(async () => {
            await this.deps.files.append(this.paths.live, text);
            // The append is the caller's; the archive is upkeep that the next write runs again.
            await this.archiveIfDue().catch(() => undefined);
        });
    }
    /** What archiving now would move and keep; it reads only and takes no lock. */
    plan() {
        return this.planBefore(this.cutoffMs(this.policy.keepDays));
    }
    /**
     * Moves every record older than `keepDays`, and every superseded one, to the archive under the log's lock, due or
     * not, and returns what it moved.
     */
    archive() {
        return this.deps.mutex.run(() => this.archiveBefore(this.cutoffMs(this.policy.keepDays)));
    }
    async archiveIfDue() {
        const text = (await this.deps.files.read(this.paths.live)) ?? '';
        if (splitByAge(text, this.cutoffMs(this.policy.keepDays + this.policy.slackDays)).moved !== '') {
            await this.archiveBefore(this.cutoffMs(this.policy.keepDays));
        }
    }
    async archiveBefore(cutoffMs) {
        const plan = await this.planBefore(cutoffMs);
        if (plan.split.moved !== '') {
            // The archive is written first: a rewrite that then fails leaves the records in both files, never in neither.
            await this.deps.files.append(plan.archiveFile, plan.split.moved);
            await this.deps.files.write(this.paths.live, plan.split.kept);
        }
        return plan;
    }
    async planBefore(cutoffMs) {
        const text = (await this.deps.files.read(this.paths.live)) ?? '';
        const day = new Date(this.deps.clock.now()).toISOString().slice(0, 10).replaceAll('-', '');
        return {
            name: this.paths.name,
            cutoff: new Date(cutoffMs),
            split: splitByAge(text, cutoffMs, this.keyOf),
            archiveFile: join(this.paths.archive, `${this.paths.name}-${day}.jsonl`),
        };
    }
    cutoffMs(days) {
        return this.deps.clock.now() - days * DAY_MS;
    }
}
