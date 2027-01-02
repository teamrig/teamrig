import { join } from 'node:path';
import { isTemporaryName } from "../../core/files.js";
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
/** The folder beside the index that holds `<session>.json`, the inbox of each session with an open tab (T7898). */
export const PUBLISHED_INBOXES = 'inbox';
/**
 * The one `events --publish` of a team (T5655): it builds each team-wide document once a change moves it and writes
 * it to the published folder, where every tab reads it, instead of each tab starting a `read` of its own. It holds
 * the publisher's lock while it runs and refreshes it with each index write; a second publisher finds the lock held
 * and ends. A document is built again only once its gap has passed since it was last built and either a look saw its
 * revision move or the clock passed the `validUntil` its last build served (T5976: a revision covers files, never the
 * clock, so a plan past it stayed stale until an unrelated file moved). The index is written after each document, so a
 * quick one never waits for `plan`, which a pass builds last, and it never names a document at a revision no file
 * holds (T7844).
 *
 * The inbox of each session with an open tab is a file of its own, built the same way (T7898). Building it marks no
 * line read. It goes once the tab closes, the session leaves the roster, or the publisher ends. One that cannot be
 * built never stops the rest: its file goes, the index names it with no time, and it is tried again once its revision
 * moves or {@link PUBLISH_HEARTBEAT_MS} passed.
 */
export class Publisher {
    runtime;
    sources;
    hold;
    sync;
    /** Each file's last build, by its name in the published folder. */
    published = new Map();
    /** Each inbox file that could not be built, by its name. */
    failed = new Map();
    /** The inbox files to remove, by name, once an index that names none of them is written. */
    stale;
    seen = { documents: [], inbox: [] };
    inbox = [];
    indexAt;
    constructor(runtime, sources, hold, stale, sync) {
        this.runtime = runtime;
        this.sources = sources;
        this.hold = hold;
        this.stale = new Set(stale);
        this.sync = sync;
    }
    /** Takes the publisher's lock, never waiting: undefined while a live publisher holds it. */
    static async start(runtime, sources, sync) {
        const lock = fileLockOf(runtime, sources.paths.publisherLock, { ttlMs: PUBLISHER_STALE_MS, pollMs: PUBLISH_GAP_MS, waitMs: 0 });
        const hold = await lock.hold();
        return hold === undefined ? undefined : new Publisher(runtime, sources, hold, await leftInboxes(runtime, sources), sync);
    }
    /** Switches to reloaded sources after settings moved, keeping each document's last build time and revision. */
    use(sources) {
        this.sources = sources;
    }
    /** Takes in what a look found, which the next {@link pass} builds from, and gives up the inbox of each closed tab. */
    looked(look) {
        this.seen = { documents: look.documents.filter(({ document }) => this.sources.documents.has(document)), inbox: look.inbox };
        const open = new Set(look.inbox.filter((entry) => entry.open).map(({ session }) => inboxFileOf(session)));
        for (const file of [...this.inboxFiles(), ...this.failed.keys()]) {
            if (!open.has(file)) {
                this.giveUp(file);
                this.failed.delete(file);
            }
        }
    }
    /** The revision the file behind `document` in this run's frames holds now; undefined while no file holds one. */
    revisionOf(document) {
        const file = this.framedFileOf(document);
        return file === undefined ? undefined : this.published.get(file)?.revision;
    }
    /**
     * Whether a frame naming `document` at `revision` waits for a build: this publisher writes its file, which does not
     * hold that revision yet. One whose files cannot be stamped (null) is never built, and one that failed at that
     * revision has no file to wait for, so the look tells of both.
     */
    owes({ document, revision }) {
        const file = this.framedFileOf(document);
        return file !== undefined && revision !== null && this.published.get(file)?.revision !== revision && this.failed.get(file)?.revision !== revision;
    }
    /**
     * Builds each copy whose revision moved or whose `validUntil` passed, once its gap passed: the documents, the inbox
     * of each open tab, then `plan`. Each is written, then named in the index, then told to `announce`, before the next
     * is built; of the inboxes, only the asking session's is told. With nothing built, the index is written when what it
     * says of an inbox moved or the heartbeat is due. False once the lock is no longer this publisher's: another took it
     * over as stale, and this one must end, writing no further index.
     */
    async pass(announce) {
        let retried = false;
        let synced = false;
        for (const copy of copiesOf(this.seen)) {
            const { document, session, revision } = copy;
            const now = this.runtime.clock.now();
            // A copy whose files could not be stamped keeps its last build: building it would fail on the same files.
            if (revision === null || !this.isBuildDue(fileOf(copy), revision, now)) {
                continue;
            }
            if (!synced) {
                synced = true;
                const retryProblem = this.sync === undefined ? undefined : await this.sync.sync();
                if (retryProblem !== undefined) {
                    // Settings cannot be read right now (mid-write): keep the last good bodies, note the retry in problems, and retry next pass.
                    retried = await this.markRetry(retryProblem, now);
                    break;
                }
            }
            const built = session === null ? await this.build(copy) : await this.buildInbox(copy, revision);
            if (built === undefined) {
                continue;
            }
            if (!(await this.writeIndex())) {
                return false;
            }
            retried = false;
            if (session === null || session === this.sources.asker) {
                announce({ document, revision: built });
            }
        }
        return !(retried || this.isIndexDue()) || (await this.writeIndex());
    }
    /**
     * Removes the index while it is still this publisher's, and then its inbox files, so tabs fall back to their own
     * reads; the lock goes in any case. The files of a publisher that took over stay.
     */
    async close() {
        try {
            const index = this.pathOf(PUBLISHED_INDEX);
            const text = await this.runtime.files.read(index);
            if (text !== undefined && publisherPidOf(text) === this.runtime.pid) {
                await this.runtime.files.remove(index);
                this.inboxFiles().forEach((file) => this.stale.add(file));
                await this.removeStale();
            }
        }
        finally {
            await this.hold.release();
        }
    }
    pathOf(file) {
        return join(this.sources.paths.published, file);
    }
    /** The inbox files built and not given up. */
    inboxFiles() {
        return [...this.published].filter(([, { document }]) => document === 'inbox').map(([file]) => file);
    }
    /** The file a frame's `document` names: `inbox` is the asking session's, while its tab is open. Undefined for none. */
    framedFileOf(document) {
        if (document !== 'inbox') {
            return this.sources.documents.has(document) ? fileOf({ document, session: null }) : undefined;
        }
        const asked = this.seen.inbox.find(({ session, open }) => open && session === this.sources.asker);
        return asked === undefined ? undefined : inboxFileOf(asked.session);
    }
    isBuildDue(file, revision, now) {
        const failure = this.failed.get(file);
        if (failure !== undefined && failure.revision === revision && now - failure.at < PUBLISH_HEARTBEAT_MS) {
            return false;
        }
        const held = this.published.get(file);
        return held === undefined || (isDue(held, revision, now) && now - held.builtAt >= gapOf(held));
    }
    isIndexDue() {
        return this.indexAt === undefined || this.runtime.clock.now() - this.indexAt >= PUBLISH_HEARTBEAT_MS || !sameInbox(this.inbox, this.inboxRows());
    }
    /** What the index says of each inbox: its file's revision and time while one holds it, else the revision seen now. */
    inboxRows() {
        return this.seen.inbox.map(({ session, revision }) => {
            const held = this.published.get(inboxFileOf(session));
            return held === undefined ? { session, revision, at: null } : { session, revision: held.revision, at: new Date(held.builtAt).toISOString() };
        });
    }
    /** Forgets an inbox file's build and marks the file to remove, once the next index no longer names it. */
    giveUp(file) {
        this.published.delete(file);
        this.stale.add(file);
    }
    /** Removes the files given up; one that cannot be removed now stays for the next index write. */
    async removeStale() {
        for (const file of [...this.stale]) {
            try {
                await this.runtime.files.remove(this.pathOf(file));
                this.stale.delete(file);
            }
            catch {
                // The index names it with no time, so no reader opens it meanwhile.
            }
        }
    }
    /**
     * Builds one session's inbox. A failure gives its file up and still answers `seen`, the revision the look found, so
     * the index and the frame tell the session to read its inbox itself. Undefined when nothing was tried to the end.
     */
    async buildInbox(copy, seen) {
        const file = fileOf(copy);
        try {
            const built = await this.build(copy);
            if (built !== undefined) {
                this.failed.delete(file);
                this.stale.delete(file);
            }
            return built;
        }
        catch {
            this.giveUp(file);
            this.failed.set(file, { revision: seen, at: this.runtime.clock.now() });
            return seen;
        }
    }
    /** Surfaces a mid-write reload retry in each already-published copy's `problems`, keeping its last good body and revision. */
    async markRetry(retryProblem, now) {
        let updated = false;
        for (const [file, held] of [...this.published]) {
            if (held.retryProblem === retryProblem) {
                continue;
            }
            const body = answerOf(held.document, held.revision, [...held.baseProblems, retryProblem], held.body);
            try {
                await this.runtime.files.write(this.pathOf(file), `${JSON.stringify(body)}\n`);
                this.published.set(file, { ...held, builtAt: now, retryProblem });
            }
            catch (error) {
                if (held.document !== 'inbox') {
                    throw error;
                }
                this.giveUp(file);
                this.failed.set(file, { revision: held.revision, at: now });
            }
            updated = true;
        }
        return updated;
    }
    /**
     * Builds one copy and writes its answer, the revision taken before the build, as `read` takes it. Gives that
     * revision, or undefined when nothing was written.
     */
    async build(copy) {
        const { document, session } = copy;
        const source = session === null ? this.sources.documents.get(document) : this.sources.inboxes.get(session);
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
        const file = fileOf(copy);
        await this.runtime.files.write(this.pathOf(file), `${JSON.stringify(body)}\n`);
        const builtAt = this.runtime.clock.now();
        this.published.set(file, { document, revision, builtAt, tookMs: builtAt - startedAt, validUntil: validUntilOf(answer.body), body: answer.body, baseProblems, retryProblem: undefined });
        return revision;
    }
    /**
     * Refreshes the lock, writes the index, then removes the inbox files given up, which this index no longer names;
     * false, with nothing written or removed, once the lock is another's.
     */
    async writeIndex() {
        if (!(await this.hold.refresh())) {
            return false;
        }
        this.inbox = this.inboxRows();
        const now = this.runtime.clock.now();
        const index = {
            interface: INTERFACE_VERSION,
            at: new Date(now).toISOString(),
            publisher: { pid: this.runtime.pid, version: KIT_VERSION },
            documents: [...this.sources.documents.keys()].flatMap((document) => {
                const held = this.published.get(fileOf({ document, session: null }));
                return held === undefined ? [] : [{ document, revision: held.revision, at: new Date(held.builtAt).toISOString() }];
            }),
            inbox: this.inbox,
        };
        await this.runtime.files.write(this.pathOf(PUBLISHED_INDEX), `${JSON.stringify(index)}\n`);
        this.indexAt = now;
        await this.removeStale();
        return true;
    }
}
/** A copy's file name in the published folder. */
function fileOf({ document, session }) {
    return session === null ? `${document}.json` : inboxFileOf(session);
}
function inboxFileOf(session) {
    return join(PUBLISHED_INBOXES, `${session}.json`);
}
/**
 * The inbox files, and the halves of a stopped write, that an earlier publisher left. A folder that cannot be listed
 * gives none: no index of this publisher names such a file, so no reader opens it.
 */
async function leftInboxes(runtime, sources) {
    try {
        const names = await runtime.files.list(join(sources.paths.published, PUBLISHED_INBOXES));
        return names.filter((name) => name.endsWith('.json') || isTemporaryName(name)).map((name) => join(PUBLISHED_INBOXES, name));
    }
    catch {
        return [];
    }
}
/** The copies in the order a pass builds them: `plan`, the costliest, after every other document and each open inbox. */
function copiesOf({ documents, inbox }) {
    const copies = documents.map(({ document, revision }) => ({ document, session: null, revision }));
    const inboxes = inbox.filter(({ open }) => open).map(({ session, revision }) => ({ document: 'inbox', session, revision }));
    return [...copies.filter(({ document }) => document !== 'plan'), ...inboxes, ...copies.filter(({ document }) => document === 'plan')];
}
/** The least time between `held`'s build and the next one of its file. */
function gapOf(held) {
    return Math.max(held.document === 'plan' ? PLAN_GAP_MS : PUBLISH_GAP_MS, held.tookMs * BUILD_REST_FACTOR);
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
    return one.length === other.length && one.every((entry, index) => entry.session === other[index]?.session && entry.revision === other[index]?.revision && entry.at === other[index]?.at);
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
