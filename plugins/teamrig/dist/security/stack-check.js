import { stringField } from "../core/guards.js";
import { assertWritable, parseJsonl, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
import { addUtcDays, formatUtcDay } from "../core/time.js";
import { TASK_ID } from "../register/model.js";
/**
 * The security reviewer's recurring stack check (`teamrig stack-check`): an append-only log of each run, who ran it,
 * when, and the tasks its findings became. The register keeps finished tasks only days, so a run a month back needs a
 * log of its own to say when the next one is due.
 */
/** The format of the log's records; a newer one is skipped on read and refuses a write. */
export const STACK_CHECK_FORMAT = 1;
function findingsOf(value) {
    return Array.isArray(value) && value.every((each) => typeof each === 'string' && TASK_ID.test(each)) ? value : undefined;
}
/** One record as a run; undefined when it is damaged. */
export function parseStackCheckRun(record) {
    const by = stringField(record, 'by');
    const atText = stringField(record, 'at');
    const at = atText === undefined ? Number.NaN : Date.parse(atText);
    const findings = findingsOf(record['findings']);
    const note = stringField(record, 'note');
    if (by === undefined || Number.isNaN(at) || findings === undefined || (record['note'] !== undefined && note === undefined)) {
        return undefined;
    }
    return { by, at, findings, ...(note === undefined ? {} : { note }) };
}
/** A log's text as its runs, oldest first; damaged lines and lines from a newer teamrig are skipped. */
export function readStackCheckLog(text) {
    const parse = parseJsonl(text);
    const runs = parse.records.flatMap(({ record, version }) => {
        const run = version === STACK_CHECK_FORMAT ? parseStackCheckRun(record) : undefined;
        return run === undefined ? [] : [run];
    });
    return { runs, skipped: parse.unreadable + parse.records.length - runs.length };
}
/** The newest run, by its time; undefined when none was recorded. */
export function lastRun(runs) {
    return runs.reduce((newest, run) => (newest === undefined || run.at > newest.at ? run : newest), undefined);
}
/**
 * The UTC day the next run is due: `everyDays` after the last run's day, or today when none ran. Undefined while
 * `everyDays` is 0, which turns the check off.
 */
export function nextDueDay(last, everyDays, now) {
    if (everyDays === 0) {
        return undefined;
    }
    return last === undefined ? formatUtcDay(now) : addUtcDays(formatUtcDay(new Date(last.at)), everyDays);
}
/** Whether a run is due on `now`'s UTC day. */
export function isStackCheckDue(last, everyDays, now) {
    const due = nextDueDay(last, everyDays, now);
    return due !== undefined && formatUtcDay(now) >= due;
}
function recordOf(run) {
    return { [VERSION_FIELD]: STACK_CHECK_FORMAT, by: run.by, at: new Date(run.at).toISOString(), findings: [...run.findings], ...(run.note === undefined ? {} : { note: run.note }) };
}
/** The team's append-only log of stack-check runs, `<state>/stack-checks.jsonl`, oldest first. */
export class StackCheckLog {
    files;
    path;
    constructor(files, path) {
        this.files = files;
        this.path = path;
    }
    async read() {
        return readStackCheckLog((await this.files.read(this.path)) ?? '');
    }
    /** One whole line in one append; refused beside records from a newer teamrig. */
    async append(run) {
        const text = (await this.files.read(this.path)) ?? '';
        assertWritable(this.path, parseJsonl(text), STACK_CHECK_FORMAT);
        const separator = text === '' || text.endsWith('\n') ? '' : '\n';
        await this.files.append(this.path, `${separator}${toJsonlLine(recordOf(run))}`);
    }
}
