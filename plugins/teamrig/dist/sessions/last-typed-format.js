import { stringField } from "../core/guards.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
/*
 * The last-typed record's one definition (T5126): teamrig-pane syncs this module into its UI, which reads the file
 * teamrig's prompt hook writes. So it imports no `node:` module and nothing of core/files.ts, which the pane's sync
 * refuses; where the file lives on disk and how it is read stay in last-typed.ts.
 */
/** The format of the last-typed file; a file in another format reads as no record. */
export const LAST_TYPED_FORMAT = 1;
/** The last-typed file's name under the teamrig home: one for every team, as a UI follows the person across them. */
export const LAST_TYPED_FILE = 'last-typed.json';
/** The file's record; undefined when it is damaged or from another format. */
export function parseLastTyped(text) {
    const record = parseObject(text.trim());
    if (record === undefined || record[VERSION_FIELD] !== LAST_TYPED_FORMAT) {
        return undefined;
    }
    const team = stringField(record, 'team');
    const session = stringField(record, 'session');
    const tab = stringField(record, 'tab');
    const at = stringField(record, 'at');
    return team === undefined || session === undefined || tab === undefined || at === undefined ? undefined : { team, session, tab, at };
}
export function formatLastTyped(typed) {
    return toJsonlLine({ [VERSION_FIELD]: LAST_TYPED_FORMAT, team: typed.team, session: typed.session, tab: typed.tab, at: typed.at });
}
