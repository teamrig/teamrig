import { isRecord, numberField, stringField } from "../core/guards.js";
import { DIED_EXIT } from "./detached-runs.js";
import { takesShipSlot } from "./process-request.js";
import { STOPPED_EXIT, TIMED_OUT_EXIT } from "./steps.js";
/**
 * The version of `teamrig queue --json` (docs/queue-json.md). It rises only on a renamed or removed field; a reader
 * ignores the fields it does not know, so an added one keeps it.
 */
export const QUEUE_VIEW_VERSION = 1;
/** How many ended steps `finished` shows, newest first. */
export const FINISHED_SHOWN = 20;
/** How many past runs of a kind an estimate reads, and how many it needs at least: fewer give none. */
export const ESTIMATE_RUNS = 20;
export const ESTIMATE_MIN_RUNS = 3;
/** The bytes of a finished run's log read for its last end line. */
export const LOG_TAIL_BYTES = 4_096;
/** A queued step's record as it now stands: its end record once it ended, else its start record. */
function latestById(ledger) {
    const latest = new Map();
    for (const record of ledger) {
        if (record.type === 'heavy') {
            latest.set(record.id, record);
        }
    }
    return latest;
}
function endTime(record) {
    return record.endedAt ?? '';
}
/** The ended steps `finished` shows: the newest {@link FINISHED_SHOWN} ended queued steps and refusals, newest first. */
export function finishedRecordsOf(ledger) {
    const ended = [...latestById(ledger).values()].filter((record) => record.endedAt !== null);
    const refused = ledger.filter((record) => record.type === 'refusal');
    return [...ended, ...refused].sort((a, b) => endTime(b).localeCompare(endTime(a))).slice(0, FINISHED_SHOWN);
}
/** The median run time of the last passed steps of each kind, by kind; a kind with too few has none. */
function estimatesOf(ledger) {
    const times = new Map();
    const passed = [...latestById(ledger).values()].filter((record) => record.exitCode === 0 && record.endedAt !== null);
    for (const record of passed.sort((a, b) => endTime(b).localeCompare(endTime(a)))) {
        const ms = Date.parse(endTime(record)) - Date.parse(record.startedAt);
        const kind = record.kind ?? 'other';
        const kindTimes = times.get(kind) ?? [];
        if (Number.isFinite(ms) && ms >= 0 && kindTimes.length < ESTIMATE_RUNS) {
            times.set(kind, [...kindTimes, ms]);
        }
    }
    const estimates = new Map();
    for (const [kind, kindTimes] of times) {
        if (kindTimes.length >= ESTIMATE_MIN_RUNS) {
            const sorted = [...kindTimes].sort((a, b) => a - b);
            const middle = Math.floor(sorted.length / 2);
            estimates.set(kind, sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2));
        }
    }
    return estimates;
}
function slashed(path) {
    return path.replaceAll('\\', '/');
}
function nullableString(record, key) {
    return record[key] === null ? null : stringField(record, key);
}
function checkOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const [name, status] = [stringField(value, 'name'), stringField(value, 'status')];
    const [conclusion, startedAt, completedAt, url] = [nullableString(value, 'conclusion'), nullableString(value, 'startedAt'), nullableString(value, 'completedAt'), nullableString(value, 'url')];
    if (name === undefined || status === undefined || conclusion === undefined || startedAt === undefined || completedAt === undefined) {
        return undefined;
    }
    return { name, status, conclusion, startedAt, completedAt, url: url ?? null };
}
/** The `merge` block of a step's status file, or null when it holds none this teamrig can read; a bad check is left out. */
export function mergeViewOf(status) {
    const merge = isRecord(status) ? status['merge'] : undefined;
    if (!isRecord(merge)) {
        return null;
    }
    const repo = stringField(merge, 'repo');
    const pr = merge['pr'] === null ? null : numberField(merge, 'pr');
    const [url, head, checkedAt, verdict] = [nullableString(merge, 'url'), nullableString(merge, 'head'), nullableString(merge, 'checkedAt'), nullableString(merge, 'verdict')];
    if (repo === undefined || pr === undefined || !Array.isArray(merge['checks'])) {
        return null;
    }
    const checks = merge['checks'].flatMap((check) => checkOf(check) ?? []);
    return { pr, url: url ?? null, repo, head: head ?? null, checkedAt: checkedAt ?? null, checks, verdict: verdict ?? null };
}
/** A wait cause in kebab case, as the view names it: `shipSlot` is `ship-slot`. */
export function waitReasonOf(cause) {
    return cause.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}
/** The step's label from its ticket's purpose, `heavy: <what>` or `small: <what>` (`teamrig queue`). */
function whatOfPurpose(purpose) {
    const lane = ['heavy: ', 'small: '].find((prefix) => purpose.startsWith(prefix));
    return lane === undefined ? purpose : purpose.slice(lane.length);
}
/** The last end line (`DONE`, `FAILED`, `REFUSED`, `TIMED OUT`, `STOPPED`) of a log's tail. */
function endLineOf(tail) {
    return tail
        .split(/\r?\n/)
        .reverse()
        .find((line) => /^(DONE|FAILED|REFUSED|TIMED OUT|STOPPED)\b/.test(line));
}
const REFUSAL_VIEW = { timedOut: 'timed-out', withdrawn: 'withdrawn', stopped: 'stopped', refused: 'refused' };
function outcomeOf(record, tail) {
    const code = record.exitCode;
    if (code === 0) {
        return record.kind === 'merge' ? 'merged' : 'passed';
    }
    if (code === TIMED_OUT_EXIT) {
        return 'timed-out';
    }
    // A run that died with no end of its own (a sweep wrote exit 1) left no end line in its log.
    if (code === STOPPED_EXIT || (code === DIED_EXIT && tail !== undefined && endLineOf(tail) === undefined)) {
        return 'killed';
    }
    return 'failed';
}
/** The run of each process that runs just one of `runs`, by pid: a dispatcher runs many under one pid, which then names none. */
function soleRunsByPid(runs) {
    const sole = new Map();
    const shared = new Set();
    for (const run of runs) {
        if (sole.has(run.pid)) {
            shared.add(run.pid);
        }
        sole.set(run.pid, run);
    }
    for (const pid of shared) {
        sole.delete(pid);
    }
    return sole;
}
/** Builds `teamrig queue --json`'s document from what was read; pure, so a part that could not be read only shows less. */
export function queueView(input) {
    const latest = latestById(input.ledger);
    const estimates = estimatesOf(input.ledger);
    const runOfPid = soleRunsByPid(input.runs);
    const runOfId = new Map(input.runs.map((run) => [run.id, run]));
    /**
     * The step's fields; `run` found by its ledger record, else by its ticket, else by the process that holds its ticket,
     * which names it only while that process runs a single detached run ({@link soleRunsByPid}). A step whose run none of
     * them names shows its own purpose, and no team, run or log.
     */
    function stepOf(held) {
        const started = latest.get(held.id);
        const named = started?.run ?? held.request?.run;
        const run = named === undefined ? runOfPid.get(held.pid) : runOfId.get(named);
        const runId = named ?? run?.id;
        const step = {
            id: held.id,
            session: held.session,
            team: run?.team ?? null,
            task: held.request?.task ?? started?.task ?? null,
            priority: held.request?.priority ?? started?.priority ?? null,
            kind: held.request?.kind ?? started?.kind ?? 'other',
            what: started?.what ?? run?.what ?? whatOfPurpose(held.purpose),
            run: runId ?? null,
            log: run === undefined ? (runId === undefined ? null : slashed(input.logOf(runId))) : slashed(run.log),
            merge: mergeViewOf(input.statuses.get(held.id)),
        };
        return { step, started };
    }
    /**
     * The ms a step's run limit does not count: its time away before this share (`awayMs`), and for a share set aside the
     * time since (T4218), as `HostLock.awayMs` reads it.
     */
    function awayOf(share, aside) {
        const since = aside && share.awayAt !== undefined ? Math.max(0, input.at - Date.parse(share.awayAt)) : 0;
        return (share.awayMs ?? 0) + (Number.isFinite(since) ? since : 0);
    }
    function runningOf(share, lane, aside) {
        const { step, started } = stepOf(share);
        const startedAt = started?.startedAt ?? share.acquiredAt;
        // A step fitted to the idle cores runs longer than its share says, which was written before the look (T7734).
        const asked = share.request?.maxRunMinutes;
        const minutes = asked === undefined ? undefined : (started?.maxRunMinutes ?? asked);
        const limit = minutes === undefined ? Number.NaN : Date.parse(startedAt) + minutes * 60_000 + awayOf(share, aside);
        return {
            ...step,
            startedAt,
            holdsShipSlot: !aside && takesShipSlot(share.request?.kind ?? started?.kind),
            limitAt: Number.isFinite(limit) ? new Date(limit).toISOString() : null,
            estimateMs: estimates.get(step.kind) ?? null,
            lane,
            aside,
        };
    }
    const holder = input.lock.kind === 'held' ? [runningOf({ ...input.lock.info, reserveMb: 0 }, 'heavy', false)] : [];
    const shared = input.shares.map((share) => runningOf(share, share.heavy === true ? 'heavy' : 'small', false));
    const aside = input.aside.map((share) => runningOf(share, 'heavy', true));
    const running = [...holder, ...shared, ...aside].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const waiting = input.line.map((waiter, index) => {
        const { step } = stepOf(waiter);
        const waitingOn = waiter.waitingOn === undefined ? null : { reason: waitReasonOf(waiter.waitingOn.reason), text: waiter.waitingOn.text, since: waiter.waitingOn.since };
        return { ...step, merge: null, position: index + 1, arrivedAt: waiter.arrivedAt, waitingOn };
    });
    const finished = finishedRecordsOf(input.ledger).map((record) => {
        const run = record.run === undefined ? undefined : runOfId.get(record.run);
        const log = record.run === undefined ? null : slashed(run?.log ?? input.logOf(record.run));
        const tail = record.run === undefined ? undefined : input.logTails.get(record.run);
        const step = { id: record.id, session: record.session, team: run?.team ?? null, task: record.task ?? null, priority: record.priority ?? null, kind: record.kind ?? 'other', what: record.what, run: record.run ?? null, log, merge: null };
        if (record.type === 'refusal') {
            return { ...step, startedAt: null, endedAt: record.endedAt, outcome: REFUSAL_VIEW[record.outcome], exitCode: null, reason: record.reason };
        }
        return { ...step, startedAt: record.startedAt, endedAt: endTime(record), outcome: outcomeOf(record, tail), exitCode: record.exitCode, reason: tail === undefined ? null : (endLineOf(tail) ?? null) };
    });
    return { version: QUEUE_VIEW_VERSION, at: new Date(input.at).toISOString(), running, waiting, finished };
}
