import { isRecord, numberField, stringField } from "../core/guards.js";
import { parseObject } from "../core/jsonl.js";
import { isTaskStatus } from "./model.js";
/**
 * The week trim's record (T7480 design §6): each applied trim of a team day, so `trim undo` can put every moved task
 * back. One file per team day (the team's clock, never UTC: a day starting 04:00 IST would cross a UTC midnight), each
 * run of that day in it; a run is marked undone, never removed, so an undo cannot run twice.
 */
/**
 * Who applied a run: the lead by hand, the day start on its own (`budget.weekTrim auto`), an unanswered card's
 * default, or a sub-team's day start applying its part of the tree's trim from the root team's record (design §7).
 */
export const TRIM_MODES = ['apply', 'auto', 'default', 'part'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RECORD_SUFFIX = '.json';
/** The file name of a team day's record. */
export function recordFileOf(day) {
    return `${day}${RECORD_SUFFIX}`;
}
/** The team days with a record, newest first, from the record folder's entry names; other names are skipped. */
export function recordDaysOf(names) {
    const days = names.flatMap((name) => {
        const day = name.endsWith(RECORD_SUFFIX) ? name.slice(0, -RECORD_SUFFIX.length) : '';
        return DAY.test(day) ? [day] : [];
    });
    return days.sort().reverse();
}
/** The newest team day with a record, from the record folder's entry names; undefined with none. */
export function newestRecordDay(names) {
    return recordDaysOf(names)[0];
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
    const moves = listOf(value['moves'], moveOf);
    const parts = value['parts'] === undefined ? [] : listOf(value['parts'], partOf);
    const from = value['from'] === undefined ? null : fromOf(value['from']);
    if (stamp === undefined || by === undefined || mode === undefined || forecastPct === undefined || afterPct === undefined || moves === undefined || parts === undefined || from === undefined) {
        return undefined;
    }
    return {
        stamp,
        by,
        mode,
        forecastPct,
        afterPct,
        moves,
        ...(undone === undefined ? {} : { undone }),
        ...(value['parts'] === undefined ? {} : { parts }),
        ...(from === null ? {} : { from }),
    };
}
/** Every item of `value` read by `read`; undefined when it is no list or any item is not read. */
function listOf(value, read) {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const items = [];
    for (const item of value) {
        const parsed = read(item);
        if (parsed === undefined) {
            return undefined;
        }
        items.push(parsed);
    }
    return items;
}
function partOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const team = stringField(value, 'team');
    const quotaPct = numberField(value, 'quotaPct');
    const moves = listOf(value['moves'], partMoveOf);
    return team === undefined || quotaPct === undefined || moves === undefined ? undefined : { team, quotaPct, moves };
}
function partMoveOf(value) {
    const move = moveOf(value);
    if (move === undefined || !isRecord(value)) {
        return undefined;
    }
    const status = value['status'];
    const priority = numberField(value, 'priority');
    return isTaskStatus(status) && priority !== undefined ? { ...move, status, priority } : undefined;
}
function fromOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const team = stringField(value, 'team');
    const day = stringField(value, 'day');
    const stamp = stringField(value, 'stamp');
    return team === undefined || day === undefined || !DAY.test(day) || stamp === undefined ? undefined : { team, day, stamp };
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
/**
 * The parts of the root's record `root` that `team` has still to apply: each standing run's part for it, less a run
 * whose part the team's own record of the same day (`own`) already applied. A part is applied once, whatever its outcome.
 */
export function partsToApply(root, team, own) {
    const applied = new Set((own?.runs ?? []).flatMap((run) => (run.from === undefined ? [] : [run.from.stamp])));
    return root.runs.flatMap((run) => {
        const part = run.undone === undefined && !applied.has(run.stamp) ? run.parts?.find((each) => each.team === team) : undefined;
        return part === undefined ? [] : [{ run, part }];
    });
}
/**
 * What applying a part does in the sub-team's register: each move whose task is as the root picked it, skipping one
 * that is gone, that the keep rules keep in this register now (`kept`, from `keptAt`: the root's record is untrusted
 * and a task may have become exempted, due, a blocker or needed since), or that was replanned, started or
 * re-prioritised since: the sub-team's lead changed it after the card, and that choice stands.
 */
export function planPartApply(part, tasks, kept) {
    const apply = [];
    const skipped = [];
    for (const move of part.moves) {
        const why = partSkipOf(move, tasks.get(move.id), kept.get(move.id));
        if (why === undefined) {
            apply.push({ id: move.id, weekBefore: move.weekBefore, weekAfter: move.weekAfter });
        }
        else {
            skipped.push({ id: move.id, why });
        }
    }
    return { apply, skipped };
}
function partSkipOf(move, task, kept) {
    if (task === undefined) {
        return 'no such task any more';
    }
    if (kept !== undefined) {
        return `kept: ${kept.reason}${kept.by === undefined ? '' : `, needed by ${kept.by}`}`;
    }
    if (task.week !== move.weekBefore) {
        return `replanned since: week ${task.week ?? 'none'}, not ${move.weekBefore}`;
    }
    if (task.status !== move.status) {
        return `changed since: ${task.status}, not ${move.status}`;
    }
    if (task.priority !== move.priority) {
        return `re-prioritised since: p${task.priority}, not p${move.priority}`;
    }
    return undefined;
}
/** The record with run `index` marked undone at `stamp`. */
export function markUndone(record, index, stamp) {
    return { day: record.day, runs: record.runs.map((run, at) => (at === index ? { ...run, undone: stamp } : run)) };
}
