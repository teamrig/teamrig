import { isNonNegativeInteger, stringField } from "../core/guards.js";
import { hostSessionOf, legacyHostSessionRecord } from "../core/host-session.js";
import { assertWritable, parseJsonl, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
/**
 * The team's session closes and reopens, an append-only log (`<state>/session-log.jsonl`): which running session
 * `teamrig close` or the idle pass ended to free the host, who, how long it had been idle and what it held, and when
 * `teamrig open` started it again, resumed in its last Claude Code session or fresh. A session whose newest
 * record is a close is closed by teamrig. A newer format is skipped on read and refuses a write.
 * A close's `folder` (T1408) is no new format, as the register's optional fields are none (src/register/events.ts):
 * no teamrig rewrites this log, and an older one ignores it and reopens the session in the project, fresh when its
 * transcript is not there. A new format would instead fail an older tab's close after its tab ended, unlogged.
 * A home close (no `claudeSession`, T1364) is no new format either: an older teamrig skips it as damaged and sees its
 * session as never closed, so only its idle pass leaves it home.
 */
export const SESSION_LOG_FORMAT = 1;
/**
 * The format a later teamrig writes, naming a close's tab `hostSession` (T4762, src/core/host-session.ts): read from
 * now on and written by none yet. A write beside its lines goes through too, in the format above: every tab reads
 * both, and a refused close would end a tab unlogged.
 */
export const SESSION_LOG_NEXT_FORMAT = 2;
/**
 * Where the log sits under the team's state folder (`<kit home>/teams/<team>/state`, unless the team config's
 * `paths.state` moves it), as `teamPaths` (src/core/home.ts) names it, for a reader that finds the file itself.
 */
export const SESSION_LOG_IN_STATE = ['session-log.jsonl'];
function instantField(record, key) {
    const value = stringField(record, key);
    return value !== undefined && Number.isFinite(Date.parse(value)) ? value : undefined;
}
function integerField(record, key) {
    const value = record[key];
    return isNonNegativeInteger(value) ? value : undefined;
}
/** One record as written; undefined for a line that is not one. */
export function parseSessionLogRecord(record) {
    const session = stringField(record, 'session');
    const at = instantField(record, 'at');
    if (session === undefined || at === undefined) {
        return undefined;
    }
    if (record['kind'] === 'reopen') {
        const resumed = stringField(record, 'resumed');
        return { kind: 'reopen', session, at, ...(resumed === undefined ? {} : { resumed }) };
    }
    const by = stringField(record, 'by');
    const hostSession = hostSessionOf(record, 'claudeSession');
    const idleMinutes = integerField(record, 'idleMinutes');
    const freedMb = integerField(record, 'freedMb');
    if (record['kind'] !== 'close' || by === undefined || idleMinutes === undefined || freedMb === undefined) {
        return undefined;
    }
    const folder = stringField(record, 'folder');
    const stalled = record['resumeStalled'] === true ? { resumeStalled: true } : {};
    return { kind: 'close', session, by, at, ...(hostSession === undefined ? {} : { hostSession }), idleMinutes, freedMb, ...(folder === undefined ? {} : { folder }), ...stalled };
}
/** The close that keeps a session hired with no room home until it has work and the host has room (T1364). */
export function homeCloseOf(session, by, at) {
    return { kind: 'close', session, by, at, idleMinutes: 0, freedMb: 0 };
}
function recordOf(record) {
    return legacyHostSessionRecord({ [VERSION_FIELD]: SESSION_LOG_FORMAT, ...record }, 'claudeSession');
}
/** The close a session is in: its newest record when that is a close; undefined once it was reopened, or never closed. */
export function closedOf(records, session) {
    const newest = records.findLast((record) => record.session === session);
    return newest?.kind === 'close' ? newest : undefined;
}
/** `session`'s newest close record, whatever came after it, a reopen too; undefined when teamrig never closed it. */
export function lastCloseOf(records, session) {
    return records.findLast((record) => record.kind === 'close' && record.session === session);
}
/** One record as the log stores it, its line end included. */
export function sessionLogLine(record) {
    return toJsonlLine(recordOf(record));
}
/**
 * `session`'s newest reopen record, whatever came after it; undefined when teamrig never reopened it. The idle check
 * counts a reopened tab quiet from its instant at the earliest (T6922): a resumed tab may write nothing for minutes, and
 * its old transcript's last turn would read it quiet since before its close; and a resume followed by no turn at all is
 * one its host never ran (T6974).
 */
export function lastReopenOf(records, session) {
    return records.findLast((record) => record.kind === 'reopen' && record.session === session);
}
/** Each session's records, oldest first, by session id: what a reader shows of one session's closes and reopens. */
export function sessionLogBySession(records) {
    const bySession = new Map();
    for (const record of records) {
        const own = bySession.get(record.session);
        if (own === undefined) {
            bySession.set(record.session, [record]);
        }
        else {
            own.push(record);
        }
    }
    return bySession;
}
/** The log's text as its records, oldest first, with the damaged and newer lines it skipped counted. */
export function readSessionLog(text) {
    const parse = parseJsonl(text);
    const records = [];
    for (const { record, version } of parse.records) {
        const parsed = version === SESSION_LOG_FORMAT || version === SESSION_LOG_NEXT_FORMAT ? parseSessionLogRecord(record) : undefined;
        if (parsed !== undefined) {
            records.push(parsed);
        }
    }
    return { records, skipped: parse.unreadable + parse.records.length - records.length };
}
/** The team's append-only log of session closes and reopens, oldest first. */
export class SessionLog {
    files;
    path;
    constructor(files, path) {
        this.files = files;
        this.path = path;
    }
    async read() {
        return readSessionLog((await this.files.read(this.path)) ?? '');
    }
    /** One whole line in one append; refused beside records in a format this code does not read. */
    async append(record) {
        const text = (await this.files.read(this.path)) ?? '';
        assertWritable(this.path, parseJsonl(text), SESSION_LOG_NEXT_FORMAT);
        const separator = text === '' || text.endsWith('\n') ? '' : '\n';
        await this.files.append(this.path, `${separator}${sessionLogLine(record)}`);
    }
}
