import { join } from 'node:path';
import { formatLastTyped, LAST_TYPED_FILE, parseLastTyped } from "./last-typed-format.js";
/** The host's last-typed file, under the teamrig home: one for every team, as a UI follows the person across them. */
export function lastTypedPath(kitHome) {
    return join(kitHome, LAST_TYPED_FILE);
}
/**
 * Where the person last typed, kept for a UI to follow (T5101): the prompt hook writes it for each prompt the person
 * sent, never for one teamrig submitted to wake a tab, so a wake never pulls the view away from where the person
 * works. One small file replaced whole, atomically, so a reader never sees half a record; the last write wins.
 */
export class LastTypedStore {
    files;
    path;
    constructor(files, kitHome) {
        this.files = files;
        this.path = lastTypedPath(kitHome);
    }
    async read() {
        const text = await this.files.read(this.path);
        return text === undefined ? undefined : parseLastTyped(text);
    }
    async write(typed) {
        await this.files.write(this.path, formatLastTyped(typed));
    }
}
