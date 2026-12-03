import { join } from 'node:path';
import { isRecord, stringField } from "../core/guards.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
import { isNeedKind } from "./need-kind.js";
import { isTabState } from "./need.js";
/**
 * A compaction that starts while a session's prompt sits empty interrupts no turn, so no turn end follows it to set
 * the tab back from compacting (#1065). Its start leaves a note, `<team>/state/tabs/idle-compactions/<id>.json`, of
 * what the tab showed and asked, which its end takes: the tab then ends as it was (ready, or still putting a decision
 * or an error to the user), not working. One small file per session, written and removed only around a compaction;
 * the session's end removes one a compaction left.
 */
/** The format of the notes this code reads and writes; a note in another format reads as absent. */
export const IDLE_COMPACTION_FORMAT = 1;
/** The states a tab shows while its prompt sits empty: no turn runs, so a compaction then starts on an idle prompt. */
const IDLE_STATES = new Set(['ready', 'decision', 'error']);
/** Whether a tab in `state` sits on an empty prompt. */
export function onEmptyPrompt(state) {
    return IDLE_STATES.has(state);
}
function nullableText(record, key) {
    return record[key] === null ? null : stringField(record, key);
}
/** The tab a note's content holds; undefined for a note this code did not write, or one of a tab inside a turn. */
function notedTabOf(text) {
    const record = parseObject(text.trim());
    if (record?.[VERSION_FIELD] !== IDLE_COMPACTION_FORMAT) {
        return undefined;
    }
    const at = stringField(record, 'at');
    const tab = record['tab'];
    if (at === undefined || Number.isNaN(Date.parse(at)) || !isRecord(tab)) {
        return undefined;
    }
    const state = stringField(tab, 'state');
    const kind = nullableText(tab, 'kind');
    const shown = nullableText(tab, 'text');
    const task = nullableText(tab, 'task');
    if (state === undefined || !isTabState(state) || !onEmptyPrompt(state) || kind === undefined || (kind !== null && !isNeedKind(kind))) {
        return undefined;
    }
    return shown === undefined || task === undefined ? undefined : { state, kind, text: shown, task };
}
/** Each session's idle-compaction note. Ids are session ids, checked by the roster, so they are safe in a path. */
export class IdleCompactionStore {
    files;
    folder;
    constructor(files, paths) {
        this.files = files;
        this.folder = join(paths.tabs, 'idle-compactions');
    }
    /** Notes that a compaction of session `id` started on an empty prompt at `at`, an ISO time, while its tab showed `tab`. */
    async note(id, at, { state, kind, text, task }) {
        await this.files.write(this.pathOf(id), toJsonlLine({ [VERSION_FIELD]: IDLE_COMPACTION_FORMAT, at, tab: { state, kind, text, task } }));
    }
    /** Removes the session's note and gives the tab it holds: a damaged note or one in another format holds none. */
    async take(id) {
        const text = await this.files.read(this.pathOf(id));
        if (text === undefined) {
            return undefined;
        }
        await this.files.remove(this.pathOf(id));
        return notedTabOf(text);
    }
    /** Removes the session's note, as a compaction starts inside a turn or the session ends; true when there was one. */
    remove(id) {
        return this.files.remove(this.pathOf(id));
    }
    pathOf(id) {
        return join(this.folder, `${id}.json`);
    }
}
