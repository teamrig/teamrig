/** How many built answers the service keeps (docs/design/serve.md, Reads): a team's whole view is a handful. */
export const KEPT_ANSWERS = 256;

interface Kept {
  readonly revision: string;
  readonly answer: object;
}

/**
 * The service's answers by key and revision, the least recently used first out past its limit. An answer is given
 * back only at the revision it was kept at; a newer one for the same key takes its place.
 */
export class LruAnswerCache {
  readonly #limit: number;
  /** A Map keeps insertion order: the first key is the least recently used, as each use moves its key to the end. */
  readonly #kept = new Map<string, Kept>();

  constructor(limit: number = KEPT_ANSWERS) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`an answer cache keeps at least one answer; got ${limit}`);
    }
    this.#limit = limit;
  }

  get size(): number {
    return this.#kept.size;
  }

  get(key: string, revision: string): object | undefined {
    const held = this.#kept.get(key);
    if (held === undefined || held.revision !== revision) {
      return undefined;
    }
    this.#kept.delete(key);
    this.#kept.set(key, held);
    return held.answer;
  }

  set(key: string, revision: string, answer: object): void {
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
