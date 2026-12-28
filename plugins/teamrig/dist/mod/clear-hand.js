/**
 * The tab's side of a refresh by /clear. The hidden restart runner (`refresh/restart.ts`) stays the brain:
 * once the session has been quiet for the whole delay it writes an ask for the tab's Claude Code session.
 * The plugin's mod (`hooks/register.ts`) runs a `ClearHand` in every interactive tab. The hand looks for
 * that ask each tick. While a turn runs it leaves the ask (`busy`). Otherwise it asks Claude Code for the
 * session's agents (`$.agent.list()`): while one is live (any status but completed, failed or killed, an
 * idle teammate included), or when the list fails, it answers `held` through the CLI (`hook clear-claim
 * --hold --why <reason>`) and runs no /clear, so the runner waits and asks again instead of ending the
 * process, which would take the helper with it; the runner names the last reason if it gives up. Else it
 * claims the ask through the CLI (`hook clear-claim`; both check that the restart is still pending) and on
 * a claim runs /clear the way the person would. Claude Code then
 * runs the SessionStart `clear` hooks that read the handover and wake the session. An ask in `end` mode
 * (the session must start again at a changed effort level, which a /clear keeps) goes through the same holds,
 * then is claimed with `hook clear-claim --end`; on `end` the hand runs no /clear and the runner ends the
 * session and starts it again in its tab.
 *
 * The hand also holds the /clear for the person (the ask's `PersonHold`, from the team's config): while the
 * prompt holds an unsent draft, within `afterActivityMs` of the person's last key or prompt in the tab, and
 * for HOLD_BUTTON_MS after they press "Hold" on the band above the prompt. Then it counts down
 * `countdownMs` on that band, holding each ask until the count ends, so the person sees the /clear coming;
 * "Refresh now" ends the count and every hold of theirs but a draft. The hand answers each ask at once: the
 * runner ends a tab that leaves an ask unanswered, so a hold is an answer, and the runner asks again after
 * its quiet delay. The band shows through every hold, not only the count: what holds the /clear and, for the
 * person's own holds, how long they have left, so the person never waits on a count that does not start.
 * The person's last key and Hold are kept in the session too (#919), so the hand a /reload-plugins loads keeps them.
 *
 * A live helper's hold also says since when: the first ask it held, whichever request that was for, until an ask finds
 * no live helper, a turn runs or the person sends a prompt. The team may cap that hold: an ask of a restart that reads
 * it gets the time with the hold (`--helpers-since`), and one that carries `helperHoldMaxMs` passes the helpers once
 * they held it that long, though never the person's holds. Once the runner gives up it asks no more, so the hand then
 * looks for itself: while a helper still lives the band says that the refresh gave up and that /clear is the person's
 * to type. That hold is kept in the session as well: no ask comes after a give-up, so a hand a reload loads could learn
 * of it from nothing else.
 *
 * The mod runs inside Claude Code without Node, so this file imports nothing at run time: it compiles to
 * a module the mod imports as it is, and the CLI shares its file names from here.
 */
/** How often the mod's hand looks for an ask. */
export const TICK_MS = 1_000;
/** How long one CLI run (`hook clear-claim`, `hook clear-dir`) may take before it is stopped, as long as the other hands' (#920). */
export const CLEAR_TIMEOUT_MS = 30_000;
/** How long the hand waits before it asks the CLI for the ask folder again after that failed. */
export const DIR_RETRY_MS = 60_000;
/** What `hook clear-claim` prints when this tab took the ask; anything else is a reason it did not. */
export const CLAIM_TAKEN = 'taken';
/** What `hook clear-claim --hold` prints when this tab held the ask: a helper, a draft, the person or the band's count holds the /clear. */
export const CLAIM_HELD = 'held';
/** What the runner writes when it takes its ask back unclaimed. */
export const CLAIM_WITHDRAWN = 'withdrawn';
/** What `hook clear-claim --end` prints when this tab claimed an end ask: the runner ends the session, the hand runs no /clear. */
export const CLAIM_END = 'end';
/** The switch that makes `hook clear-claim` hold the ask instead of claiming it. */
export const HOLD_SWITCH = 'hold';
/** The switch with which the hand claims an ask in `end` mode, so an older hand, which never passes it, cannot take one by it. */
export const END_SWITCH = 'end';
/** The flag that gives a hold the hand's reason, which the restart names when it gives up. */
export const WHY_FLAG = 'why';
/** The flag that says since when live helpers hold the ask, in whole milliseconds since the epoch. */
export const HELPERS_SINCE_FLAG = 'helpers-since';
/** The hold of an ask that carries none (a restart older than the hold): the config's defaults, 20 s and 30 min. */
export const DEFAULT_PERSON_HOLD = { countdownMs: 20_000, afterActivityMs: 30 * 60_000 };
/** How long the band's "Hold" button holds the /clear. */
export const HOLD_BUTTON_MS = 10 * 60_000;
/**
 * The least time between two keeps of the person's last key in the session: a key comes with each keystroke, so the
 * hand keeps one a while, and the mod a reload loads may read it up to this much early, a few seconds of a hold of
 * minutes.
 */
export const KEEP_ACTIVITY_GAP_MS = 10_000;
function isTimeOrNone(value) {
    return value === null || (typeof value === 'number' && Number.isFinite(value));
}
/** Whether a kept value is a PersonHoldRecord: both fields there, each a finite time or null. */
export function isPersonHoldRecord(value) {
    return isRecord(value) && isTimeOrNone(value['lastActivity']) && isTimeOrNone(value['holdUntil']);
}
/** Whether a kept value is a HelperHoldRecord. */
export function isHelperHoldRecord(value) {
    return (isRecord(value) &&
        [value['session'], value['ask'], value['why']].every((text) => typeof text === 'string') &&
        [value['at'], value['since']].every((time) => typeof time === 'number' && Number.isFinite(time)) &&
        (value['listed'] === undefined || typeof value['listed'] === 'boolean'));
}
/** The later of two times, either of which may be none. */
function laterOf(a, b) {
    if (b === null) {
        return a;
    }
    return a === undefined ? b : Math.max(a, b);
}
/**
 * How often the restart asks while the hand holds, for an ask that does not say (`askEveryMs`, which a restart
 * older than it leaves out): `refresh.restartDelaySeconds`' default, 15 s.
 */
export const DEFAULT_ASK_EVERY_MS = 15_000;
/**
 * How late the restart's next ask may come past its quiet delay (its process lookup and file reads). The band
 * stays that long past the delay after the last ask the hand held, and no longer: a restart that ended or gave
 * up meanwhile sends none, and the band must not stay.
 */
export const ASK_LATE_MS = 45_000;
/**
 * How long before its hour the restart's last held ask may be answered: the restart reads the answer at its next poll
 * and only then looks at the clock, so an ask held this close to the hour is the one it gives up on.
 */
const GIVE_UP_READ_MS = 2_000;
/** A wait as the band reads it: whole minutes, rounded up, from a minute on; seconds below it. */
function waitText(secondsLeft) {
    return secondsLeft >= 60 ? `${Math.ceil(secondsLeft / 60)} min` : `${secondsLeft} s`;
}
/** A time as `14:05` on this computer's clock: the ask carries no time zone. */
function clockText(time) {
    const date = new Date(time);
    return [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
}
/** A reason and since when it holds, as `(since 14:05)`. */
function whySince(why, since) {
    return since === undefined ? why : `${why} (since ${clockText(since)})`;
}
/** The band's line above the prompt for what it shows. */
export function bandLine(view) {
    switch (view.kind) {
        case 'counting':
            return `teamrig: this session refreshes in ${view.secondsLeft} s, a fresh start from its handover`;
        case 'refreshing':
            return 'teamrig: this session is refreshing, a fresh start from its handover';
        case 'waiting': {
            const who = view.by === 'button' ? 'you pressed Hold' : 'you were active in this tab';
            return `teamrig: this session refreshes from its handover; ${who}, so it waits ${waitText(view.secondsLeft)} more`;
        }
        case 'held': {
            const evenSo = view.clearsAt === undefined ? '' : `; it refreshes at ${clockText(view.clearsAt)} even so`;
            return `teamrig: this session refreshes from its handover once nothing holds it: ${whySince(view.why, view.since)}${evenSo}`;
        }
        case 'gaveUp':
            return `teamrig: the automatic refresh gave up: ${whySince(view.why, view.since)}; type /clear to refresh this session from its handover`;
    }
}
/**
 * Whether two views draw the same band (undefined: none): the same kind, whose buttons it draws, and the same
 * line, so the mod writes the band's value only when what it draws changes, not each second of a minute.
 */
export function sameBand(a, b) {
    if (a === undefined || b === undefined) {
        return a === b;
    }
    return a.kind === b.kind && bandLine(a) === bandLine(b);
}
/** The statuses of an agent whose loop has ended (Claude Code's `AgentStatus`); every other one is live. */
const ENDED_AGENT_STATUSES = new Set(['completed', 'failed', 'killed']);
/**
 * The session's agents (`$.agent.list()`) that are live: pending, running, waiting, idle or any status
 * this file does not know, so a /clear never cuts off a helper or a teammate that may yet act.
 */
export function liveAgentsOf(agents) {
    return agents.filter((agent) => !ENDED_AGENT_STATUSES.has(agent.status));
}
/** A live agent as a hold's reason names it: its type, its status and its task, so a stale one shows which it is. */
function agentLineOf(agent) {
    return `${agent.type} ${agent.status} "${agent.description}"`;
}
/** A Claude Code session id as it may appear in a file name: letters, digits and dashes only. */
const CLAUDE_SESSION_ID = /^[A-Za-z0-9-]{1,64}$/;
export function isClaudeSessionId(value) {
    return CLAUDE_SESSION_ID.test(value);
}
/** The ask for one Claude Code session in the ask folder; undefined for an id unsafe in a file name. */
export function askFileOf(dir, hostSession) {
    return isClaudeSessionId(hostSession) ? `${dir}/${hostSession}.ask` : undefined;
}
/** How the ask was answered, `taken`, `held` or `withdrawn`, created once: the first writer wins and the other learns it lost. */
export function outcomeFileOf(dir, hostSession) {
    return isClaudeSessionId(hostSession) ? `${dir}/${hostSession}.outcome` : undefined;
}
/**
 * Why the tab held the ask, written before its `held` outcome: the outcome stays the one word a restart
 * started under an older teamrig reads.
 */
export function holdWhyFileOf(dir, hostSession) {
    return heldFileOf(dir, hostSession, 'held');
}
/** Since when live helpers hold the ask, as `<ms>`, written before its `held` outcome when the mod says it. */
export function heldSinceFileOf(dir, hostSession) {
    return heldFileOf(dir, hostSession, 'since');
}
function heldFileOf(dir, hostSession, ending) {
    return isClaudeSessionId(hostSession) ? `${dir}/${hostSession}.${ending}` : undefined;
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isDuration(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
function holdOf(value) {
    if (!isRecord(value)) {
        return DEFAULT_PERSON_HOLD;
    }
    const { countdownMs, afterActivityMs } = value;
    return isDuration(countdownMs) && isDuration(afterActivityMs) ? { countdownMs, afterActivityMs } : DEFAULT_PERSON_HOLD;
}
/** An ask's mode: `end` only when it says so, so an ask a restart older than the mode posted stays a /clear. */
export function clearModeOf(value) {
    return value === 'end' ? 'end' : 'clear';
}
const DAMAGED_ASK = { request: undefined, hold: DEFAULT_PERSON_HOLD, askEveryMs: DEFAULT_ASK_EVERY_MS, mode: 'clear' };
/**
 * The ask file's request, hold, delay and mode; DEFAULT_PERSON_HOLD when it carries no hold or a damaged one,
 * DEFAULT_ASK_EVERY_MS when it carries no delay or a damaged one, `clear` when it names no `end` mode. When the
 * restart gives up, and what it says of the cap on a hold by helpers, come with it only where the ask says so.
 */
export function parseHandAsk(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return DAMAGED_ASK;
    }
    if (!isRecord(value)) {
        return DAMAGED_ASK;
    }
    const { at, hold, askEveryMs, mode, givesUpAt, helpersSince, helperHoldMaxMs } = value;
    return {
        request: typeof at === 'string' ? at : undefined,
        hold: holdOf(hold),
        askEveryMs: isDuration(askEveryMs) ? askEveryMs : DEFAULT_ASK_EVERY_MS,
        mode: clearModeOf(mode),
        ...(isDuration(givesUpAt) ? { givesUpAt } : {}),
        ...(helpersSince === true ? { helpersSince } : {}),
        ...(isDuration(helperHoldMaxMs) && helperHoldMaxMs > 0 ? { helperHoldMaxMs } : {}),
    };
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
/** Whether the CLI ran and printed `expected`, the one answer that lets the hand act. */
function answered(run, expected) {
    return run.exitCode === 0 && run.stdout.trim() === expected;
}
/** A CLI answer that was not the one asked for: its reason, or its exit code when it printed none. */
function declined(run) {
    const answer = run.stdout.trim();
    return { kind: 'declined', why: answer === '' ? `exit ${run.exitCode}` : answer };
}
/** When an ask's /clear runs through helpers that hold it since `since`; undefined when the team did not choose so. */
function clearsAtOf(ask, since) {
    return ask.helperHoldMaxMs === undefined ? undefined : since + ask.helperHoldMaxMs;
}
/** Whether the restart's next ask is ASK_LATE_MS overdue: it ended, gave up or is busy looking for quiet. */
function isOverdue(held, now) {
    return now - held.at >= held.ask.askEveryMs + ASK_LATE_MS;
}
export class ClearHand {
    host;
    dir;
    dirFailedAt;
    /** The text of the last ask the hand acted on, so it acts on each ask once. */
    seen;
    /** A turn runs: from turn.start to turn.complete. */
    busy = false;
    ticking = false;
    /** When the person last typed in the prompt box or sent a prompt. */
    lastActivity;
    /** Until when the band's "Hold" button holds the /clear. */
    holdUntil;
    /** When the person pressed "Refresh now": the next ask is claimed unless a draft or a helper holds it. */
    nowAskedAt;
    /** The band's count for one restart request, which ends at `endsAt`. */
    countdown;
    /** The last ask the hand held, which the band shows while the restart's next ask is not overdue. */
    lastHeld;
    /** Since when helpers the host listed hold the session's refresh, whichever request asks for it. */
    helpersHold;
    /** The hand's last look at the helpers after the restart gave up on them, and the band it found. */
    afterGiveUp;
    /** The last key or prompt the hand kept in the session, so it keeps one per KEEP_ACTIVITY_GAP_MS. */
    keptActivity;
    constructor(host) {
        this.host = host;
    }
    /**
     * Takes back the person's holds the session kept, and a helper's, from the module before a /reload-plugins; never
     * rejects. A key or a Hold the person gave meanwhile stays when it is later, and a turn meanwhile ends the helper's.
     */
    async start() {
        const held = await this.host.recallHeld().catch(() => undefined);
        if (isHelperHoldRecord(held) && !this.busy) {
            // The ask was answered: read again in the moment before the restart removes it, it is no new one.
            this.seen = held.ask;
            const ask = parseHandAsk(held.ask);
            const listed = held.listed === true;
            this.lastHeld = { at: held.at, ask, named: held.why, helper: held, clearsAt: listed ? clearsAtOf(ask, held.since) : undefined };
            this.helpersHold = listed ? { session: held.session, since: held.since } : undefined;
        }
        const kept = await this.host.recallHold().catch(() => undefined);
        if (isPersonHoldRecord(kept)) {
            this.lastActivity = laterOf(this.lastActivity, kept.lastActivity);
            this.holdUntil = laterOf(this.holdUntil, kept.holdUntil);
            this.keptActivity = this.lastActivity;
        }
    }
    /** Keeps the person's holds in the session; a session that will not keep them leaves this module's alone. */
    keep() {
        this.keptActivity = this.lastActivity;
        void this.host.rememberHold({ lastActivity: this.lastActivity ?? null, holdUntil: this.holdUntil ?? null }).catch(() => undefined);
    }
    /** A turn starts: the band hides, and the ask that comes after the turn starts a new count. */
    turnStarted() {
        this.busy = true;
        this.helpersHold = undefined;
        this.release();
    }
    turnEnded() {
        this.busy = false;
    }
    /** The person typed in the prompt box: the /clear waits `afterActivityMs` from now, which the band counts. */
    personActed() {
        const now = this.host.now();
        this.lastActivity = now;
        this.countdown = undefined;
        if (this.keptActivity === undefined || now - this.keptActivity >= KEEP_ACTIVITY_GAP_MS) {
            this.keep();
        }
    }
    /**
     * The person sent a prompt, which cancels a pending restart (the UserPromptSubmit hook): the /clear waits
     * `afterActivityMs` from now, and the band hides until the restart asks again.
     */
    promptSent() {
        this.personActed();
        this.helpersHold = undefined;
        this.release();
    }
    /** The band's "Refresh now": the next ask is claimed, through every hold of the person's but a draft. */
    refreshNow() {
        this.nowAskedAt = this.host.now();
        this.holdUntil = undefined;
        this.keep();
    }
    /** The band's "Hold": no /clear for HOLD_BUTTON_MS, which the band counts. */
    holdRefresh() {
        this.holdUntil = this.host.now() + HOLD_BUTTON_MS;
        this.endCount();
        this.keep();
    }
    /**
     * What the band above the prompt shows now, from the last ask the hand held: undefined when it held none,
     * and once the restart's next ask is ASK_LATE_MS overdue, unless the restart gave up on a helper that still lives.
     */
    band() {
        const now = this.host.now();
        const { lastHeld, countdown } = this;
        if (lastHeld === undefined) {
            return undefined;
        }
        if (isOverdue(lastHeld, now)) {
            return this.afterGiveUp?.view;
        }
        if (lastHeld.named !== undefined) {
            const { helper, clearsAt } = lastHeld;
            return { kind: 'held', why: lastHeld.named, ...(helper === undefined ? {} : { since: helper.since }), ...(clearsAt === undefined ? {} : { clearsAt }) };
        }
        if (this.nowAskedAt === undefined) {
            const wait = this.personWait(lastHeld.ask.hold);
            if (wait !== undefined) {
                return { kind: 'waiting', by: wait.by, secondsLeft: Math.ceil(wait.msLeft / 1000) };
            }
            if (countdown !== undefined && now < countdown.endsAt) {
                return { kind: 'counting', secondsLeft: Math.ceil((countdown.endsAt - now) / 1000) };
            }
        }
        // "Refresh now", or the count or the person's hold ended: the /clear, or its count, comes with the next ask.
        return { kind: 'refreshing' };
    }
    endCount() {
        this.countdown = undefined;
        this.nowAskedAt = undefined;
    }
    /** The restart's ask is over (claimed, no longer pending, cancelled or a turn ran): no band until the next ask is held. */
    release() {
        this.setHeld(undefined);
        this.endCount();
    }
    /** Sets the last held ask, and keeps a helper's hold in the session for as long as it lasts. */
    setHeld(held) {
        const before = this.lastHeld?.helper;
        this.lastHeld = held;
        this.afterGiveUp = undefined;
        if (held?.helper !== undefined || before !== undefined) {
            void this.host.rememberHeld(held?.helper ?? null).catch(() => undefined);
        }
    }
    /**
     * No new ask: once the restart gave up on the helpers that held its last one, looks for them itself, as often as
     * the restart asked, and ends the hold when none lives. A restart that ended any other way stopped asking before
     * its hour, so it leaves no band; nor does an older one, whose ask does not say its hour.
     */
    async lookAfterGiveUp(hostSession) {
        const { lastHeld } = this;
        const now = this.host.now();
        if (lastHeld?.helper === undefined || !isOverdue(lastHeld, now)) {
            return;
        }
        if (lastHeld.helper.session !== hostSession) {
            this.release();
            return;
        }
        const { askEveryMs, givesUpAt } = lastHeld.ask;
        if (givesUpAt === undefined || lastHeld.at < givesUpAt - GIVE_UP_READ_MS) {
            return;
        }
        if (this.afterGiveUp !== undefined && now - this.afterGiveUp.lookedAt < askEveryMs) {
            return;
        }
        const hold = await this.helperHold();
        if (this.lastHeld !== lastHeld) {
            // A turn or a prompt ended the hold while the agents were listed.
            return;
        }
        if (hold === undefined) {
            this.helpersHold = undefined;
            this.release();
            return;
        }
        this.afterGiveUp = { lookedAt: now, view: { kind: 'gaveUp', why: hold.why, since: lastHeld.helper.since } };
    }
    async tick() {
        if (this.ticking) {
            return { kind: 'overlap' };
        }
        this.ticking = true;
        try {
            return await this.step();
        }
        catch (error) {
            return { kind: 'failed', error: messageOf(error) };
        }
        finally {
            this.ticking = false;
        }
    }
    async step() {
        const dir = await this.askDir();
        if (dir === undefined) {
            return { kind: 'no folder' };
        }
        const hostSession = await this.host.sessionId();
        const ask = askFileOf(dir, hostSession);
        const text = ask === undefined || !(await this.host.exists(ask)) ? undefined : await this.host.read(ask);
        if (text === undefined || text === this.seen) {
            await this.lookAfterGiveUp(hostSession);
            return { kind: 'no ask' };
        }
        this.seen = text;
        if (this.busy) {
            return { kind: 'busy' };
        }
        const stdin = JSON.stringify({ session_id: hostSession });
        const handAsk = parseHandAsk(text);
        const held = await this.heldBy(handAsk, hostSession);
        if (held !== undefined) {
            const since = this.helpersHold?.since;
            const says = held.helpers === 'listed' && handAsk.helpersSince === true && since !== undefined ? [`--${HELPERS_SINCE_FLAG}`, String(since)] : [];
            const hold = await this.host.cli(['hook', 'clear-claim', `--${HOLD_SWITCH}`, `--${WHY_FLAG}`, held.why, ...says], stdin);
            if (answered(hold, CLAIM_HELD)) {
                const at = this.host.now();
                const before = this.lastHeld?.ask.request === handAsk.request ? this.lastHeld?.helper : undefined;
                const helper = held.helpers === undefined ? undefined : { session: hostSession, ask: text, at, since: since ?? before?.since ?? at, why: held.why, listed: since !== undefined };
                const clearsAt = held.helpers === 'listed' && since !== undefined ? clearsAtOf(handAsk, since) : undefined;
                this.setHeld({ at, ask: handAsk, named: held.named, helper, clearsAt });
                return { kind: 'held', why: held.why };
            }
            // The restart is no longer pending: no /clear follows this hold.
            this.release();
            return declined(hold);
        }
        const ending = handAsk.mode === 'end';
        const claim = await this.host.cli(ending ? ['hook', 'clear-claim', `--${END_SWITCH}`] : ['hook', 'clear-claim'], stdin);
        // Cleared, ending, or the restart is no longer pending: either way the count is over.
        this.release();
        if (!answered(claim, ending ? CLAIM_END : CLAIM_TAKEN)) {
            return declined(claim);
        }
        if (ending) {
            // A /clear here would keep the level the session must leave; the runner ends it instead.
            return { kind: 'ending' };
        }
        await this.host.clear();
        return { kind: 'cleared' };
    }
    /**
     * Why the hand holds this ask, in order: a live helper, unless the ask's cap on its hold passed; an unsent draft;
     * then, unless the person pressed "Refresh now", their "Hold", their activity in the tab and the band's count.
     * Undefined: claim it.
     */
    async heldBy(ask, hostSession) {
        const helper = await this.helperHold();
        if (helper === undefined || this.helpersHold?.session !== hostSession) {
            this.helpersHold = undefined;
        }
        if (helper?.helpers === 'listed') {
            this.helpersHold ??= { session: hostSession, since: this.host.now() };
        }
        if (helper !== undefined && !(helper.helpers === 'listed' && this.isPastCap(ask))) {
            this.endCount();
            return helper;
        }
        const draft = await this.draftHold();
        if (draft !== undefined) {
            this.endCount();
            return { why: draft, named: draft };
        }
        if (this.nowAskedAt !== undefined) {
            return undefined;
        }
        const person = this.personHold(ask.hold);
        if (person !== undefined) {
            this.countdown = undefined;
            return { why: person, named: undefined };
        }
        const count = this.countHold(ask);
        return count === undefined ? undefined : { why: count, named: undefined };
    }
    /** Whether helpers held the refresh as long as the ask lets them. Never for an `end` ask, which ends more than they. */
    isPastCap(ask) {
        const clearsAt = this.helpersHold === undefined ? undefined : clearsAtOf(ask, this.helpersHold.since);
        return ask.mode === 'clear' && clearsAt !== undefined && this.host.now() >= clearsAt;
    }
    /** Why a /clear would cut off a helper now, or undefined when the session runs none: a list that fails counts as one. */
    async helperHold() {
        try {
            const live = await this.host.liveAgents();
            if (live.length === 0) {
                return undefined;
            }
            const why = `${live.length} ${live.length === 1 ? 'agent' : 'agents'} of this session still live: ${live.map(agentLineOf).join('; ')}`;
            return { why, named: why, helpers: 'listed' };
        }
        catch (error) {
            const why = `Claude Code would not list this session's agents: ${messageOf(error)}`;
            return { why, named: why, helpers: 'unlisted' };
        }
    }
    /** Why a /clear would land under the person's draft, or undefined when the prompt box is empty: a read that fails counts as one. */
    async draftHold() {
        try {
            return (await this.host.draft()).trim() === '' ? undefined : 'the prompt box holds an unsent draft';
        }
        catch (error) {
            return `Claude Code would not read the prompt box: ${messageOf(error)}`;
        }
    }
    /** The person's hold now and the ms it has left: their "Hold", else their last key or prompt within `afterActivityMs`. */
    personWait(hold) {
        const now = this.host.now();
        if (this.holdUntil !== undefined && now < this.holdUntil) {
            return { by: 'button', msLeft: this.holdUntil - now };
        }
        if (this.lastActivity !== undefined && now - this.lastActivity < hold.afterActivityMs) {
            return { by: 'activity', msLeft: this.lastActivity + hold.afterActivityMs - now };
        }
        return undefined;
    }
    /** Why the person holds the /clear now, for the restart. */
    personHold(hold) {
        const wait = this.personWait(hold);
        if (wait === undefined) {
            return undefined;
        }
        return wait.by === 'button'
            ? `the person pressed Hold: ${Math.ceil(wait.msLeft / 60_000)} min left`
            : `the person was active in this tab ${Math.floor((hold.afterActivityMs - wait.msLeft) / 1000)} s ago`;
    }
    /** Starts the band's count at a request's first ask that passed every other hold, and holds until it ends. */
    countHold(ask) {
        if (ask.hold.countdownMs === 0) {
            return undefined;
        }
        const now = this.host.now();
        if (this.countdown === undefined || this.countdown.request !== ask.request) {
            this.countdown = { request: ask.request, endsAt: now + ask.hold.countdownMs };
        }
        const left = this.countdown.endsAt - now;
        return left > 0 ? `the band counts down: ${Math.ceil(left / 1000)} s left` : undefined;
    }
    /** The ask folder, asked of the CLI once (`hook clear-dir`), and again only DIR_RETRY_MS after a failure. */
    async askDir() {
        if (this.dir !== undefined) {
            return this.dir;
        }
        const now = this.host.now();
        if (this.dirFailedAt !== undefined && now - this.dirFailedAt < DIR_RETRY_MS) {
            return undefined;
        }
        const run = await this.host.cli(['hook', 'clear-dir'], '').catch(() => undefined);
        const dir = run?.exitCode === 0 ? run.stdout.trim() : '';
        if (dir === '') {
            this.dirFailedAt = now;
            return undefined;
        }
        this.dir = dir;
        return dir;
    }
}
