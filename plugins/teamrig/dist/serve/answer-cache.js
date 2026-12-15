/** How many built answers the service keeps (docs/design/serve.md, Reads): a team's whole view is a handful. */
export const KEPT_ANSWERS = 256;
/**
 * The service's answers by key and revision, the least recently used first out past its limit. An answer is given
 * back only at the revision it was kept at; a newer one for the same key takes its place.
 */
export class LruAnswerCache {
    #limit;
    /** A Map keeps insertion order: the first key is the least recently used, as each use moves its key to the end. */
    #kept = new Map();
    constructor(limit = KEPT_ANSWERS) {
        if (!Number.isInteger(limit) || limit < 1) {
            throw new RangeError(`an answer cache keeps at least one answer; got ${limit}`);
        }
        this.#limit = limit;
    }
    get size() {
        return this.#kept.size;
    }
    get(key, revision) {
        const held = this.#kept.get(key);
        if (held === undefined || held.revision !== revision) {
            return undefined;
        }
        this.#kept.delete(key);
        this.#kept.set(key, held);
        return held.answer;
    }
    set(key, revision, answer) {
        this.#kept.delete(key);
        this.#kept.set(key, { revision, answer });
        for (const oldest of this.#kept.keys()) {
            if (this.#kept.size <= this.#limit) {
                break;
            }
            this.#kept.delete(oldest);
        }
    }
}
