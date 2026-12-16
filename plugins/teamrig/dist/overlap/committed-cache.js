import { isRecord } from "../core/guards.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
/** The format of the stored cache; a file of another one is read as empty and written over. */
export const COMMITTED_CACHE_FORMAT = 1;
/** The key of one worktree head's committed paths: the commit and the base branch they were read against. */
function keyOf(base, head) {
    return `${head} ${base}`;
}
function isPathList(value) {
    return Array.isArray(value) && value.every((path) => typeof path === 'string');
}
/**
 * The paths each worktree head commits since it left its base branch, by head commit and base (T3190). What a commit
 * changes since its merge base never changes while the base gains commits the branch does not hold, so a start or a
 * check reads only the heads that moved, not every worktree of the team. A branch merged into its base by a merge commit
 * keeps its old paths until its head moves; its task is done by then, and done work is not read.
 */
export class CommittedPathsCache {
    changedSinceRead = false;
    entries;
    constructor(entries) {
        this.entries = entries;
    }
    /** The cache stored as `text`; empty when there is none, or it is not one this format reads. */
    static parse(text) {
        const record = text === undefined ? undefined : parseObject(text.trim());
        const stored = record?.['heads'];
        if (record?.[VERSION_FIELD] !== COMMITTED_CACHE_FORMAT || !isRecord(stored)) {
            return new CommittedPathsCache(new Map());
        }
        const entries = new Map();
        for (const [key, paths] of Object.entries(stored)) {
            if (isPathList(paths)) {
                entries.set(key, paths);
            }
        }
        return new CommittedPathsCache(entries);
    }
    /** Whether `set` or `keepOnly` changed it since it was read, so it needs writing back. */
    get changed() {
        return this.changedSinceRead;
    }
    get(base, head) {
        return this.entries.get(keyOf(base, head));
    }
    set(base, head, paths) {
        this.entries.set(keyOf(base, head), paths);
        this.changedSinceRead = true;
    }
    /** Drops every head not in `heads` (each a `{ base, head }` some worktree still has checked out), so the file holds only live heads. */
    keepOnly(heads) {
        const live = new Set(heads.map(({ base, head }) => keyOf(base, head)));
        for (const key of [...this.entries.keys()]) {
            if (!live.has(key)) {
                this.entries.delete(key);
                this.changedSinceRead = true;
            }
        }
    }
    /** The text to store. */
    format() {
        return toJsonlLine({ [VERSION_FIELD]: COMMITTED_CACHE_FORMAT, heads: Object.fromEntries(this.entries) });
    }
}
