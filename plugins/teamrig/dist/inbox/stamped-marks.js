import { indexMarks } from "./marks.js";
import { inboxMarkLogOf } from "./store.js";
/**
 * The team's read marks for a reader that asks again and again, one inbox after another: each ask stamps the log, and
 * reads it only when the stamp moved. The stamp is taken before the read, so a mark landing between the two leaves the
 * look newer than its stamp, never older, and the next ask reads once more.
 */
export class StampedMarks {
    files;
    path;
    held;
    constructor(files, path) {
        this.files = files;
        this.path = path;
    }
    async look() {
        const stamp = await this.files.stamp(this.path);
        if (this.held !== undefined && this.held.stamp === stamp) {
            return await this.held.look;
        }
        const held = { stamp, look: this.read() };
        this.held = held;
        try {
            return await held.look;
        }
        catch (error) {
            if (this.held === held) {
                this.held = undefined;
            }
            throw error;
        }
    }
    async read() {
        const { marks, unreadable, newer } = await inboxMarkLogOf(this.files, this.path).read();
        return { byArea: indexMarks(marks).byArea, unreadable, newer };
    }
}
