import { buildFtsIndex } from "./fts-build.js";
import { queryFtsIndex } from "./fts-query.js";
/** The recall index kept with Node's own SQLite and its FTS5 word index, in files of the team's state folder. */
export class FtsRecallIndex {
    deps;
    constructor(deps) {
        this.deps = deps;
    }
    rebuild() {
        return buildFtsIndex(this.deps);
    }
    query(text, options) {
        return queryFtsIndex(this.deps.files, this.deps.folder, text, options);
    }
}
