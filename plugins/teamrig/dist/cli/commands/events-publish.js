import { join } from 'node:path';
import { isRecord } from "../../core/guards.js";
import { KIT_VERSION } from "../../core/version.js";
import { answerOf, INTERFACE_VERSION } from "../../interface/index.js";
import { fileLockOf } from "../file-locks.js";
import { revisionOf } from "./read.js";
/** The shortest time between two builds of one published document: every change inside it is one build. */
export const PUBLISH_GAP_MS = 5_000;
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
 * clock, so a plan past it stayed stale until an unrelated file moved). The index is written after the documents it
 * names, so it never names a revision no file holds.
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
    /**
     * Builds each document whose revision moved or whose `validUntil` passed, once its gap passed, then writes the
     * index when anything was built,
     * an inbox moved, or the heartbeat is due. False once the lock is no longer this publisher's: another took it
     * over as stale, and this one must end.
     */
    async pass() {
        const now = this.runtime.clock.now();
        let built = false;
        let synced = false;
        for (const { document, revision } of this.seen.documents) {
            const held = this.published.get(document);
            const gap = document === 'plan' ? PLAN_GAP_MS : PUBLISH_GAP_MS;
            // A document whose files could not be stamped keeps its last copy: building it would fail on the same files.
            if (revision === null || (held !== undefined && (!isDue(held, revision, now) || now - held.builtAt < gap))) {
                continue;
            }
            if (!synced) {
                synced = true;
                const retryProblem = this.sync === undefined ? undefined : await this.sync.sync();
                if (retryProblem !== undefined) {
                    // Settings cannot be read right now (mid-write): keep the last good bodies, note the retry in problems, and retry next pass.
                    if (await this.markRetry(retryProblem, now)) {
                        built = true;
                    }
                    break;
                }
            }
            if (await this.build(document, now)) {
                built = true;
            }
        }
        const inboxMoved = !sameInbox(this.inbox, this.seen.inbox);
        const heartbeat = this.indexAt === undefined || now - this.indexAt >= PUBLISH_HEARTBEAT_MS;
        if (!built && !inboxMoved && !heartbeat) {
            return true;
        }
        if (!(await this.hold.refresh())) {
            return false;
        }
        this.inbox = this.seen.inbox;
        await this.writeIndex(now);
        return true;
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
    /** Builds one document and writes its answer, the revision taken before the build, as `read` takes it. */
    async build(document, now) {
        const source = this.sources.documents.get(document);
        if (source === undefined) {
            return false;
        }
        let revision;
        if (this.sync !== undefined) {
            const { value: parts, folders } = await this.sync.recordFolders(() => source.parts());
            revision = revisionOf(parts);
            // Never publish a revision hashed from a newer settings file over a body built from the previous scope.
            if (await this.sync.moved(new Set(folders))) {
                return false;
            }
        }
        else {
            revision = revisionOf(await source.parts());
        }
        const answer = await source.build();
        const baseProblems = [...this.sources.warnings, ...answer.problems];
        const body = answerOf(document, revision, baseProblems, answer.body);
        await this.runtime.files.write(join(this.sources.paths.published, `${document}.json`), `${JSON.stringify(body)}\n`);
        this.published.set(document, { revision, builtAt: now, validUntil: validUntilOf(answer.body), body: answer.body, baseProblems, retryProblem: undefined });
        return true;
    }
    async writeIndex(now) {
        const index = {
            interface: INTERFACE_VERSION,
            at: new Date(now).toISOString(),
            publisher: { pid: this.runtime.pid, version: KIT_VERSION },
            documents: [...this.published].map(([document, { revision, builtAt }]) => ({ document, revision, at: new Date(builtAt).toISOString() })),
            inbox: this.inbox,
        };
        await this.runtime.files.write(join(this.sources.paths.published, PUBLISHED_INDEX), `${JSON.stringify(index)}\n`);
        this.indexAt = now;
    }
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
