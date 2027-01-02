import { join } from 'node:path';
import { isRecord } from "../../core/guards.js";
import { KIT_VERSION } from "../../core/version.js";
import { answerOf, INTERFACE_VERSION } from "../../interface/index.js";
import { fileLockOf } from "../file-locks.js";
import { revisionOf } from "./read.js";
/** The shortest time between two builds of one published document: every change inside it is one build. */
export const PUBLISH_GAP_MS = 1_000;
/**
 * How many times its last build's time a document rests before it is built again: one that changes all the time takes
 * at most a quarter of one core, however slow the host builds it.
 */
export const BUILD_REST_FACTOR = 3;
/** `plan` folds every task and ranks it, the costliest build, so it is built at most once a minute. */
export const PLAN_GAP_MS = 60_000;
/**
 * How long a publisher's lock and index stay good with no heartbeat: past it, a tab takes the publisher for gone and
 * reads as it did before, and the next `events --publish` takes the lock over. Two missed heartbeats and a slow pass.
 */
export const PUBLISHER_STALE_MS = 75_000;
/** The longest the publisher goes without writing its index, so a tab tells a live publisher from a gone one. */
export const PUBLISH_HEARTBEAT_MS = 30_000;
/** The index's file name in the published folder; each document is `<document>.json` beside it. */
export const PUBLISHED_INDEX = 'index.json';
/**
 * The one `events --publish` of a team (T5655): it builds each team-wide document once a change moves it and writes
 * it to the published folder, where every tab reads it, instead of each tab starting a `read` of its own. It holds
 * the publisher's lock while it runs and refreshes it with each index write; a second publisher finds the lock held
 * and ends. A document is built again only once its gap has passed since it was last built and either a look saw its
 * revision move or the clock passed the `validUntil` its last build served (T5976: a revision covers files, never the
 * clock, so a plan past it stayed stale until an unrelated file moved). The index is written after each document, so a
 * quick one never waits for `plan`, which a pass builds last, and it never names a revision no file holds (T7844).
 */
export class Publisher {
    runtime;
    sources;
    hold;
    sync;
    published = new Map();
    seen = { documents: [], inbox: [] };
    inbox = [];
    indexAt;
    constructor(runtime, sources, hold, sync) {
        this.runtime = runtime;
        this.sources = sources;
        this.hold = hold;
        this.sync = sync;
    }
    /** Takes the publisher's lock, never waiting: undefined while a live publisher holds it. */
    static async start(runtime, sources, sync) {
        const lock = fileLockOf(runtime, sources.paths.publisherLock, { ttlMs: PUBLISHER_STALE_MS, pollMs: PUBLISH_GAP_MS, waitMs: 0 });
        const hold = await lock.hold();
        return hold === undefined ? undefined : new Publisher(runtime, sources, hold, sync);
    }
    /** Switches to reloaded sources after settings moved, keeping each document's last build time and revision. */
    use(sources) {
        this.sources = sources;
    }
    /** Takes in what a look found, which the next {@link pass} builds from. */
    looked(look) {
        this.seen = { documents: look.documents.filter(({ document }) => this.sources.documents.has(document)), inbox: look.inbox };
    }
    /** The revision `document`'s file holds now; undefined before its first build. */
    revisionOf(document) {
        return this.published.get(document)?.revision;
    }
    /**
     * Builds each document whose revision moved or whose `validUntil` passed, once its gap passed, `plan` last. Each is
     * written, then named in the index, then told to `announce`, before the next is built. With nothing built, the index
     * is written when an inbox moved or the heartbeat is due. False once the lock is no longer this publisher's: another
     * took it over as stale, and this one must end, writing no further index.
     */
    async pass(announce) {
        let indexDue = !sameInbox(this.inbox, this.seen.inbox) || this.indexAt === undefined || this.runtime.clock.now() - this.indexAt >= PUBLISH_HEARTBEAT_MS;
        let synced = false;
        for (const { document, revision } of planLast(this.seen.documents)) {
            const now = this.runtime.clock.now();
            const held = this.published.get(document);
            // A document whose files could not be stamped keeps its last copy: building it would fail on the same files.
            if (revision === null || (held !== undefined && (!isDue(held, revision, now) || now - held.builtAt < gapOf(document, held)))) {
                continue;
            }
            if (!synced) {
                synced = true;
                const retryProblem = this.sync === undefined ? undefined : await this.sync.sync();
                if (retryProblem !== undefined) {
                    // Settings cannot be read right now (mid-write): keep the last good bodies, note the retry in problems, and retry next pass.
                    if (await this.markRetry(retryProblem, now)) {
                        indexDue = true;
                    }
                    break;
                }
            }
            const built = await this.build(document);
            if (built === undefined) {
                continue;
            }
            if (!(await this.writeIndex())) {
                return false;
            }
            indexDue = false;
            announce({ document, revision: built });
        }
        return !indexDue || (await this.writeIndex());
    }
    /** Removes the index while it is still this publisher's, then the lock, so tabs fall back to their own reads. */
    async close() {
        const index = join(this.sources.paths.published, PUBLISHED_INDEX);
        const text = await this.runtime.files.read(index);
        if (text !== undefined && publisherPidOf(text) === this.runtime.pid) {
            await this.runtime.files.remove(index);
        }
        await this.hold.release();
    }
    /** Surfaces a mid-write reload retry in each already-published document's `problems`, keeping its last good body and revision. */
    async markRetry(retryProblem, now) {
        let updated = false;
        for (const [document, held] of this.published) {
            if (held.retryProblem === retryProblem) {
                continue;
            }
            const body = answerOf(document, held.revision, [...held.baseProblems, retryProblem], held.body);
            await this.runtime.files.write(join(this.sources.paths.published, `${document}.json`), `${JSON.stringify(body)}\n`);
            this.published.set(document, { ...held, builtAt: now, retryProblem });
            updated = true;
        }
        return updated;
    }
    /**
     * Builds one document and writes its answer, the revision taken before the build, as `read` takes it. Gives that
     * revision, or undefined when nothing was written.
     */
    async build(document) {
        const source = this.sources.documents.get(document);
        if (source === undefined) {
            return undefined;
        }
        const startedAt = this.runtime.clock.now();
        let revision;
        if (this.sync !== undefined) {
            const { value: parts, folders } = await this.sync.recordFolders(() => source.parts());
            revision = revisionOf(parts);
            // Never publish a revision hashed from a newer settings file over a body built from the previous scope.
            if (await this.sync.moved(new Set(folders))) {
                return undefined;
            }
        }
        else {
            revision = revisionOf(await source.parts());
        }
        const answer = await source.build();
        const baseProblems = [...this.sources.warnings, ...answer.problems];
        const body = answerOf(document, revision, baseProblems, answer.body);
        await this.runtime.files.write(join(this.sources.paths.published, `${document}.json`), `${JSON.stringify(body)}\n`);
        const builtAt = this.runtime.clock.now();
        this.published.set(document, { revision, builtAt, tookMs: builtAt - startedAt, validUntil: validUntilOf(answer.body), body: answer.body, baseProblems, retryProblem: undefined });
        return revision;
    }
    /** Refreshes the lock, then writes the index; false, with nothing written, once the lock is another's. */
    async writeIndex() {
        if (!(await this.hold.refresh())) {
            return false;
        }
        this.inbox = this.seen.inbox;
        const now = this.runtime.clock.now();
        const index = {
            interface: INTERFACE_VERSION,
            at: new Date(now).toISOString(),
            publisher: { pid: this.runtime.pid, version: KIT_VERSION },
            documents: [...this.sources.documents.keys()].flatMap((document) => {
                const held = this.published.get(document);
                return held === undefined ? [] : [{ document, revision: held.revision, at: new Date(held.builtAt).toISOString() }];
            }),
            inbox: this.inbox,
        };
        await this.runtime.files.write(join(this.sources.paths.published, PUBLISHED_INDEX), `${JSON.stringify(index)}\n`);
        this.indexAt = now;
        return true;
    }
}
/** The documents in the order a pass builds them: `plan`, the costliest, after every other. */
function planLast(documents) {
    return [...documents.filter(({ document }) => document !== 'plan'), ...documents.filter(({ document }) => document === 'plan')];
}
/** The least time between `held`'s build and the next one of its document. */
function gapOf(document, held) {
    return Math.max(document === 'plan' ? PLAN_GAP_MS : PUBLISH_GAP_MS, held.tookMs * BUILD_REST_FACTOR);
}
/** Whether a built document is due again at `now`: its files moved, or the clock passed what its body served. */
function isDue(held, revision, now) {
    return held.revision !== revision || (held.validUntil !== null && now >= held.validUntil);
}
/** The `validUntil` a document's body serves, in ms; null when it serves none or no instant. */
function validUntilOf(body) {
    const until = isRecord(body) ? body['validUntil'] : undefined;
    const at = typeof until === 'string' ? Date.parse(until) : Number.NaN;
    return Number.isNaN(at) ? null : at;
}
function sameInbox(one, other) {
    return one.length === other.length && one.every((entry, index) => entry.session === other[index]?.session && entry.revision === other[index]?.revision);
}
/** The pid an index names as its publisher; undefined when it cannot be read. */
function publisherPidOf(text) {
    try {
        const parsed = JSON.parse(text);
        const publisher = isRecord(parsed) ? parsed['publisher'] : undefined;
        const pid = isRecord(publisher) ? publisher['pid'] : undefined;
        return typeof pid === 'number' ? pid : undefined;
    }
    catch {
        return undefined;
    }
}
