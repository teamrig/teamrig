import { join } from 'node:path';
import { isNonNegativeInteger, stringField } from "../core/guards.js";
import { hostSessionOf, legacyHostSessionRecord } from "../core/host-session.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
import { hostModesField } from "../open/host-modes.js";
/** The format of the session record files this code writes; a file in a format it does not read reads as absent. */
export const SESSION_RECORD_FORMAT = 1;
/**
 * The format a later teamrig writes, naming the tab `hostSession` (T4762, src/core/host-session.ts): read from now
 * on and written by none yet, so every tab reads it before the first one writes it.
 */
export const SESSION_RECORD_NEXT_FORMAT = 2;
/** A record file's content; undefined when it is damaged or from a format this code does not read. */
export function parseSessionRecord(text) {
    const record = parseObject(text.trim());
    if (record === undefined) {
        return undefined;
    }
    const format = record[VERSION_FIELD];
    if (format !== SESSION_RECORD_FORMAT && format !== SESSION_RECORD_NEXT_FORMAT) {
        return undefined;
    }
    const claudePid = record['claudePid'];
    const hostSession = hostSessionOf(record, 'claudeSession');
    const at = stringField(record, 'at');
    if (!isNonNegativeInteger(claudePid) || claudePid === 0 || hostSession === undefined || at === undefined || Number.isNaN(Date.parse(at))) {
        return undefined;
    }
    const transcript = optionalText(record, 'transcript');
    const host = optionalText(record, 'host');
    if (transcript === null || host === null) {
        return undefined;
    }
    const modes = hostModesField(record['modes']);
    return {
        claudePid,
        hostSession,
        at,
        ...(transcript === undefined ? {} : { transcript }),
        ...(host === undefined ? {} : { host }),
        ...(modes === undefined ? {} : { modes }),
    };
}
/** An optional text field: undefined when absent, null when present but no non-empty string, which damages the record. */
function optionalText(record, key) {
    if (!(key in record)) {
        return undefined;
    }
    const value = stringField(record, key);
    return value === undefined || value === '' ? null : value;
}
export function formatSessionRecord(record) {
    return toJsonlLine(legacyHostSessionRecord({ [VERSION_FIELD]: SESSION_RECORD_FORMAT, ...record }, 'claudeSession'));
}
/** Each session's record. Ids are session ids, checked by the roster, so they are safe in a path. */
export class SessionRecordStore {
    files;
    folder;
    constructor(files, paths) {
        this.files = files;
        this.folder = paths.sessions;
    }
    /** The session's record; undefined when it has none, or the file is damaged or from another format. */
    async read(id) {
        const text = await this.files.read(this.pathOf(id));
        return text === undefined ? undefined : parseSessionRecord(text);
    }
    /** The records of `ids`, in their order: undefined for a session with none. */
    async readEach(ids) {
        return new Map(await Promise.all(ids.map(async (id) => [id, await this.read(id)])));
    }
    write(id, record) {
        return this.files.write(this.pathOf(id), formatSessionRecord(record));
    }
    /** The session's record file, for a reader that stamps it without reading it. */
    pathOf(id) {
        return join(this.folder, `${id}.json`);
    }
}
