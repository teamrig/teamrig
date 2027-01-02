import { join } from 'node:path';
import { QUEUE_TTL_MARGIN_MINUTES } from "../config/defaults.js";
import { isNonNegativeInteger, isRecord } from "../core/guards.js";
import { ENV } from "../core/home.js";
import { isTransientFileError } from "../core/retry.js";
import { compareVersions, parseVersion } from "../core/release-version.js";
import { KIT_VERSION } from "../core/version.js";
import { AdmitFile, admitFileOf } from "./admit-file.js";
import { admissionOrder, classOf, laneOf, placeInLine } from "./admission.js";
import { ceilingFullText, heavyStart, LIGHT_START } from "./cpu-ceiling.js";
import { cappedAt, startIdleOf } from "./cpu.js";
import { charge, DEFAULT_EXPECTED_MINUTES, EMPTY_TURNS, endedAtOf, endedText, isNewerTurns, parseTurns, settle, turnsFor, turnsText } from "./class-turns.js";
import { shortText } from "./memory-gate.js";
import { isLineRequest, sharesShipSlot, takesShipSlot } from "./process-request.js";
import { queueCutoffSpan } from "./schedule.js";
import { WAIT_CAUSES } from "./wait-cause.js";
import { causeOfLockWait } from "./wait-log.js";
/**
 * The first teamrig whose release of a share also removes the share it set aside (T3336). A step can run a newer
 * teamrig than the queue that took its share (ship.ts runs its own checkout's CLI); a share set aside under an older
 * queue would outlive its step, as that queue's release looks only at the shares it knows.
 */
const FIRST_AWAY_KIT = { major: 0, minor: 448, patch: 0 };
/** True when the teamrig `kit` names releases a share set aside; a share with no kit was taken by one older still. */
function releasesAway(kit) {
    const version = kit === undefined ? undefined : parseVersion(kit);
    return version !== undefined && compareVersions(version, FIRST_AWAY_KIT) >= 0;
}
/** Tries per taking: a stale lock removed may be retaken by another step first. */
const ATTEMPTS = 3;
/**
 * How often the first in line looks, at most: it alone may take the lock, so a lock its holder released waits no
 * longer than this for the next step.
 */
export const FIRST_IN_LINE_POLL_MS = 2_000;
/**
 * How long a ticket outlives its step's wait: the last look comes at the wait's end, and no other step may remove the
 * ticket meanwhile, so a step whose live ticket is gone knows it was withdrawn.
 */
export const TICKET_GRACE_MS = 10_000;
/**
 * How often, at most, a waiting step reads its task's priority, class and front again (T4082): a change is rare, and
 * each read folds the team's register, while a minute is short beside the wait of a step behind a long run.
 */
export const REQUEST_REFRESH_MS = 60_000;
/**
 * How old a shared ticket read ({@link TicketReads}) a look may use while its step cannot take its turn yet (T7997): it
 * can only hold a step back this long, as the look that takes a turn, under the admit file, reads every ticket now.
 */
export const SHARED_READ_MS = 10_000;
/** Whether two line requests order a step the same: the same priority, class, share, front and rush. */
function sameLinePlace(a, b) {
    return a.priority === b.priority && a.class === b.class && a.classPct === b.classPct && a.frontAt === b.frontAt && a.rush?.goal === b.rush?.goal && a.rush?.endsAt === b.rush?.endsAt;
}
/** A ticket's `expiresAt` for a wait that runs out at `deadline`. */
function ticketExpiry(deadline) {
    return new Date(deadline + TICKET_GRACE_MS).toISOString();
}
/** Digits of a ticket's arrival time in its name: enough for any millisecond time, so names sort as times do. */
const ARRIVAL_DIGITS = 15;
/** A ticket's name; a writer's temporary sibling (`<name>.<pid>.<n>.tmp`) does not match. */
const TICKET_NAME = /^\d{15}-[^/\\]+\.(?:json|light)$/;
/** A share's name, its id's; a writer's temporary sibling does not match. */
const SHARE_NAME = /^[^/\\]+\.json$/;
/** An ended marker's name, its step's id's, as a share's is. */
const MARKER_NAME = SHARE_NAME;
const MARKER_SUFFIX = '.json';
/** The id of the step an ended marker named `name` (one {@link MARKER_NAME} matches) is for. */
function markerId(name) {
    return name.slice(0, -MARKER_SUFFIX.length);
}
function byAcquiredAt(a, b) {
    return Date.parse(a.acquiredAt) - Date.parse(b.acquiredAt);
}
function isTime(value) {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}
/** A record's `kit`: a version, or left out by a writer that does not name one. */
function isKit(value) {
    return value === undefined || typeof value === 'string';
}
/**
 * `value` without a `kit` that is not a version: a team's own deploy tool may write a field of that name for its own
 * use, and a field another writer adds is ignored, never a reason to read its lock as damaged and remove it.
 */
function withoutForeignKit(value) {
    return isRecord(value) && !isKit(value['kit']) ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'kit')) : value;
}
/**
 * The name a lock's, a share's and a ticket's id is stored under: `id` (T1544, T1561). It was `token`, and the secret
 * redactor reads a long quoted literal given to `token` as a secret, so a session that showed the lock filed a rotation
 * task. The name changed only once a team's own deploy tool read `id` too, since a reader that misses its id takes the
 * lock for damaged and removes it, and two steps would run at once.
 */
const STORED_ID = 'id';
/**
 * `value` with its id under `id` alone, whichever name its writer stored it under: `token` from an older teamrig or deploy
 * tool still holding a lock; `id` wins in a file holding both. No `token` stays, so a record read and written back (a
 * renewed ticket) stores its id once.
 */
function withId(value) {
    if (!isRecord(value) || !('token' in value)) {
        return value;
    }
    const { token, ...rest } = value;
    return typeof rest['id'] === 'string' || typeof token !== 'string' ? rest : { id: token, ...rest };
}
/** `record` as its file holds it: its id under {@link STORED_ID}. */
function stored(record) {
    const { id, ...rest } = record;
    return JSON.stringify({ [STORED_ID]: id, ...rest });
}
function isHostLockInfo(value) {
    return (isRecord(value) &&
        typeof value['id'] === 'string' &&
        typeof value['pid'] === 'number' &&
        typeof value['session'] === 'string' &&
        typeof value['purpose'] === 'string' &&
        isKit(value['kit']) &&
        isTime(value['acquiredAt']) &&
        isTime(value['expiresAt']) &&
        (value['awayMs'] === undefined || isNonNegativeInteger(value['awayMs'])) &&
        (value['asked'] === undefined || isAwayAsk(value['asked'])));
}
function isAwayAsk(value) {
    return isRecord(value) && isNonNegativeInteger(value['reserveMb']) && (value['request'] === undefined || isTicketRequest(value['request']));
}
function isLockWaiter(value) {
    return (isRecord(value) &&
        typeof value['id'] === 'string' &&
        typeof value['pid'] === 'number' &&
        typeof value['session'] === 'string' &&
        typeof value['purpose'] === 'string' &&
        isKit(value['kit']) &&
        isTime(value['arrivedAt']) &&
        isTime(value['expiresAt']) &&
        (value['stopsOnWithdraw'] === undefined || typeof value['stopsOnWithdraw'] === 'boolean') &&
        (value['request'] === undefined || isTicketRequest(value['request'])) &&
        (value['waitingOn'] === undefined || isWaitingOn(value['waitingOn'])) &&
        (value['back'] === undefined || typeof value['back'] === 'boolean'));
}
function isTicketRequest(value) {
    return (isLineRequest(value) &&
        isRecord(value) &&
        isNonNegativeInteger(value['needMb']) &&
        typeof value['heavy'] === 'boolean' &&
        typeof value['exclusive'] === 'boolean' &&
        (value['maxRunMinutes'] === undefined || isNonNegativeInteger(value['maxRunMinutes'])) &&
        (value['run'] === undefined || typeof value['run'] === 'string'));
}
function isWaitCause(value) {
    return WAIT_CAUSES.some((cause) => cause === value);
}
function isWaitingOn(value) {
    return isRecord(value) && isWaitCause(value['reason']) && typeof value['text'] === 'string' && isTime(value['since']);
}
/**
 * `value` without its field `key` when `is` cannot read it (a cause or a kind a later kit added): a ticket or a share
 * read as damaged is removed, and its step would lose its place, or its held MB, for a field it does not hold the host by.
 */
function withoutUnreadable(value, key, is) {
    return isRecord(value) && value[key] !== undefined && !is(value[key]) ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) : value;
}
/** A ticket's or a share's fields that {@link withoutUnreadable} drops: what a reader of the line or admission reads, never what holds the host. */
function tidyTicket(value) {
    return withoutUnreadable(withoutUnreadable(value, 'waitingOn', isWaitingOn), 'request', isTicketRequest);
}
/**
 * A lock's or a share's away fields that {@link withoutUnreadable} drops: the away times only move its step's time
 * limit (T4218), and a lock whose `asked` is dropped keeps the whole host when set aside, as a lock of an older kit does.
 */
function tidyAway(value) {
    return withoutUnreadable(withoutUnreadable(withoutUnreadable(value, 'awayMs', isNonNegativeInteger), 'awayAt', isTime), 'asked', isAwayAsk);
}
function isAwayShare(value) {
    return isHostShare(value) && isRecord(value) && (value['awayAt'] === undefined || isTime(value['awayAt'])) && (value['whole'] === undefined || typeof value['whole'] === 'boolean');
}
function isHostShare(value) {
    return (isHostLockInfo(value) &&
        isRecord(value) &&
        typeof value['reserveMb'] === 'number' &&
        Number.isSafeInteger(value['reserveMb']) &&
        value['reserveMb'] >= 0 &&
        (value['heavy'] === undefined || typeof value['heavy'] === 'boolean') &&
        (value['request'] === undefined || isTicketRequest(value['request'])));
}
/** The record `text` holds when `is` takes it, once read and passed through `tidy` (by default, as it is). */
function parseAs(text, is, tidy = (value) => value) {
    try {
        const value = tidy(withId(withoutForeignKit(JSON.parse(text))));
        return is(value) ? value : undefined;
    }
    catch {
        return undefined;
    }
}
function parseLock(text) {
    return parseAs(text, isHostLockInfo, tidyAway);
}
function parseWaiter(text) {
    return parseAs(text, isLockWaiter, tidyTicket);
}
function parseShare(text) {
    return parseAs(text, isHostShare, (value) => tidyAway(tidyTicket(value)));
}
function parseAway(text) {
    return parseAs(text, isAwayShare, (value) => tidyAway(tidyTicket(value)));
}
/**
 * `env` for a process a step starts while it holds `lock`: a `teamrig queue` that process starts (a git hook's checks
 * under a commit or a push) runs at once under the same lock, since waiting for it would wait on its own parent. It
 * carries the worker count of the step's own `fit`, and none without one: an inherited count is another step's, taken
 * on the host as it was then (a detached run started inside a fitted step).
 */
export function underLock(env, lock, fit) {
    const own = Object.fromEntries(Object.entries(env).filter(([name]) => name !== ENV.cpuWorkers));
    return { ...own, [ENV.hostLock]: lock.id, ...(fit === undefined ? {} : { [ENV.cpuWorkers]: String(fit.workers) }) };
}
/**
 * What a waiter waits on as a session reads it: `<session> (<purpose>) since <minute on zone's clock>` for a holder,
 * then its teamrig when another one took the lock (see {@link kitText}), then the steps sharing the host it still waits
 * for (`, waiting for 1 small step: <session> (<purpose>) since <minute>`).
 */
export function holderText(holder, zone) {
    switch (holder.kind) {
        case 'held': {
            const waiting = holder.waitsFor === undefined ? '' : `, waiting for ${sharesText(holder.waitsFor, zone)}`;
            return `${holder.info.session} (${holder.info.purpose}) since ${zone.minute(new Date(holder.info.acquiredAt))}${kitText(holder.info.kit)}${waiting}`;
        }
        case 'queued':
            return `${holder.first.session} (${holder.first.purpose}), next in line, ${nextInLineText(holder.first, zone)}`;
        case 'unknown':
            return 'a writer that has not finished writing';
        case 'draining':
            return sharesText(holder.shares, zone);
        case 'memory':
        case 'commit':
            return `${holder.shares.length === 0 ? '' : `${sharesText(holder.shares, zone)}; `}${shortText(holder, holder.shares.length)}`;
        case 'sessionCap':
            return `${stepsText(holder.running.length, '')} of its session running, its cap ${holder.cap}: ${heldText(holder.running, zone)}`;
        case 'heavyCap':
            return `${stepsText(holder.running.length, 'heavy ')} running, the cap ${holder.cap}: ${heldText(holder.running, zone)}`;
        case 'smallCap':
            return `${stepsText(holder.running.length, 'small ')} running, the cap ${holder.cap} (delivery.queue.maxSmallParallel): ${heldText(holder.running, zone)}`;
        case 'cpu':
            return `host CPU ${holder.idlePct}% idle, ${holder.needPct}% needed (delivery.queue.heavyIdleCpuPct) beside ${stepsText(holder.running.length, 'heavy ')}: ${heldText(holder.running, zone)}`;
        case 'full':
            return ceilingFullText(holder);
        case 'allCore':
            return `every core taken (delivery.queue.allCoreKinds) by ${heldText(holder.running, zone)}`;
        case 'shipSlot':
            return `the ship slot, held by ${heldText(holder.running, zone)}`;
        case 'admitting':
            return 'another step being admitted';
        case 'cutoff':
            return `the queue cutoff ${zone.clockSpan(new Date(holder.from), new Date(holder.until))}, held in its place until ${zone.clock(new Date(holder.until))}`;
    }
}
/** A wait cause in words, for the waiter next in line as another waiter reads it. */
const CAUSE_WORDS = {
    lock: 'the host lock',
    line: 'the line',
    draining: 'the steps sharing the host',
    memory: 'host memory',
    commit: "the host's commit charge",
    freeze: 'a deploy freeze',
    check: 'a deploy check',
    session: "its session's cap",
    heavyCap: 'the heavy cap',
    cpu: 'host CPU',
    shipSlot: 'the ship slot',
    smallCap: 'the small cap',
    cutoff: 'the queue cutoff',
    allCore: 'an all-core step',
    after: 'the tasks it follows',
};
/**
 * What the waiter next in line waits on, as its ticket last said: `waiting on host memory since <minute>`, or `waiting
 * since <its arrival>` when its ticket says nothing yet (an older kit's, or one that has not looked yet). It names the
 * cause rather than calling the waiter first in line since it arrived, which read as wrong beside a count of waiters
 * ahead that rose as later steps ranked ahead (#1441).
 */
function nextInLineText(first, zone) {
    const on = first.waitingOn;
    return on === undefined ? `waiting since ${zone.minute(new Date(first.arrivedAt))}` : `waiting on ${CAUSE_WORDS[on.reason]} since ${zone.minute(new Date(on.since))}`;
}
/** `1 step`, `2 heavy steps`: `count` steps of `kind` (a word and a space, or nothing). */
function stepsText(count, kind) {
    return `${count} ${kind}step${count === 1 ? '' : 's'}`;
}
/** Each of `steps` as a holder: `<session> (<purpose>) since <minute on zone's clock>`, joined. */
function heldText(steps, zone) {
    return steps.map((info) => holderText({ kind: 'held', info }, zone)).join(', ');
}
/** Whether `share` is a heavy step's share; an older kit's shares are all small. */
export function isHeavyShare(share) {
    return share.heavy === true;
}
/**
 * Nothing for a holder this teamrig took the lock with, else which one did: a version, or none named by a teamrig
 * older than the `kit` field or a team's own deploy tool, which may take a free lock without joining the line.
 */
function kitText(kit) {
    if (kit === KIT_VERSION) {
        return '';
    }
    return kit === undefined ? ', on an older teamrig or another deploy tool' : `, on teamrig ${kit}`;
}
/**
 * The steps sharing the host, the heavy ones first when any run: `2 small steps: <session> (<purpose>) since <minute
 * on zone's clock>, ...`, or `1 heavy step: ... and 2 small steps: ...`.
 */
export function sharesText(shares, zone) {
    const heavy = shares.filter(isHeavyShare);
    const small = shares.filter((share) => !isHeavyShare(share));
    const smallText = `${stepsText(small.length, 'small ')}: ${heldText(small, zone)}`;
    if (heavy.length === 0) {
        return smallText;
    }
    const heavyText = `${stepsText(heavy.length, 'heavy ')}: ${heldText(heavy, zone)}`;
    return small.length === 0 ? heavyText : `${heavyText} and ${smallText}`;
}
/** How many steps share the host, by kind, the heavy ones first when any run: `2 small steps`, `1 heavy step and 2 small steps`. */
export function sharesCount(shares) {
    const heavy = shares.filter(isHeavyShare).length;
    const small = stepsText(shares.length - heavy, 'small ');
    if (heavy === 0) {
        return small;
    }
    return heavy === shares.length ? stepsText(heavy, 'heavy ') : `${stepsText(heavy, 'heavy ')} and ${small}`;
}
/**
 * A waiter's report: what it waits on, then how many waiters are ahead of it in line when any are, and how many of those
 * arrived after it (`arrivedAfter`), which admission order ranked ahead of it.
 */
export function waitText(holder, ahead, zone, arrivedAfter = 0) {
    if (ahead === 0) {
        return holderText(holder, zone);
    }
    const later = arrivedAfter === 0 ? '' : ` (${arrivedAfter} arrived after this step)`;
    return `${holderText(holder, zone)}; ${ahead} ahead in line${later}`;
}
/** How many of `ahead` arrived after `own`. */
function arrivedAfterOwn(ahead, own) {
    const at = Date.parse(own.arrivedAt);
    return ahead.filter((waiter) => Date.parse(waiter.arrivedAt) > at).length;
}
/** Why a step was refused when its wait ran out: `host memory still short: …`, `session cap still reached: …` or `host lock still held by …`. */
export function busyText(holder, zone) {
    switch (holder.kind) {
        case 'memory':
        case 'commit':
            return `host memory still short: ${holderText(holder, zone)}`;
        case 'sessionCap':
            return `session cap still reached: ${holderText(holder, zone)}`;
        case 'heavyCap':
            return `heavy cap still reached: ${holderText(holder, zone)}`;
        case 'smallCap':
            return `small cap still reached: ${holderText(holder, zone)}`;
        case 'cpu':
        case 'full':
            return `host CPU still busy: ${holderText(holder, zone)}`;
        case 'allCore':
            return `every core still taken by ${heldText(holder.running, zone)}`;
        case 'shipSlot':
            return `ship slot still held: ${heldText(holder.running, zone)}`;
        case 'held':
        case 'unknown':
        case 'queued':
        case 'draining':
        case 'admitting':
            return `host lock still held by ${holderText(holder, zone)}`;
        case 'cutoff':
            return `still held by ${holderText(holder, zone)}`;
    }
}
/** The ids of `locks`, joined. */
function idsOf(locks) {
    return locks.map((lock) => lock.id).join(',');
}
/** Tells one report apart from the last: a new holder, a step its holder waits for ending, or a new place in line. */
function waitKey(holder, ahead) {
    switch (holder.kind) {
        case 'held':
            return `held ${holder.info.id} ${idsOf(holder.waitsFor ?? [])} ${ahead}`;
        case 'queued':
            return `queued ${holder.first.id} ${holder.first.waitingOn?.reason ?? ''} ${ahead}`;
        case 'unknown':
            return `unknown ${ahead}`;
        case 'draining':
        case 'memory':
        case 'commit':
            return `${holder.kind} ${idsOf(holder.shares)} ${ahead}`;
        case 'sessionCap':
        case 'heavyCap':
        case 'smallCap':
        case 'allCore':
        case 'shipSlot':
            return `${holder.kind} ${idsOf(holder.running)} ${ahead}`;
        case 'cpu':
            return `cpu ${idsOf(holder.running)} ${ahead}`;
        case 'admitting':
        case 'full':
            return `${holder.kind} ${ahead}`;
        case 'cutoff':
            return `cutoff ${holder.until} ${ahead}`;
    }
}
/**
 * One waiter's reports: `onWait` hears only a new holder or a new place in line, and each new report is what its
 * ticket says it waits on next (`WaitingOn`), its `since` kept while the cause stays the same. Another step being
 * admitted holds the admit file only for a moment, so once a wait was told, a look that finds it is passed over:
 * telling it would make the next look at the same holder new again, a line on each poll (T7666).
 */
export class WaitReports {
    onWait;
    zone;
    told;
    waitingOn;
    constructor(onWait, zone) {
        this.onWait = onWait;
        this.zone = zone;
    }
    /** Takes in the report of one look at `now`: what the ticket waits on next when it is new (and `onWait` heard it), else undefined. */
    report(holder, ahead, arrivedAfter, now) {
        if (holder.kind === 'admitting' && this.told !== undefined) {
            return undefined;
        }
        const key = `${waitKey(holder, ahead)} ${arrivedAfter}`;
        if (key === this.told) {
            return undefined;
        }
        this.told = key;
        this.onWait(holder, ahead, arrivedAfter);
        const reason = causeOfLockWait(holder);
        const since = this.waitingOn?.reason === reason ? this.waitingOn.since : new Date(now).toISOString();
        this.waitingOn = { reason, text: waitText(holder, ahead, this.zone, arrivedAfter), since };
        return this.waitingOn;
    }
}
/**
 * The ids of the steps a waiter stands behind at one look: the waiters ahead, the lock's holder and the steps it
 * waits for, the steps sharing the host, its own session's steps running at its cap, the heavy or the small steps at
 * their cap, the step holding the ship slot.
 */
function standingBehind(ahead, holder) {
    const ids = new Set(ahead.map((waiter) => waiter.id));
    switch (holder.kind) {
        case 'held':
            ids.add(holder.info.id);
            for (const share of holder.waitsFor ?? []) {
                ids.add(share.id);
            }
            break;
        case 'queued':
            ids.add(holder.first.id);
            break;
        case 'draining':
        case 'memory':
        case 'commit':
            for (const share of holder.shares) {
                ids.add(share.id);
            }
            break;
        case 'sessionCap':
        case 'heavyCap':
        case 'smallCap':
        case 'cpu':
        case 'allCore':
        case 'shipSlot':
            for (const info of holder.running) {
                ids.add(info.id);
            }
            break;
        case 'unknown':
        case 'admitting':
        case 'full':
        case 'cutoff':
            break;
    }
    return ids;
}
/** Whether `wait` is for the host's CPU, or behind a step that waits for it: no step's end is due then, and the wait does not run out (T8427). */
function waitsForCpu(wait) {
    return wait.kind === 'full' || (wait.kind === 'queued' && wait.first.waitingOn?.reason === 'cpu');
}
/** The queue cutoff holding a step in line at `now` ({@link StepAsk}'s `cutoffUtc`); undefined outside it, or with none set. */
function cutoffWaitOf(cutoffUtc, now) {
    const span = queueCutoffSpan(now, cutoffUtc);
    return span !== undefined && now >= span.from ? { kind: 'cutoff', from: span.from, until: span.to } : undefined;
}
/**
 * When a wait runs out: `maxWaitMs` after its line last moved, so a step far back in a line that keeps moving waits on
 * while the oldest work goes first. The line moved when a step this one stood behind at its last look (a waiter ahead,
 * the lock's holder, a small step sharing the host) is gone at this one. For a step that outlasts the running ones, a
 * step running on the host once half the wait is gone starts it again ({@link startAgain}).
 */
class Patience {
    maxWaitMs;
    movedAt;
    behind = new Set();
    constructor(start, maxWaitMs) {
        this.movedAt = start;
        this.maxWaitMs = maxWaitMs;
    }
    get deadline() {
        return this.movedAt + this.maxWaitMs;
    }
    /** Takes in one look at `now`, the steps this one stands behind then; true when the line moved since the last look. */
    look(behind, now) {
        const moved = [...this.behind].some((id) => !behind.has(id));
        this.behind = behind;
        if (moved) {
            this.movedAt = now;
        }
        return moved;
    }
    /** Whether half the wait or more is gone at `now`. */
    halfGone(now) {
        return now - this.movedAt >= this.maxWaitMs / 2;
    }
    /**
     * Starts the wait again from `now`, for a wait running out while a step still runs. False, changing nothing, for a wait
     * of no length, whose step asked not to wait at all.
     */
    startAgain(now) {
        if (this.maxWaitMs <= 0) {
            return false;
        }
        this.movedAt = now;
        return true;
    }
    /**
     * A hold on the whole line until `until` (the queue cutoff): the wait runs out no sooner than `maxWaitMs` after it, and
     * the steps stood behind are forgotten, as the line takes up again from there. True when that moved the wait's end.
     */
    holdUntil(until) {
        this.behind = new Set();
        if (until <= this.movedAt) {
            return false;
        }
        this.movedAt = until;
        return true;
    }
}
/**
 * One lock for the host's queued steps (builds, test runs, database scripts), held across the whole step. A step
 * takes it by creating the file; the file appears whole or not at all. A lock is stale once it expires or its
 * process is gone, and the next step removes it. A file that cannot be read is removed only after a waiter has
 * seen it so for `UNREADABLE_GRACE_MS`, since a writer that creates it in two steps may not have finished.
 * Waiters take it in their turn: each joins a line of tickets in `<lock>.queue`, and only the first live one may
 * take the lock; a ticket whose process is gone or whose wait ran out is removed by the next waiter that sees it.
 * The line is in arrival order; with admission rules in `pipeline` mode it is in admission order (`admissionOrder`:
 * p0 first, then class turn, aged priority, arrival) and split in two lanes, small steps waiting only behind small ones
 * and the rest behind the rest (`laneOf`, T3286); a heavy waiter whose session already runs its cap of heavy steps is
 * passed, as is one waiting on the host's memory while `memoryPassMinutes` lets it be passed (`placeInLine`). As that
 * order moves with the clock, a waiter that finds itself first in its lane looks again and takes
 * its turn under the admit file, `<lock>.admit` ({@link AdmitFile}), so two waiters never both take a turn as first.
 * A wait runs out only once the line has not moved for its whole length (see `Patience`), so a step far back in a line
 * that keeps moving is not refused; its ticket's expiry moves on with its wait each time the line moves. Nor does the
 * wait of a step that asks so (`outlastRunning`) run out while a step runs: one running for longer than the wait would
 * else have every step behind it refused at once, each to join again at the end (T7777). A running step's lock or share
 * expires, so none holds the line for good.
 * A step that does not join the line (an older kit, a team's own deploy tool) may still take a free lock first.
 * A session may withdraw its waiting steps (`withdraw`): each one's ticket is removed, and a step whose ticket is gone
 * stops at its next look. A step that took its turn removes its own ticket to run, so of the two removals only one
 * succeeds, and a withdrawn step never runs.
 * Small steps (`teamrig queue --small`: a spec run, a lint) share the host instead: in its turn, while the lock is not
 * held, a small step writes its share, `<lock>.shared/<id>.json`, before it leaves the line, so the next in line
 * sees it. A step that takes the lock waits, holding it, for the shares to end, so none is let in meanwhile. A share
 * whose process is gone, that expired or that cannot be read is removed by the next step that looks. A step that does
 * not know shares (an older kit) takes a free lock while they run.
 * In admission's `pipeline` mode a heavy step shares the host too, its share marked `heavy`, while fewer than
 * `maxHeavyParallel` heavy shares run, else it waits in its place on them (`heavyCap`), and a small step shares it
 * while fewer than `maxSmallParallel` small shares run, else it waits on them (`smallCap`). An exclusive step (a merge, a
 * deploy) and every heavy step in `serial` mode take the lock file instead, which waits for every share to end.
 * A step that moves a main branch (`takesShipSlot`) shares the host only while no other such step of its repository
 * does, else it waits in its place on that repository's ship slot (`shipSlot`, T2727, #1711), which other steps pass.
 * With a memory gate in its ports, the first in line takes the lock or a share only once the gate finds the host's
 * memory has room for it, the MB held for the small steps sharing the host counted as taken; until then it waits in
 * its place, and a lone step is gated as much as one beside others. In arrival order a later step never passes a step
 * waiting on memory; in admission order it does while `placeInLine` lets it, then waits on its own memory gate.
 */
export class HostLock {
    static UNREADABLE_GRACE_MS = 10_000;
    path;
    queue;
    shared;
    admit;
    turns;
    ended;
    away;
    status;
    ttlMs;
    ports;
    constructor(path, ttlMs, ports) {
        this.path = path;
        this.queue = `${path}.queue`;
        this.shared = `${path}.shared`;
        this.away = `${path}.away`;
        this.status = `${path}.status`;
        this.admit = new AdmitFile(admitFileOf(path), ports);
        this.turns = `${path}.turns.json`;
        this.ended = `${path}.ended`;
        this.ttlMs = ttlMs;
        this.ports = ports;
    }
    /**
     * Takes the lock when it is free or stale, else names its holder. `removeUnknown`: an unreadable file is
     * removed and the lock taken, for a waiter that has seen it so long enough. It does not look at the line.
     */
    async tryTake(session, purpose, removeUnknown = false) {
        return this.take(session, purpose, removeUnknown, undefined, { pid: this.ports.pid });
    }
    /**
     * {@link tryTake}, the lock carrying `id` when given (a waiter's ticket id), else a new one each attempt, and naming
     * `holding` as its holder.
     */
    async take(session, purpose, removeUnknown, id, holding) {
        let mayRemoveUnknown = removeUnknown;
        for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
            const lock = this.newLock(session, purpose, id ?? this.ports.newId(), holding);
            if (await this.ports.files.createExclusive(this.path, stored(lock))) {
                return { kind: 'taken', lock };
            }
            const seen = await this.read();
            if (seen.kind === 'unknown') {
                if (!mayRemoveUnknown) {
                    return { kind: 'busy', holder: { kind: 'unknown' } };
                }
                mayRemoveUnknown = false;
                await this.removeAt(this.path, (text) => text === seen.text);
            }
            else if (seen.kind === 'held') {
                if (!this.isStale(seen.info)) {
                    return { kind: 'busy', holder: await this.heldBy(seen.info) };
                }
                await this.removeAt(this.path, (text) => parseLock(text)?.id === seen.info.id);
            }
        }
        const last = await this.read();
        return { kind: 'busy', holder: last.kind === 'held' ? await this.heldBy(last.info) : { kind: 'unknown' } };
    }
    /**
     * The holder `info` names, with the small steps sharing the host, which a holder that names its teamrig waits to end
     * before its step runs (`drain`); one without a `kit` (an older teamrig or a team's own deploy tool) runs beside them.
     */
    async heldBy(info) {
        if (info.kit === undefined) {
            return { kind: 'held', info };
        }
        const waitsFor = await this.shares();
        return waitsFor.length === 0 ? { kind: 'held', info } : { kind: 'held', info, waitsFor };
    }
    /**
     * Takes the lock in its turn: joins the line, then looks again every `pollMs` (the first in line every
     * `FIRST_IN_LINE_POLL_MS` at most) until its line has not moved for `maxWaitMs`, and leaves the line when done.
     * `onWait` hears each new holder or place in line once, with the number of waiters ahead, and the step's ticket says
     * it as its `waitingOn` from then on. A lock taken then waits,
     * held, for the steps sharing the host to end. With an `ask` whose need shares, a small step shares the host in its
     * turn instead (see the class), and so does a heavy step that is not `exclusive` in admission's `pipeline` mode, while
     * fewer than `maxHeavyParallel` heavy steps share it; its reserve is the MB the memory gate needs for it. Busy when the wait ran out;
     * withdrawn when its ticket was withdrawn before it took its turn. Once `stop` aborts, the wait rejects with its
     * reason before its next look, as `fetch` does, leaving the line and releasing a lock it held while the small steps
     * ended, so a step no one waits for any more never takes the lock.
     */
    async acquire(session, purpose, maxWaitMs, pollMs, onWait, ask = {}, stop) {
        const patience = new Patience(this.ports.clock.now(), maxWaitMs);
        const ticket = await this.joinLine(session, purpose, patience.deadline, this.ticketRequestOf(ask, await this.rulesNow()), ask);
        const reports = new WaitReports(onWait, this.ports.zone);
        let result;
        try {
            const waited = await this.waitInLine(ticket, patience, pollMs, reports, ask, stop);
            result = waited.kind === 'taken' ? await this.orGiveUp(waited, () => this.settleIn(waited, ticket, patience, reports, ask, stop)) : waited;
        }
        catch (error) {
            await this.leaveLine(ticket);
            throw error;
        }
        if (result.kind !== 'taken') {
            await this.ports.files.remove(join(this.queue, ticket.name));
        }
        return result;
    }
    /** From a hold just taken to its step's run: the whole host waits for the shares to end ({@link drain}), then the ticket goes ({@link commit}). */
    async settleIn(taken, ticket, patience, reports, ask, stop) {
        const result = taken.sharing === undefined && taken.away === undefined ? await this.drain(taken, ticket, patience, reports, ask, stop) : taken;
        return result.kind === 'taken' ? this.commit(result, ticket) : result;
    }
    /**
     * Runs `go` for the hold just `taken`, and gives the hold up when it throws: its step never runs, and a hold
     * naming a live process, such as the queue's dispatcher, would else keep every step out until it expires (T7087).
     * The error thrown is `go`'s; a giving up that fails too says nothing more of it, and leaves the hold to its expiry.
     */
    async orGiveUp(taken, go) {
        try {
            return await go();
        }
        catch (error) {
            await this.giveUp(taken).catch(() => false);
            throw error;
        }
    }
    /** Gives up what a step that will not run has `taken`: the lock or share, or the away record of a light step. */
    async giveUp({ lock, away }) {
        return away === true ? this.ports.files.remove(join(this.away, `${lock.id}.json`)) : this.dropHeld(lock.id);
    }
    /** Removes the ticket of a wait that threw, whose error stands: a ticket that cannot be removed goes stale with its wait's end. */
    async leaveLine(ticket) {
        await this.ports.files.remove(join(this.queue, ticket.name)).catch(() => false);
    }
    /**
     * Releases a lock or share this step took; false when it is no longer the holder (it expired and another step took
     * it). Its end is marked first while its class's charge is open ({@link markEnded}). A share set aside
     * ({@link setAside}) is dropped, its end marked as it stepped away.
     */
    async release(lock) {
        const name = `${lock.id}.json`;
        if (!SHARE_NAME.test(name)) {
            return this.dropHeld(lock.id);
        }
        // The step's status file goes with it: a reader shows one only for a step that runs or waits.
        await this.ports.files.remove(join(this.status, name));
        return (await this.ports.files.remove(join(this.away, name))) || this.dropHeld(lock.id);
    }
    /**
     * The file the step holding `id` may write its status to (`$TEAMRIG_STEP_STATUS`), one JSON object such as a merge's
     * read of its pull request's checks, for `teamrig queue --json` to show; removed when the step releases its hold.
     */
    statusPathOf(id) {
        return join(this.status, `${id}.json`);
    }
    /**
     * The shares set aside while their steps wait on a remote service ({@link setAside}), oldest first, one whose step's
     * process is gone or that cannot be read left out; takes and removes nothing. Each names when it was set aside
     * (`awayAt`), for a reader to stop its run limit's clock meanwhile (T4218).
     */
    async asideShares() {
        const { files } = this.ports;
        const found = [];
        for (const name of (await files.list(this.away)).filter((entry) => SHARE_NAME.test(entry))) {
            const text = await files.read(join(this.away, name));
            const share = text === undefined ? undefined : parseAway(text);
            if (share !== undefined && this.ports.alive(share.pid)) {
                found.push(share);
            }
        }
        return found.sort(byAcquiredAt);
    }
    /**
     * Marks the end of the step holding `id` and removes its lock file or share; false when it holds neither. A taking
     * that ends before its step runs is given up through this, not {@link release}: a step taking back its share still
     * has the record of the one it set aside, which a release would drop in place of the lock (T7087).
     */
    async dropHeld(id) {
        let dropped = false;
        try {
            await this.markEnded(id);
        }
        finally {
            // A mark that cannot be written costs its class one correction; a hold left behind would cost every step its turn.
            dropped = await this.removeHeld(id);
        }
        return dropped;
    }
    /** Removes the lock file or share the taking with `id` holds; false when it holds neither. */
    async removeHeld(id) {
        if (await this.removeAt(this.path, (text) => parseLock(text)?.id === id)) {
            return true;
        }
        const share = await this.shareWith(id);
        if (share === undefined) {
            return false;
        }
        await this.ports.files.remove(share.path);
        return true;
    }
    /**
     * Sets aside the share `id` while its step only waits on a remote service, such as a merge waiting on a pull
     * request's checks (`teamrig step-away`): the share is released, so the ship slot, its heavy place and its MB go to
     * the next step in line, and kept in `<lock>.away/<id>.json` for {@link takeBack}. Its end is marked as a release's
     * is, so its class is charged the minutes it ran. A step holding the whole host keeps it: the lock file is the only
     * guard of a team whose own deploy tool takes it, and the shares it let end are not waiting to come back. A share an
     * older teamrig took is kept too ({@link FIRST_AWAY_KIT}). A step admitted away (T7350, `light`) sets its
     * whole host aside too, as it opted in to stepping back before its local work; and a step already away stays so.
     */
    async setAside(id) {
        const found = await this.shareWith(id);
        if (found === undefined || this.isStale(found.share)) {
            const seen = await this.read();
            if (seen.kind === 'held' && seen.info.id === id && !this.isStale(seen.info)) {
                return seen.info.asked === undefined ? { kind: 'whole', lock: seen.info } : this.wholeAside(seen.info, seen.info.asked);
            }
            const away = await this.awayWith(id);
            return away === undefined ? { kind: 'none' } : { kind: 'aside', share: away };
        }
        if (!releasesAway(found.share.kit)) {
            return { kind: 'olderKit', share: found.share };
        }
        // Not release(): it would take the away file just written for a share already set aside, and drop that instead.
        const away = { ...found.share, awayAt: new Date(this.ports.clock.now()).toISOString() };
        await this.ports.files.write(join(this.away, `${id}.json`), stored(away));
        await this.dropHeld(id);
        return { kind: 'aside', share: found.share };
    }
    /** Sets aside the whole host `lock` a step admitted away took back, kept to be taken back whole asking `asked` again. */
    async wholeAside(lock, asked) {
        const { asked: _asked, ...info } = lock;
        const share = { ...info, reserveMb: asked.reserveMb, heavy: true, ...(asked.request === undefined ? {} : { request: asked.request }) };
        const away = { ...share, whole: true, awayAt: new Date(this.ports.clock.now()).toISOString() };
        await this.ports.files.write(join(this.away, `${lock.id}.json`), stored(away));
        await this.dropHeld(lock.id);
        return { kind: 'aside', share };
    }
    /** The share set aside under `id` while its step lives; undefined when there is none. */
    async awayWith(id) {
        const name = `${id}.json`;
        if (!SHARE_NAME.test(name)) {
            return undefined;
        }
        const text = await this.ports.files.read(join(this.away, name));
        const away = text === undefined ? undefined : parseAway(text);
        return away !== undefined && away.id === id && this.ports.alive(away.pid) ? away : undefined;
    }
    /**
     * Takes back in its turn the share `id` set aside ({@link setAside}), for the local work its step goes on with (a
     * re-run once main moved): it waits in line as the step it was, at the place of its first taking, asking what it
     * asked, and its share names the step's process again. `none` when no live step set a share aside with the id; the
     * kept share then goes. Its new taking opens a new charge for its class under the same id, which the end marked as
     * it stepped away does not close ({@link settle}).
     */
    async takeBack(id, maxWaitMs, pollMs, onWait, stop) {
        const { files } = this.ports;
        const name = `${id}.json`;
        if (!SHARE_NAME.test(name)) {
            return { kind: 'none' };
        }
        const path = join(this.away, name);
        const text = await files.read(path);
        const share = text === undefined ? undefined : parseAway(text);
        if (share === undefined || share.id !== id || !this.ports.alive(share.pid)) {
            await files.remove(path);
            return { kind: 'none' };
        }
        const whole = share.whole === true;
        const asked = { reserveMb: share.reserveMb, ...(share.request === undefined ? {} : { request: share.request }) };
        const ask = {
            need: { shares: share.heavy !== true, reserveMb: share.reserveMb },
            ...(whole ? { exclusive: true } : {}),
            ...(share.request === undefined ? {} : { request: share.request }),
            arrivedAt: Date.parse(share.acquiredAt),
            outlastRunning: true,
            back: { id, pid: share.pid, awayMs: share.awayMs ?? 0, ...(share.awayAt === undefined ? {} : { awayAt: Date.parse(share.awayAt) }), ...(whole ? { asked } : {}) },
        };
        const taking = await this.acquire(share.session, share.purpose, maxWaitMs, pollMs, onWait, ask, stop);
        if (taking.kind === 'taken') {
            await this.orGiveUp(taking, () => files.remove(path));
        }
        return taking;
    }
    /**
     * The ms the step holding `id` has spent with its share set aside so far (T4218): the time before its taking now and,
     * while it is set aside or back in line to take it back, the time since it stepped away. Read in that order, as a
     * taking back writes its share before it removes the away record, so a step coming back meanwhile is seen in one of
     * them. 0 for an id nothing holds or set aside.
     */
    async awayMs(id) {
        const name = `${id}.json`;
        if (!SHARE_NAME.test(name)) {
            return 0;
        }
        const text = await this.ports.files.read(join(this.away, name));
        const away = text === undefined ? undefined : parseAway(text);
        if (away !== undefined && away.id === id) {
            const since = away.awayAt === undefined ? 0 : Math.max(0, this.ports.clock.now() - Date.parse(away.awayAt));
            return (away.awayMs ?? 0) + since;
        }
        const held = await this.shareWith(id);
        if (held !== undefined) {
            return held.share.awayMs ?? 0;
        }
        const seen = await this.read();
        return seen.kind === 'held' && seen.info.id === id ? (seen.info.awayMs ?? 0) : 0;
    }
    /**
     * Marks the end of the step that took `id` (`<lock>.ended/<id>.json`) while its class's charge in the turns file is
     * open, so the next admission corrects that charge to the minutes the step ran. It is written before the lock or share
     * goes ({@link turnsLook} says why); a step admitted with no charge (`serial`, or no request) marks nothing.
     */
    async markEnded(id) {
        const { files, clock } = this.ports;
        const name = `${id}${MARKER_SUFFIX}`;
        if (!MARKER_NAME.test(name) || !parseTurns(await files.read(this.turns)).open.some(({ ticket }) => ticket === id)) {
            return;
        }
        await files.write(join(this.ended, name), endedText(new Date(clock.now()).toISOString()));
    }
    /** The lock or share while the taking with `id` holds it and it is not stale; undefined otherwise. Takes and removes nothing. */
    async heldWith(id) {
        const seen = await this.read();
        if (seen.kind === 'held' && seen.info.id === id) {
            return this.isStale(seen.info) ? undefined : seen.info;
        }
        const share = (await this.shareWith(id))?.share;
        return share === undefined || this.isStale(share) ? undefined : share;
    }
    /**
     * The live waiters in the order they are let in: arrival order (no admission rules, or `serial`), else admission order
     * (`pipeline`) by the class turns as they stand; takes, removes and writes nothing. A waiter whose session runs its
     * cap of steps keeps its place here, though later ones pass it while it waits ({@link placeInLine}).
     */
    async line() {
        const line = await this.tickets();
        const admission = await this.rulesNow();
        if (admission === undefined || admission.mode === 'serial') {
            return line.map(({ waiter }) => waiter);
        }
        const state = await this.state();
        const running = [...(state.kind === 'held' ? [state.info.id] : []), ...(await this.shares()).map(({ id }) => id)];
        const turns = await this.turnsLook(new Set(running));
        const waiting = new Set(line.map(({ waiter }) => classOf(waiter, admission)));
        return admissionOrder(line, this.ports.clock.now(), admission, turnsFor(turns.state, waiting)).map(({ waiter }) => waiter);
    }
    /**
     * Withdraws the waiting steps of `session` that `chosen` picks: removes each one's ticket, so the step stops at its
     * next look and never runs. A step that took its turn first is named running, or gone from the line; an older kit's
     * step is kept, its ticket left, as removing it would only cost the step its place.
     */
    async withdraw(session, chosen) {
        return await this.withdrawWhere((waiter) => waiter.session === session && chosen(waiter));
    }
    /**
     * Withdraws the waiting tickets of `runs` ({@link withdraw}), whatever their session: each only where both its process
     * and its detached run match, as one dispatcher's runs share its pid and a run taken on by another process waits there
     * under the same id. A ticket that names no run matches none.
     */
    async withdrawRuns(runs) {
        return await this.withdrawWhere(({ pid, request }) => runs.some((one) => one.pid === pid && one.run === request?.run));
    }
    /** Withdraws the waiting steps `chosen` picks, as {@link withdraw} says. */
    async withdrawWhere(chosen) {
        const done = [];
        for (const { name, waiter } of await this.tickets()) {
            if (!chosen(waiter)) {
                continue;
            }
            if (waiter.stopsOnWithdraw !== true) {
                done.push({ kind: 'kept', waiter });
            }
            else if (await this.removeTicket(name)) {
                done.push({ kind: 'withdrawn', waiter });
            }
            else {
                done.push({ kind: (await this.heldWith(waiter.id)) === undefined ? 'left' : 'running', waiter });
            }
        }
        return done;
    }
    /** The steps sharing the host (small, or heavy in `pipeline` mode), oldest first, a stale share left out; takes and removes nothing. */
    async shares() {
        return (await this.shareFiles()).flatMap(({ share }) => (share === undefined || this.isStale(share) ? [] : [share])).sort(byAcquiredAt);
    }
    /** The lock's state, taking and removing nothing, for a reader that only shows it. */
    async state() {
        const seen = await this.read();
        switch (seen.kind) {
            case 'missing':
                return { kind: 'free' };
            case 'unknown':
                return { kind: 'unknown' };
            case 'held':
                return this.isStale(seen.info) ? { kind: 'stale', info: seen.info } : seen;
        }
    }
    /** Looks in line until this step takes the lock, or a share when `ask` holds one ({@link holdOf}), in its turn, or its wait runs out; rejects once `stop` aborts. */
    async waitInLine(ticket, patience, pollMs, reports, ask, stop) {
        const { clock, sleep } = this.ports;
        let unknownSince;
        let requestReadAt = clock.now();
        for (;;) {
            stop?.throwIfAborted();
            if (clock.now() - requestReadAt >= REQUEST_REFRESH_MS) {
                requestReadAt = clock.now();
                if (!(await this.readRequestAgain(ticket))) {
                    return this.outOfLine(ticket);
                }
            }
            const cutoff = cutoffWaitOf(ask.cutoffUtc, clock.now());
            if (cutoff !== undefined) {
                ticket.waitedOn = cutoff;
                if (!(await this.holdOn(ticket, patience, cutoff, reports))) {
                    return this.outOfLine(ticket);
                }
                await sleep(Math.min(pollMs, cutoff.until - clock.now()));
                continue;
            }
            const removeUnknown = unknownSince !== undefined && clock.now() - unknownSince >= HostLock.UNREADABLE_GRACE_MS;
            let looked;
            try {
                looked = await this.lookInLine(ticket, removeUnknown, ask, await this.rulesNow());
            }
            catch (error) {
                // A look reads every ticket in line, and Windows refuses each open of one pending its delete until its last
                // reader closes it, past the read's own retries under load (T3201). That says nothing of this step's place, so
                // the look is passed, never taking a turn past a ticket it could not read, and the wait goes on.
                const left = patience.deadline - clock.now();
                if (!isTransientFileError(error) || left <= 0) {
                    throw error;
                }
                await sleep(Math.min(pollMs, left));
                continue;
            }
            if (looked === undefined) {
                return this.outOfLine(ticket);
            }
            const { ahead, look: result } = looked;
            if (result.kind === 'taken') {
                return result;
            }
            const { holder } = result;
            ticket.waitedOn = holder;
            unknownSince = holder.kind === 'unknown' ? (unknownSince ?? clock.now()) : undefined;
            const waitingOn = reports.report(holder, ahead.length, arrivedAfterOwn(ahead, ticket.waiter), clock.now());
            if (!(await this.waitOn(ticket, patience, standingBehind(ahead, holder), waitingOn)) || !(await this.outlast(ticket, patience, ask))) {
                return this.outOfLine(ticket);
            }
            const left = patience.deadline - clock.now();
            if (left <= 0) {
                return result;
            }
            await sleep(Math.min(ahead.length === 0 ? Math.min(pollMs, FIRST_IN_LINE_POLL_MS) : pollMs, left));
        }
    }
    /**
     * One look in line under `admission`, the rules as this look read them: in arrival order (none, or `serial`), or in
     * admission order (`pipeline`), where a
     * step that finds itself first looks again under the admit file and takes its turn there, keeping the class turns
     * ({@link keepTurns}); while another step holds that file, it waits on it (`admitting`). Undefined once its ticket is
     * gone, withdrawn. A look that took its turn and then throws gives it up, so the next look finds no hold of its own to wait on.
     */
    async lookInLine(ticket, removeUnknown, ask, admission) {
        ticket.passedCeiling = false;
        if (admission === undefined || admission.mode === 'serial') {
            const ahead = await this.waitersAhead(ticket);
            return ahead === undefined ? undefined : { ahead, look: await this.inTurn(ticket, ahead, removeUnknown, ask, admission) };
        }
        const view = await this.placeOf(ticket, admission, SHARED_READ_MS);
        if (view === undefined) {
            return undefined;
        }
        if (view.place.capped !== undefined || view.place.ahead.length > 0) {
            return this.lookFrom(view.place, ticket, removeUnknown, ask, admission);
        }
        const claim = await this.admit.claim(ticket.waiter.id);
        if (claim === undefined) {
            return { ahead: [], look: { kind: 'busy', holder: { kind: 'admitting' } } };
        }
        let looked;
        ticket.admitting = true;
        try {
            looked = await this.lookAdmitting(ticket, removeUnknown, ask, admission);
        }
        catch (error) {
            await this.admit.release(claim).catch(() => undefined);
            throw error;
        }
        finally {
            ticket.admitting = false;
        }
        const release = () => this.admit.release(claim);
        await (looked?.look.kind === 'taken' ? this.orGiveUp(looked.look, release) : release());
        return looked;
    }
    /** {@link lookInLine}'s look of a step first in line, under the admit file it claimed. */
    async lookAdmitting(ticket, removeUnknown, ask, admission) {
        const view = await this.placeOf(ticket, admission, 0);
        if (view === undefined) {
            return undefined;
        }
        const looked = await this.lookFrom(view.place, ticket, removeUnknown, ask, admission);
        const { look } = looked;
        // A light step holds nothing yet: its class is charged at each taking of the whole host.
        await (look.kind === 'taken' ? this.orGiveUp(look, () => this.keepTurns(view, look.away === true ? undefined : this.openCharge(ticket.waiter, ask.need))) : this.keepTurns(view, undefined));
        return looked;
    }
    /** One look from `place`: its session's cap when reached, else its turn behind the waiters ahead ({@link inTurn}). */
    async lookFrom(place, ticket, removeUnknown, ask, rules) {
        const look = place.capped === undefined ? await this.inTurn(ticket, place.ahead, removeUnknown, ask, rules) : { kind: 'busy', holder: place.capped };
        return { ahead: place.ahead, look };
    }
    /**
     * One look in line for a light step: it starts once no light one is ahead and the host's CPU has room, beside whatever
     * runs. Its record `<lock>.away/<id>.json` names this process, so it goes once this process is gone
     * ({@link dropGoneAway}), and its release removes it.
     */
    async startInTurn(ticket, ahead, need) {
        const [first] = ahead;
        if (first !== undefined) {
            return { kind: 'busy', holder: { kind: 'queued', first } };
        }
        const passed = await this.passCeiling(ticket, 'light');
        if (passed.kind !== 'room') {
            return { kind: 'busy', holder: passed };
        }
        const { waiter } = ticket;
        const lock = this.newLock(waiter.session, waiter.purpose, waiter.id, { pid: this.ports.pid });
        const share = {
            ...lock,
            reserveMb: this.heldMbOf(need),
            heavy: true,
            ...(waiter.request === undefined ? {} : { request: waiter.request }),
            whole: true,
            awayAt: new Date(this.ports.clock.now()).toISOString(),
        };
        await this.ports.files.write(join(this.away, `${lock.id}.json`), stored(share));
        return { kind: 'taken', lock, away: true };
    }
    /** One look in its turn behind the waiters `ahead`: the lock for a step that takes the whole host ({@link takeInTurn}), else a share of it ({@link shareInTurn}). */
    async inTurn(ticket, ahead, removeUnknown, ask, rules) {
        const hold = this.holdOf(ask, rules);
        const holding = this.holdingOf(ask.back);
        if (hold.kind === 'away') {
            return this.startInTurn(ticket, ahead, ask.need);
        }
        return hold.kind === 'whole' ? this.takeInTurn(ticket, ahead, removeUnknown, ask.need, holding) : this.shareInTurn(ticket, ahead, removeUnknown, ask.need, hold, holding);
    }
    /**
     * Who a taking now is held by: a step taking back its share by its own process, not the command that asks for it,
     * with the ms it has spent away until now (StepBack); any other by this process.
     */
    holdingOf(back) {
        if (back === undefined) {
            return { pid: this.ports.pid };
        }
        const since = back.awayAt === undefined ? 0 : Math.max(0, this.ports.clock.now() - back.awayAt);
        return { pid: back.pid, awayMs: back.awayMs + since, ...(back.asked === undefined ? {} : { asked: back.asked }) };
    }
    /** The rules the line is ordered by as the team's config reads now ({@link HostLockPorts.admission}); none for a lock with no rules. */
    async rulesNow() {
        return this.ports.admission?.rules();
    }
    /**
     * How a step that asks `ask` holds the host: the whole of it (the lock file) when exclusive; a small share when its
     * need shares, in admission's `pipeline` mode at most `maxSmallParallel` at once; a heavy share in `pipeline` mode,
     * at most `maxHeavyParallel` at once; else the whole host.
     */
    holdOf(ask, admission) {
        if (ask.light === true) {
            return { kind: 'away' };
        }
        if (ask.exclusive === true) {
            return { kind: 'whole' };
        }
        if (ask.need?.shares === true) {
            return { kind: 'small', cap: admission?.mode === 'pipeline' ? admission.maxSmallParallel : undefined };
        }
        return admission?.mode === 'pipeline' ? { kind: 'heavy', cap: admission.maxHeavyParallel } : { kind: 'whole' };
    }
    /**
     * Where `ticket` stands in the line in admission order under `rules`, given the steps running now (the lock's live
     * holder and the live shares, each small or not) and the class turns with the steps' ends read; undefined once its
     * ticket is gone, withdrawn. The other tickets' text may be a shared read up to `maxAgeMs` old; which of them stand in
     * the line is read now.
     */
    async placeOf(ticket, rules, maxAgeMs) {
        const line = await this.liveLine(ticket, maxAgeMs);
        if (line === undefined) {
            return undefined;
        }
        const running = await this.running();
        const turns = await this.turnsLook(new Set(running.map(({ info }) => info.id)));
        const waiting = new Set(line.map(({ waiter }) => classOf(waiter, rules)));
        const steps = running.map(({ info, small, shipSlot, shipRepo }) => ({ session: info.session, small, shipSlot, ...(shipRepo === undefined ? {} : { shipRepo }) }));
        const now = this.ports.clock.now();
        const place = placeInLine(admissionOrder(line, now, rules, turnsFor(turns.state, waiting)), ticket.name, steps, rules, now);
        if (place === undefined) {
            return undefined;
        }
        const ahead = place.ahead.map(({ waiter }) => waiter);
        if (place.kind === 'inLine') {
            return { place: { ahead }, turns, waiting };
        }
        const mine = running.filter(({ info, small }) => !small && info.session === ticket.waiter.session);
        const capped = { kind: 'sessionCap', cap: place.cap, running: mine.map(({ info }) => info) };
        return { place: { ahead, capped }, turns, waiting };
    }
    /**
     * The class turns as they stand, given the ids of the steps running now (`running`: the lock's live holder and the
     * live shares), which the caller reads BEFORE this reads the ended markers: a release writes its marker before it
     * removes its lock or share, so a step that ends meanwhile is seen running or ended, never neither, which would close
     * its charge as a dead step's and drop the correction to the minutes it ran.
     */
    async turnsLook(running) {
        const { files } = this.ports;
        const text = await files.read(this.turns);
        const markers = (await files.list(this.ended)).filter((name) => MARKER_NAME.test(name));
        const ended = new Map();
        for (const name of markers) {
            const endedAt = endedAtOf(await files.read(join(this.ended, name)));
            if (endedAt !== undefined) {
                ended.set(markerId(name), endedAt);
            }
        }
        return { text, state: settle(parseTurns(text), ended, running), markers };
    }
    /**
     * Keeps, under the admit file, the class turns this admission read (`view`): with the steps' ends settled, and with
     * `step`'s charge when a step was admitted. It writes the turns file when that changed it (a missing file with no
     * turns stays missing), then removes each ended marker it read that no open charge names. In that order: a step that
     * stops between the two leaves markers whose charges are closed, which the next admission removes, never counting an
     * end twice. A turns file a newer teamrig wrote is kept as it is, its markers too, for a teamrig that reads it.
     */
    async keepTurns(view, step) {
        const { files } = this.ports;
        const { turns, waiting } = view;
        if (isNewerTurns(turns.text)) {
            return;
        }
        const next = step === undefined ? turns.state : charge(turns.state, step, waiting);
        const text = turnsText(next);
        if (text !== (turns.text ?? turnsText(EMPTY_TURNS))) {
            await files.write(this.turns, text);
        }
        const open = new Set(next.open.map(({ ticket }) => ticket));
        for (const name of turns.markers.filter((marker) => !open.has(markerId(marker)))) {
            await files.remove(join(this.ended, name));
        }
    }
    /**
     * The charge a step admitted now opens for its class: the minutes its need expects it to run, else
     * {@link DEFAULT_EXPECTED_MINUTES}. None for a step whose ticket names no request, as only a request gives its class's
     * allocation percent.
     */
    openCharge(waiter, need) {
        const { request } = waiter;
        if (request === undefined) {
            return undefined;
        }
        const at = new Date(this.ports.clock.now()).toISOString();
        return { ticket: waiter.id, class: request.class, pct: request.classPct, at, minutes: need?.expectedMinutes ?? DEFAULT_EXPECTED_MINUTES };
    }
    /** The steps running on the host: the lock's live holder, then the live shares, oldest first (a stale share is removed). */
    async running() {
        const seen = await this.read();
        const holder = seen.kind === 'held' && !this.isStale(seen.info) ? [{ info: seen.info, small: false, shipSlot: false }] : [];
        const shares = (await this.liveShares()).map((share) => ({
            info: share,
            small: !isHeavyShare(share),
            shipSlot: takesShipSlot(share.request?.kind),
            ...(share.request?.repo === undefined ? {} : { shipRepo: share.request.repo }),
        }));
        return [...holder, ...shares];
    }
    /**
     * Holds a lock just taken until the steps sharing the host end and then, where it was not asked yet, until the CPU
     * ceiling has room for its step, looking every `FIRST_IN_LINE_POLL_MS`; no new
     * one is let in meanwhile, as the lock is held. Gives up, releasing the lock, when its wait runs out (no small step
     * ended for its whole length, unless the step outlasts the running ones) or the lock would expire, so it never goes stale while held, and when its ticket was
     * withdrawn meanwhile. A lock that waited is renewed, so its step gets its whole time. Once `stop` aborts it rejects
     * with the stop's reason; that, like any error it throws, gives the lock up ({@link orGiveUp}).
     */
    async drain(taken, ticket, patience, reports, ask, stop) {
        const { clock, sleep } = this.ports;
        let { lock } = taken;
        let startIdle = startIdleOf(taken);
        let waited = false;
        for (;;) {
            stop?.throwIfAborted();
            const shares = await this.liveShares();
            let holder = { kind: 'draining', shares };
            if (shares.length === 0) {
                const passed = ticket.passedCeiling ? undefined : await this.passCeiling(ticket, 'heavy');
                if (passed === undefined || passed.kind === 'room') {
                    startIdle = passed?.startIdle ?? startIdle;
                    return { kind: 'taken', lock: waited ? await this.renew(lock) : lock, ...startIdle };
                }
                holder = passed;
            }
            ticket.waitedOn = holder;
            const waitingOn = reports.report(holder, 0, 0, clock.now());
            if (!(await this.waitOn(ticket, patience, standingBehind([], holder), waitingOn)) || !(await this.outlast(ticket, patience, ask))) {
                await this.dropHeld(lock.id);
                return this.outOfLine(ticket);
            }
            // The wait for the CPU has no end of its own, so the lock must not run out under it.
            if (holder.kind === 'full' && Date.parse(lock.expiresAt) - clock.now() < this.ttlMs / 2) {
                lock = await this.renew(lock);
            }
            const left = Math.min(patience.deadline, Date.parse(lock.expiresAt)) - clock.now();
            if (left <= 0) {
                await this.dropHeld(lock.id);
                return { kind: 'busy', holder };
            }
            waited = true;
            await sleep(Math.min(FIRST_IN_LINE_POLL_MS, left));
            if ((await this.ports.files.read(join(this.queue, ticket.name))) === undefined) {
                await this.dropHeld(lock.id);
                return this.outOfLine(ticket);
            }
        }
    }
    /**
     * A step that took its turn removes its own ticket to run: when a withdraw removed it first, the lock or share just
     * taken is released and the step is withdrawn.
     */
    async commit(taken, ticket) {
        if (await this.ports.files.remove(join(this.queue, ticket.name))) {
            return taken;
        }
        await this.giveUp(taken);
        return this.outOfLine(ticket);
    }
    /**
     * How a step whose ticket left the line without it ended: withdrawn, or, once the ticket's own expiry has passed, out
     * of time. A look that comes later than `TICKET_GRACE_MS` after the wait's end, as on a loaded host, finds its ticket
     * removed as stale by another waiter, which no one withdrew (T7777). A withdraw just before the expiry reads as out of
     * time too: either way the step does not run.
     */
    outOfLine(ticket) {
        const expired = Date.parse(ticket.waiter.expiresAt) <= this.ports.clock.now();
        return expired ? { kind: 'busy', holder: ticket.waitedOn } : { kind: 'withdrawn' };
    }
    /**
     * Takes in a look that found this step behind the steps `behind`, with what it waits on when that is new: when the
     * line moved, its wait runs out later and its ticket says so, so no waiter removes it as stale meanwhile; a new
     * `waitingOn` goes in the same write. False when its ticket was withdrawn.
     */
    async waitOn(ticket, patience, behind, waitingOn) {
        const moved = patience.look(behind, this.ports.clock.now());
        if (!moved && waitingOn === undefined) {
            return true;
        }
        const expiresAt = ticketExpiry(patience.deadline);
        return this.rewrite(ticket, waitingOn === undefined ? { ...ticket.waiter, expiresAt } : { ...ticket.waiter, expiresAt, waitingOn });
    }
    /**
     * Starts the wait again, on its ticket too, once half of it is gone, for a step that waits for the host's CPU
     * ({@link waitsForCpu}), and for one that outlasts the running ones while a step runs. Not only at its end: a look late by more than `TICKET_GRACE_MS` would find the ticket already removed as
     * stale, and every step behind a long run would lose its place (T7777). False when its ticket left the line.
     */
    async outlast(ticket, patience, ask) {
        const { clock } = this.ports;
        if (!patience.halfGone(clock.now())) {
            return true;
        }
        const outlasts = waitsForCpu(ticket.waitedOn) || (ask.outlastRunning === true && (await this.running()).length > 0);
        if (!outlasts || !patience.startAgain(clock.now())) {
            return true;
        }
        return this.rewrite(ticket, { ...ticket.waiter, expiresAt: ticketExpiry(patience.deadline) });
    }
    /**
     * Takes in a look that found the queue cutoff holding the line: the step looks at nothing else, its wait runs out no
     * sooner than `maxWaitMs` after the cutoff ends, and its ticket says both once, so it keeps its place and no waiter
     * removes it as stale meanwhile. False when its ticket was withdrawn, which a held step sees at each look.
     */
    async holdOn(ticket, patience, cutoff, reports) {
        const waitingOn = reports.report(cutoff, 0, 0, this.ports.clock.now());
        const longer = patience.holdUntil(cutoff.until);
        if (!longer && waitingOn === undefined) {
            return (await this.ports.files.read(join(this.queue, ticket.name))) !== undefined;
        }
        const expiresAt = ticketExpiry(patience.deadline);
        return this.rewrite(ticket, waitingOn === undefined ? { ...ticket.waiter, expiresAt } : { ...ticket.waiter, expiresAt, waitingOn });
    }
    /**
     * Reads this step's line request again from {@link HostLockPorts.requests} (T4082), and writes its ticket again only
     * when its place would change: a priority, class or front moved. The MB, weight and hold its ticket asks stay as they
     * joined. A ticket with no task, or a lock with no source, is left as it is. A transient file error passes this read,
     * as it says nothing of the task; the next one tries again. False when its ticket was withdrawn.
     */
    async readRequestAgain(ticket) {
        const source = this.ports.requests;
        const held = ticket.waiter.request;
        if (source === undefined || held?.task === undefined) {
            return true;
        }
        let current;
        try {
            current = await source.current(held);
        }
        catch (error) {
            if (isTransientFileError(error)) {
                return true;
            }
            throw error;
        }
        if (sameLinePlace(held, current)) {
            return true;
        }
        const { needMb, heavy, exclusive } = held;
        return this.rewrite(ticket, { ...ticket.waiter, request: { ...current, needMb, heavy, exclusive } });
    }
    /**
     * Writes this step's ticket again as `waiter`, keeping its place: its wait's new end, or what it now waits on. The
     * ticket is removed and written again: the removal fails when a withdraw removed it first, so a withdrawn ticket never
     * comes back (false then). Meanwhile, for a moment, the line misses it, so a ticket is written again only on a change.
     */
    async rewrite(ticket, waiter) {
        const path = join(this.queue, ticket.name);
        if (!(await this.ports.files.remove(path))) {
            return false;
        }
        await this.ports.files.write(path, stored(waiter));
        ticket.waiter = waiter;
        return true;
    }
    /** Removes a ticket: true when this call removed it. One being renewed (`extend`) is away for a moment, so a ticket back in line is tried once more. */
    async removeTicket(name) {
        const path = join(this.queue, name);
        const { files } = this.ports;
        return (await files.remove(path)) || ((await files.list(this.queue)).includes(name) && (await files.remove(path)));
    }
    /**
     * The lock this step holds, its expiry moved to a whole TTL from now. The renew replaces the file every waiter polls,
     * which Windows refuses while any process holds it open; the write already retries for about 10 s, yet a merge died
     * on it once (T6816). A refused renew keeps the lock as taken while it still outlives the step's longest run (the TTL
     * less QUEUE_TTL_MARGIN_MINUTES, the bound every step's run is held to), so the step goes on; past that the error is
     * thrown, as a lock expiring mid-run would let a second step start beside it.
     */
    async renew(lock) {
        const now = this.ports.clock.now();
        const renewed = { ...lock, expiresAt: new Date(now + this.ttlMs).toISOString() };
        try {
            await this.ports.files.write(this.path, stored(renewed));
        }
        catch (error) {
            const longestRunMs = this.ttlMs - QUEUE_TTL_MARGIN_MINUTES * 60_000;
            if (isTransientFileError(error) && Date.parse(lock.expiresAt) - now >= longestRunMs) {
                return lock;
            }
            throw error;
        }
        return renewed;
    }
    /**
     * One look in line for a step that shares the host as `hold` says, with `need`. A live lock is waited on, and so is an
     * earlier waiter, a step that moves a main branch while another such step shares the host (the ship slot), and a
     * heavy step while `cap` heavy steps share it. Else the step shares the host, under
     * its ticket's id, holding its need's MB ({@link heldMbOf}), once the memory gate finds room for it beside the steps
     * already sharing it (at once with no gate) and the CPU gate finds the host not too busy; a stale lock is left for the next step that takes the lock.
     */
    async shareInTurn(ticket, ahead, removeUnknown, need, hold, holding) {
        const { waiter } = ticket;
        const seen = await this.read();
        if (seen.kind === 'held' && !this.isStale(seen.info)) {
            return { kind: 'busy', holder: await this.heldBy(seen.info) };
        }
        const [first] = ahead;
        if (first !== undefined) {
            return { kind: 'busy', holder: seen.kind === 'unknown' ? { kind: 'unknown' } : { kind: 'queued', first } };
        }
        if (seen.kind === 'unknown') {
            if (!removeUnknown) {
                return { kind: 'busy', holder: { kind: 'unknown' } };
            }
            await this.removeAt(this.path, (text) => text === seen.text);
        }
        const others = await this.liveShares();
        // Only shares need the check: a whole-lock holder (an exclusive merge or deploy) already keeps every step out.
        if (takesShipSlot(waiter.request?.kind)) {
            const running = others.filter((share) => takesShipSlot(share.request?.kind) && sharesShipSlot(share.request?.repo, waiter.request?.repo));
            if (running.length > 0) {
                return { kind: 'busy', holder: { kind: 'shipSlot', running } };
            }
        }
        if (hold.kind === 'small' && hold.cap !== undefined) {
            const running = others.filter((share) => !isHeavyShare(share));
            if (running.length >= hold.cap) {
                return { kind: 'busy', holder: { kind: 'smallCap', cap: hold.cap, running } };
            }
        }
        const heavy = hold.kind === 'heavy';
        const besideHeavy = heavy && others.some(isHeavyShare);
        let startIdle = {};
        if (heavy) {
            const running = others.filter(isHeavyShare);
            if (running.length >= hold.cap) {
                return { kind: 'busy', holder: { kind: 'heavyCap', cap: hold.cap, running } };
            }
            const cpuGate = this.ports.cpu;
            // Read before the idle CPU: a suite still starting its workers leaves the CPU idle enough to let a second in.
            if (cpuGate?.takesEveryCore(waiter.request?.kind) === true) {
                const allCore = running.filter((share) => cpuGate.takesEveryCore(share.request?.kind));
                if (allCore.length > 0) {
                    return { kind: 'busy', holder: { kind: 'allCore', running: allCore } };
                }
            }
            if (besideHeavy && cpuGate !== undefined) {
                const cpu = await cpuGate.look();
                if (cpu.kind === 'cpu') {
                    return { kind: 'busy', holder: { ...cpu, running } };
                }
                startIdle = cpuGate.startIdleOf(cpu);
            }
        }
        const look = await this.lookAtMemory(need, others);
        if (look !== undefined && look.kind !== 'room') {
            return { kind: 'busy', holder: { ...look, shares: others } };
        }
        // Last, as it counts the step among the starts: nothing may keep the step out after it.
        const passed = await this.passCeiling(ticket, heavy ? 'heavy' : 'small');
        if (passed.kind !== 'room') {
            return { kind: 'busy', holder: passed };
        }
        // Beside a heavy step the gate's own look, over the last 2 seconds, fits it; the cap holds either way.
        startIdle = besideHeavy ? cappedAt(startIdle, this.ports.ceiling?.workerCap()) : passed.startIdle;
        const share = {
            ...this.newLock(waiter.session, waiter.purpose, waiter.id, holding),
            reserveMb: this.heldMbOf(need),
            ...(heavy ? { heavy: true } : {}),
            ...(waiter.request === undefined ? {} : { request: waiter.request }),
        };
        await this.ports.files.write(join(this.shared, `${share.id}.json`), stored(share));
        return { kind: 'taken', lock: share, sharing: look === undefined ? { others, heavy } : { freeMb: look.freeMb, others, heavy }, ...startIdle };
    }
    /** The MB held for a step with `need` while it runs: its reserve, else the gate's `heavyReserveMb`, else 0 for a lock with no gate. */
    heldMbOf(need) {
        return need?.reserveMb ?? this.ports.memory?.config.heavyReserveMb ?? 0;
    }
    /**
     * The memory gate's look for a step holding its `need`'s MB (the gate's `heavyReserveMb` when it states none) beside
     * the steps sharing the host (`shares`, small or heavy), whose held MB counts as taken; a short look carries the need's `basis`, so its wait line
     * says where the MB came from. Undefined for a lock with no gate.
     */
    async lookAtMemory(need, shares) {
        const { memory } = this.ports;
        if (memory === undefined) {
            return undefined;
        }
        const heldMb = shares.reduce((total, share) => total + share.reserveMb, 0);
        const look = await memory.look(need?.reserveMb ?? memory.config.heavyReserveMb, heldMb);
        return look.kind === 'room' || need?.basis === undefined ? look : { ...look, basis: need.basis };
    }
    /**
     * The CPU ceiling's answer for a step about to start (T8427): `room`, with its fit to the cores found idle, a heavy
     * step's never more workers than the ceiling leaves room for, so its runner alone does not fill the host; or what
     * holds it, a full host, or another admission holding the admit file, which this look claims unless it runs under it
     * already. Asked last of a look, so the CPU is read only for a step that would start: a read waits only where no one
     * read it in the last minute, on a host where little starts. A step taking back its share was let in when it first started, so it is fitted and
     * never held.
     */
    async passCeiling(ticket, step) {
        const { ceiling, cpu, heldWakes } = this.ports;
        if (ceiling === undefined) {
            return { kind: 'room', startIdle: {} };
        }
        const reading = await ceiling.measure();
        const fitted = (reading.kind === 'measured' ? cpu?.startIdleOf({ kind: 'room', idlePct: 100 - reading.busyPct }) : undefined) ?? {};
        const startIdle = step === 'heavy' ? cappedAt(fitted, ceiling.workerCap()) : fitted;
        if (ticket.waiter.back !== true) {
            const { request, arrivedAt } = ticket.waiter;
            const ask = async () => {
                // A step that names no priority goes after every held wake. With no room for them there is none for the step: its own ask says so.
                await heldWakes?.releaseAhead(reading, { urgency: request?.priority ?? Number.POSITIVE_INFINITY, since: Date.parse(arrivedAt) });
                return ceiling.admit(reading, step === 'heavy' ? heavyStart(startIdle.fit?.workers ?? ceiling.maxWorkers()) : LIGHT_START);
            };
            const answer = ticket.admitting ? await ask() : await this.underAdmitFile(ticket.waiter.id, ask);
            if (answer?.kind !== 'room') {
                return answer ?? { kind: 'admitting' };
            }
        }
        ticket.passedCeiling = true;
        return { kind: 'room', startIdle };
    }
    /** Runs `go` holding the admit file for the step with `id`; undefined, running nothing, while another admission holds it. */
    async underAdmitFile(id, go) {
        const claim = await this.admit.claim(id);
        if (claim === undefined) {
            return undefined;
        }
        try {
            return await go();
        }
        finally {
            await this.admit.release(claim);
        }
    }
    /** Every share file, with what it says: undefined when it cannot be read as a share. */
    async shareFiles() {
        const { files } = this.ports;
        const found = [];
        for (const name of (await files.list(this.shared)).filter((entry) => SHARE_NAME.test(entry))) {
            const path = join(this.shared, name);
            const text = await files.read(path);
            if (text !== undefined) {
                found.push({ path, share: parseShare(text) });
            }
        }
        return found;
    }
    /**
     * The live shares, oldest first; a share whose process is gone, that expired or that cannot be read is removed (shares
     * are written whole), and so is a share set aside whose step's process is gone ({@link dropGoneAway}).
     */
    async liveShares() {
        const live = [];
        for (const { path, share } of await this.shareFiles()) {
            if (share === undefined || this.isStale(share)) {
                await this.ports.files.remove(path);
            }
            else {
                live.push(share);
            }
        }
        await this.dropGoneAway();
        return live.sort(byAcquiredAt);
    }
    /**
     * Removes each share set aside whose step's process is gone, or that cannot be read: a step killed while it waited
     * never releases it, and only its own step would take it back ({@link takeBack} removes it by the same rule). Its
     * expiry is not looked at, as a merge may wait on its checks past the time its share was taken for.
     */
    async dropGoneAway() {
        const { files } = this.ports;
        for (const name of (await files.list(this.away)).filter((entry) => SHARE_NAME.test(entry))) {
            const path = join(this.away, name);
            const text = await files.read(path);
            const share = text === undefined ? undefined : parseShare(text);
            if (text !== undefined && (share === undefined || !this.ports.alive(share.pid))) {
                await files.remove(path);
            }
        }
    }
    /** The share the taking with `id` wrote, and its file; undefined when there is none or the id is no file name. */
    async shareWith(id) {
        const name = `${id}.json`;
        if (!SHARE_NAME.test(name)) {
            return undefined;
        }
        const path = join(this.shared, name);
        const text = await this.ports.files.read(path);
        const share = text === undefined ? undefined : parseShare(text);
        return share?.id === id ? { path, share } : undefined;
    }
    /**
     * One look in line for a step with `need` (the gate's heavy reserve when undefined). A live holder is named
     * without a write, and a later waiter names the waiter first in line, which the lock goes to next. The first in line
     * takes the lock once the memory gate finds room for it and, alone on the host, the CPU gate too, under its ticket's id so the step keeps one identity from
     * joining the line to releasing the lock; the steps still sharing the host (small or heavy) count as holding their
     * MB, as the step that took the lock waits for them to end.
     */
    async takeInTurn(ticket, ahead, removeUnknown, need, holding) {
        const { waiter } = ticket;
        const seen = await this.read();
        if (seen.kind === 'held' && !this.isStale(seen.info)) {
            return { kind: 'busy', holder: await this.heldBy(seen.info) };
        }
        const [first] = ahead;
        if (first !== undefined) {
            return { kind: 'busy', holder: seen.kind === 'unknown' ? { kind: 'unknown' } : { kind: 'queued', first } };
        }
        if (seen.kind === 'unknown' && !removeUnknown) {
            return { kind: 'busy', holder: { kind: 'unknown' } };
        }
        const shares = await this.liveShares();
        const look = await this.lookAtMemory(need, shares);
        if (look !== undefined && look.kind !== 'room') {
            return { kind: 'busy', holder: { ...look, shares } };
        }
        let startIdle = {};
        // Steps still sharing the host may be what keeps its CPU busy: the step asks once they ended ({@link drain}).
        if (shares.length === 0) {
            const passed = await this.passCeiling(ticket, 'heavy');
            if (passed.kind !== 'room') {
                return { kind: 'busy', holder: passed };
            }
            startIdle = passed.startIdle;
        }
        const took = await this.take(waiter.session, waiter.purpose, removeUnknown, waiter.id, holding);
        return took.kind === 'taken' ? { ...took, ...startIdle } : took;
    }
    /**
     * What the ticket of a step that asks `ask` says it asks: its request, with the MB its need holds ({@link heldMbOf}),
     * whether it is a heavy step and whether it takes the whole host ({@link holdOf}). Undefined without a request.
     */
    ticketRequestOf(ask, rules) {
        const { need, request } = ask;
        if (request === undefined) {
            return undefined;
        }
        const hold = this.holdOf(ask, rules);
        const limit = ask.maxRunMinutes === undefined ? {} : { maxRunMinutes: ask.maxRunMinutes };
        const run = ask.run === undefined ? {} : { run: ask.run };
        return { ...request, needMb: this.heldMbOf(need), heavy: hold.kind !== 'small', exclusive: hold.kind === 'whole' || hold.kind === 'away', ...limit, ...run };
    }
    /**
     * Writes this step's ticket in line, its wait running out at `deadline`, saying what it asks when it names a `request`:
     * at the end, or at its first arrival `arrivedAt` when it joins again (never later than now), marked `back` when it
     * joins to take back its share and `light` when it will hold none.
     */
    async joinLine(session, purpose, deadline, request, { arrivedAt, back, light }) {
        const now = Math.min(arrivedAt ?? this.ports.clock.now(), this.ports.clock.now());
        const waiter = {
            id: back?.id ?? this.ports.newId(),
            pid: this.ports.pid,
            session,
            purpose,
            kit: KIT_VERSION,
            arrivedAt: new Date(now).toISOString(),
            expiresAt: ticketExpiry(deadline),
            stopsOnWithdraw: true,
            ...(request === undefined ? {} : { request }),
            ...(back === undefined ? {} : { back: true }),
            ...(light === true ? { light: true } : {}),
        };
        // An older teamrig knows no light line and reads `.json` tickets alone: it would hold its steps behind a light one for as
        // long as the host is full.
        const name = `${String(now).padStart(ARRIVAL_DIGITS, '0')}-${waiter.id}.${light === true ? 'light' : 'json'}`;
        await this.ports.files.write(join(this.queue, name), stored(waiter));
        return { name, waiter, waitedOn: { kind: 'admitting' }, admitting: false, passedCeiling: false };
    }
    /** The live waiters of `ticket`'s line, the light steps' or the others', whose tickets come before it, oldest first; undefined once it is gone, withdrawn ({@link liveTickets}). */
    async waitersAhead(ticket) {
        const names = await this.ports.files.list(this.queue);
        if (!names.includes(ticket.name)) {
            return undefined;
        }
        const ahead = await this.liveTickets(names.filter((name) => name < ticket.name), 0);
        this.ports.ticketReads?.keep(this.queue, names);
        const light = laneOf(ticket.waiter) === 'light';
        return ahead.map(({ waiter }) => waiter).filter((waiter) => (laneOf(waiter) === 'light') === light);
    }
    /**
     * The live tickets in line, `ticket` among them as this step last wrote it, the others oldest first; undefined once
     * `ticket` is gone, withdrawn ({@link liveTickets}).
     */
    async liveLine(ticket, maxAgeMs) {
        const names = await this.ports.files.list(this.queue);
        if (!names.includes(ticket.name)) {
            return undefined;
        }
        const others = await this.liveTickets(names.filter((name) => name !== ticket.name), maxAgeMs);
        this.ports.ticketReads?.keep(this.queue, names);
        return [...others, { name: ticket.name, waiter: ticket.waiter }];
    }
    /** The live tickets among the entries `names`, oldest first, by reads up to `maxAgeMs` old ({@link liveWaiter}). */
    async liveTickets(names, maxAgeMs) {
        const live = [];
        for (const name of names.filter((entry) => TICKET_NAME.test(entry)).sort()) {
            const waiter = await this.liveWaiter(name, maxAgeMs);
            if (waiter !== undefined) {
                live.push({ name, waiter });
            }
        }
        return live;
    }
    /**
     * The waiter ticket `name` names, by a read up to `maxAgeMs` old; undefined once it left the line. A ticket whose
     * process is gone, whose wait ran out or that cannot be read is removed (tickets are written whole), only ever by a
     * read of now: a waiter may have written a later end of its wait since a shared one.
     */
    async liveWaiter(name, maxAgeMs) {
        const { files, ticketReads } = this.ports;
        const path = join(this.queue, name);
        const text = ticketReads === undefined ? await files.read(path) : await ticketReads.read(this.queue, name, maxAgeMs);
        if (text === undefined) {
            return undefined;
        }
        const waiter = parseWaiter(text);
        if (waiter !== undefined && !this.isStale(waiter)) {
            return waiter;
        }
        if (ticketReads !== undefined && maxAgeMs > 0) {
            return this.liveWaiter(name, 0);
        }
        await files.remove(path);
        return undefined;
    }
    /** The live tickets in line, oldest first, with their names; a stale or unreadable one is left out, and left. */
    async tickets() {
        const { files } = this.ports;
        const found = [];
        for (const name of (await files.list(this.queue)).filter((entry) => TICKET_NAME.test(entry)).sort()) {
            const text = await files.read(join(this.queue, name));
            const waiter = text === undefined ? undefined : parseWaiter(text);
            if (waiter !== undefined && !this.isStale(waiter)) {
                found.push({ name, waiter });
            }
        }
        return found;
    }
    isStale(entry) {
        return Date.parse(entry.expiresAt) <= this.ports.clock.now() || !this.ports.alive(entry.pid);
    }
    newLock(session, purpose, id, holding) {
        const now = this.ports.clock.now();
        return {
            id,
            pid: holding.pid,
            session,
            purpose,
            kit: KIT_VERSION,
            acquiredAt: new Date(now).toISOString(),
            expiresAt: new Date(now + this.ttlMs).toISOString(),
            ...(holding.awayMs === undefined ? {} : { awayMs: holding.awayMs }),
            ...(holding.asked === undefined ? {} : { asked: holding.asked }),
        };
    }
    async read() {
        const text = await this.ports.files.read(this.path);
        if (text === undefined) {
            return { kind: 'missing' };
        }
        const info = parseLock(text);
        return info === undefined ? { kind: 'unknown', text } : { kind: 'held', info };
    }
    /** Removes the file at `path` (the lock) while its text still passes `still`, so one another step wrote meanwhile stays. */
    async removeAt(path, still) {
        const text = await this.ports.files.read(path);
        if (text === undefined || !still(text)) {
            return false;
        }
        await this.ports.files.remove(path);
        return true;
    }
}
