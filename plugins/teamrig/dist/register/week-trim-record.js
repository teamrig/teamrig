import { isRecord, numberField, stringField } from "../core/guards.js";
import { parseObject } from "../core/jsonl.js";
/**
 * The week trim's record (T7480 design §6): each applied trim of a team day, so `trim undo` can put every moved task
 * back. One file per team day (the team's clock, never UTC: a day starting 04:00 IST would cross a UTC midnight), each
 * run of that day in it; a run is marked undone, never removed, so an undo cannot run twice.
 */
/** Who applied a run: the lead by hand, the day start on its own (`budget.weekTrim auto`), or an unanswered card's default. */
export const TRIM_MODES = ['apply', 'auto', 'default'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RECORD_SUFFIX = '.json';
/** The file name of a team day's record. */
export function recordFileOf(day) {
    return `${day}${RECORD_SUFFIX}`;
}
/** The newest team day with a record, from the record folder's entry names; undefined with none. */
export function newestRecordDay(names) {
    const days = names.flatMap((name) => {
        const day = name.endsWith(RECORD_SUFFIX) ? name.slice(0, -RECORD_SUFFIX.length) : '';
        return DAY.test(day) ? [day] : [];
    });
    return days.sort().at(-1);
}
export function isTrimDay(text) {
    return DAY.test(text);
}
/** The record a file holds; undefined when it is no record (a file a session could write is read as untrusted). */
export function parseTrimRecord(text) {
    const record = parseObject(text);
    const day = record === undefined ? undefined : stringField(record, 'day');
    const runs = record?.['runs'];
    if (day === undefined || !DAY.test(day) || !Array.isArray(runs)) {
        return undefined;
    }
    const parsed = runs.map(runOf);
    return parsed.every((run) => run !== undefined) ? { day, runs: parsed.filter((run) => run !== undefined) } : undefined;
}
function runOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const stamp = stringField(value, 'stamp');
    const by = stringField(value, 'by');
    const mode = TRIM_MODES.find((known) => known === stringField(value, 'mode'));
    const forecastPct = numberField(value, 'forecastPct');
    const afterPct = numberField(value, 'afterPct');
    const undone = stringField(value, 'undone');
    const moves = value['moves'];
    if (stamp === undefined || by === undefined || mode === undefined || forecastPct === undefined || afterPct === undefined || !Array.isArray(moves)) {
        return undefined;
    }
    const parsed = moves.map(moveOf);
    if (!parsed.every((move) => move !== undefined)) {
        return undefined;
    }
    const run = { stamp, by, mode, forecastPct, afterPct, moves: parsed.filter((move) => move !== undefined) };
    return undone === undefined ? run : { ...run, undone };
}
function moveOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const id = stringField(value, 'id');
    const weekBefore = stringField(value, 'weekBefore');
    const weekAfter = stringField(value, 'weekAfter');
    return id === undefined || weekBefore === undefined || weekAfter === undefined ? undefined : { id, weekBefore, weekAfter };
}
export function trimRecordText(record) {
    const json = { day: record.day, runs: record.runs };
    return `${JSON.stringify(json, null, 2)}\n`;
}
/** The day's record with one more run; a day of no record yet starts one. */
export function withRun(record, day, run) {
    return { day, runs: [...(record?.runs ?? []), run] };
}
/**
 * What undoing the day's newest standing run does: each moved task back to its tag before, except a task that is gone
 * or whose tag changed since the trim (someone replanned it by hand, and that choice stands). Refused when every run
 * of the day is undone already.
 */
export function planTrimUndo(record, tasks) {
    const index = record.runs.findLastIndex((run) => run.undone === undefined);
    const run = record.runs[index];
    if (run === undefined) {
        return { kind: 'refused', reason: `every week trim of ${record.day} is undone already` };
    }
    const restore = [];
    const skipped = [];
    for (const move of run.moves) {
        const task = tasks.get(move.id);
        if (task === undefined) {
            skipped.push({ id: move.id, why: 'no such task any more' });
        }
        else if (task.week !== move.weekAfter) {
            skipped.push({ id: move.id, why: `replanned since: week ${task.week ?? 'none'}, not ${move.weekAfter}` });
        }
        else {
            restore.push({ id: move.id, week: move.weekBefore });
        }
    }
    return { kind: 'plan', run: index, restore, skipped };
}
/** The record with run `index` marked undone at `stamp`. */
export function markUndone(record, index, stamp) {
    return { day: record.day, runs: record.runs.map((run, at) => (at === index ? { ...run, undone: stamp } : run)) };
}
