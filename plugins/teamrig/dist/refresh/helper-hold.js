import { errorMessage, isNonNegativeInteger, isRecord, stringField } from "../core/guards.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
/** The format of the hold record; a file in another format reads as none. */
const HOLD_FORMAT = 1;
/** How often a restart its helpers hold asks again, once its first hour is over: they run long by then. */
const LATE_ASK_MS = 60_000;
/** How often it asks once their leader was told: only their end, or a word of the leader's, changes anything. */
const TOLD_ASK_MS = 5 * 60_000;
/** The longest a restart its helpers hold runs, unless the cap leaves it under CAP_ROOM_MS: a request a day old says little of the session. */
const LAST_END_MS = 24 * 60 * 60_000;
const CAP_ROOM_MS = 60 * 60_000;
/** How long past its next look a restart still counts as alive: a round's ask, its lookups and a loaded computer. */
const ALIVE_SLACK_MS = 15 * 60_000;
/** The furthest ahead a record may say its restart is alive: past two waits of the longest quiet delay and the slack. */
const ALIVE_MAX_MS = 60 * 60_000;
export function helperCapOf(refresh) {
    return { maxMs: refresh.helperHoldMaxMinutes * 60_000, action: refresh.helperHoldAction };
}
function helpersOf(value) {
    if (value === null) {
        return null;
    }
    if (!isRecord(value)) {
        return undefined;
    }
    const { since } = value;
    const why = stringField(value, 'why');
    return isNonNegativeInteger(since) && why !== undefined ? { since, why } : undefined;
}
/** A hold record's content; undefined when it is damaged or from another format. */
export function parseRestartHold(text) {
    const record = parseObject(text.trim());
    if (record === undefined || record[VERSION_FIELD] !== HOLD_FORMAT) {
        return undefined;
    }
    const at = stringField(record, 'at');
    const hostSession = stringField(record, 'hostSession');
    const aliveUntil = stringField(record, 'aliveUntil');
    const helpers = helpersOf(record['helpers']);
    const toldOf = record['toldOf'];
    if (at === undefined || hostSession === undefined || aliveUntil === undefined || Number.isNaN(Date.parse(aliveUntil)) || helpers === undefined) {
        return undefined;
    }
    return toldOf === null || isNonNegativeInteger(toldOf) ? { at, hostSession, aliveUntil, helpers, toldOf } : undefined;
}
export function formatRestartHold(hold) {
    return toJsonlLine({ [VERSION_FIELD]: HOLD_FORMAT, ...hold });
}
/**
 * Whether the restart of the request asked `at` still runs, by its hold record: until `aliveUntil`. A record that
 * cannot be read, or says more than any restart writes, names no request: the restart then counts as alive for
 * ALIVE_MAX_MS after the file's last write (`writtenAt`), as a live one rewrites it sooner.
 */
export function holdAlive(hold, writtenAt, at, now) {
    const until = hold === undefined ? undefined : Date.parse(hold.aliveUntil);
    if (hold === undefined || until === undefined || until - now > ALIVE_MAX_MS) {
        return writtenAt !== undefined && Math.abs(now - writtenAt) < ALIVE_MAX_MS;
    }
    return hold.at === at && now < until;
}
/**
 * One restart run's view of the helpers that hold it, under the team's cap: how long it goes on, how often it asks,
 * whether a /clear may end them, and the one line to their leader. The tab's `since` is the only clock of a hold; an
 * answer without one (a draft, the person, the count, helpers the tab could not list) never counts towards the cap.
 * With no cap the run is as it was before it: a fixed end, one interval and no record.
 */
export class HelperHoldWatch {
    deps;
    plan;
    hostSession;
    started;
    giveUpMs;
    /** How long helpers held the run so far, which does not count towards its give-up. */
    heldMs = 0;
    /** When the tab last held an ask: a hold counts from there on. */
    lastHeldAt;
    helpers = null;
    toldOf = null;
    /** The hold passed the cap at the last answer that named one, so a count after it still leads to a /clear. */
    wasPast = false;
    /** The interval the last ask carried. */
    asked;
    recorded = false;
    constructor(deps, plan, run) {
        this.deps = deps;
        this.plan = plan;
        this.hostSession = run.hostSession;
        this.started = run.started;
        this.giveUpMs = run.giveUpMs;
        this.lastHeldAt = run.started;
        this.asked = plan.delayMs;
    }
    /** Takes over whether the leader was told from a restart of this tab that died, so a hold is told of once. */
    async begin() {
        const before = this.capped ? await this.deps.store.hold(this.plan.id) : undefined;
        this.toldOf = before?.hostSession === this.hostSession ? before.toldOf : null;
    }
    /** When the run gives up: its hour, plus the time helpers held it, up to its last end. */
    get givesUpAt() {
        const { maxMs } = this.plan.helperCap;
        return Math.min(this.started + this.giveUpMs + this.heldMs, this.started + Math.max(LAST_END_MS, maxMs + CAP_ROOM_MS));
    }
    /** The minutes the run was kept from its restart, for its give-up: its hour, or all of it at its last end. */
    get givenUpMinutes() {
        return Math.round((this.givesUpAt - this.started - this.heldMs < this.giveUpMs ? this.givesUpAt - this.started : this.giveUpMs) / 60_000);
    }
    /** Whether the next ask lets a /clear end the helpers: they held it past the cap, and the team chose so. */
    get clears() {
        return this.plan.helperCap.action === 'clear' && this.past;
    }
    /** What the next ask carries of the cap, and the interval it says. */
    askFields() {
        const { maxMs, action } = this.plan.helperCap;
        this.asked = this.interval();
        return {
            askEveryMs: this.asked,
            givesUpAt: this.givesUpAt,
            ...(this.capped ? { helpersSince: true } : {}),
            ...(this.capped && action === 'clear' ? { helperHoldMaxMs: maxMs } : {}),
        };
    }
    /** How long the run waits before its next look: as its last ask said while helpers hold, else the quiet delay. */
    get nextWaitMs() {
        return this.helpers === null ? this.plan.delayMs : this.asked;
    }
    /** The tab held the last ask, for live helpers when it says `since`. */
    async held(why, since, pending) {
        if (!this.capped) {
            return;
        }
        const now = this.deps.clock.now();
        this.helpers = since === undefined ? null : { since, why };
        if (since !== undefined) {
            this.heldMs += Math.max(0, now - Math.max(this.lastHeldAt, since));
            this.wasPast = this.past;
        }
        this.lastHeldAt = now;
        if (since !== undefined || this.recorded) {
            await this.write();
        }
        await this.tell(pending);
    }
    /** Records, before a wait of `waitMs`, that the run is alive; only once helpers held it, as its hour covers it until then. */
    async beat(waitMs) {
        if (this.recorded) {
            await this.write(waitMs);
        }
    }
    /** The run is over: its record goes, unless a newer request waits, whose run takes over what the leader was told. */
    async end() {
        const { store } = this.deps;
        const { id, at } = this.plan;
        const [hold, request] = [await store.hold(id), await store.restart(id)];
        if (hold?.at === at && (request === undefined || request.at === at)) {
            await store.clearHold(id);
        }
    }
    get capped() {
        return this.plan.helperCap.maxMs > 0;
    }
    get past() {
        return this.helpers === null ? this.wasPast : this.capped && this.deps.clock.now() - this.helpers.since >= this.plan.helperCap.maxMs;
    }
    interval() {
        const { delayMs } = this.plan;
        if (this.helpers === null) {
            return delayMs;
        }
        if (this.toldOf === this.helpers.since) {
            return Math.max(TOLD_ASK_MS, delayMs);
        }
        return this.deps.clock.now() - this.started < this.giveUpMs ? delayMs : Math.max(LATE_ASK_MS, delayMs);
    }
    /** Tells the leader once per hold past the cap; recorded first, so a run that dies meanwhile never leads to a second line. */
    async tell(pending) {
        const { helpers } = this;
        if (this.plan.helperCap.action !== 'ask' || helpers === null || this.toldOf === helpers.since || !this.past || !(await pending())) {
            return;
        }
        this.toldOf = helpers.since;
        const problem = (await this.write()) ? await this.deps.tellLeader(helpers).catch(errorMessage) : 'the hold was not recorded';
        if (problem !== undefined) {
            this.toldOf = null;
            await this.write();
        }
    }
    /** Whether the record was written; one it cannot write is no reason to end a restart. */
    async write(waitMs = this.nextWaitMs) {
        const { id, at, delayMs } = this.plan;
        const aliveUntil = new Date(this.deps.clock.now() + waitMs + delayMs + ALIVE_SLACK_MS).toISOString();
        try {
            await this.deps.store.setHold(id, { at, hostSession: this.hostSession, aliveUntil, helpers: this.helpers, toldOf: this.toldOf });
            this.recorded = true;
            return true;
        }
        catch {
            return false;
        }
    }
}
