import { join } from 'node:path';
import { QUEUE_TTL_MARGIN_MINUTES } from '../config/defaults.ts';
import { isNonNegativeInteger, isRecord } from '../core/guards.ts';
import type { Files } from '../core/files.ts';
import { ENV, type Env } from '../core/home.ts';
import type { Clock, Sleep } from '../core/lock.ts';
import { isTransientFileError } from '../core/retry.ts';
import { compareVersions, parseVersion, type Version } from '../core/release-version.ts';
import { KIT_VERSION } from '../core/version.ts';
import type { TimeZone } from '../core/zone.ts';
import { AdmitFile, admitFileOf } from './admit-file.ts';
import { admissionOrder, classOf, laneOf, placeInLine, type AdmissionRules, type AdmissionSource } from './admission.ts';
import type { HeldWakes } from './held-wakes.ts';
import { ceilingFullText, heavyStart, LIGHT_START, type CeilingAnswer, type CeilingFull, type StartCeiling } from './cpu-ceiling.ts';
import { cappedAt, startIdleOf, type CpuFit, type CpuGate, type CpuShort, type StartIdleCpu } from './cpu.ts';
import { charge, DEFAULT_EXPECTED_MINUTES, EMPTY_TURNS, endedAtOf, endedText, isNewerTurns, parseTurns, settle, turnsFor, turnsText, type OpenCharge, type TurnsState } from './class-turns.ts';
import { shortText, type CommitShort, type MemoryGate, type MemoryLook, type MemoryShort } from './memory-gate.ts';
import { isLineRequest, sharesShipSlot, takesShipSlot, type LineRequest, type RequestSource } from './process-request.ts';
import { queueCutoffSpan } from './schedule.ts';
import type { TicketReads } from './ticket-reads.ts';
import { WAIT_CAUSES, type WaitCause } from './wait-cause.ts';
import { causeOfLockWait } from './wait-log.ts';

/**
 * The host lock's file. Its fields are the ones a team's own deploy tool writes too, so both take the same
 * lock while a team moves its callers to teamrig; a field either adds is ignored.
 */
export interface HostLockInfo {
  /** Unique to one taking: only the step that took the lock releases it. Stored as `id` ({@link STORED_ID}). */
  readonly id: string;
  /** The process holding it; once that process is gone, the lock is stale. */
  readonly pid: number;
  readonly session: string;
  readonly purpose: string;
  /** The teamrig version that took it; an older teamrig or a team's own deploy tool leaves it out. */
  readonly kit?: string;
  /** An ISO time. */
  readonly acquiredAt: string;
  /** An ISO time; from it on, the lock is stale. */
  readonly expiresAt: string;
  /**
   * The ms its step spent with its share set aside before this taking (`teamrig step-away` until `teamrig step-back`
   * took it back), which the step's time limit does not count (T4218); left out when none.
   */
  readonly awayMs?: number;
  /**
   * What its step asks when it sets the whole host aside again ({@link HostLock.setAside}): set only on a lock taken
   * back by a step that was admitted away (`teamrig queue --light`, {@link StepAsk}'s `light`), as that step steps
   * away and back around each remote wait (T7350). Left out on every other lock, which keeps the whole host.
   */
  readonly asked?: AwayAsk;
}

/** What a step admitted away asks each time it takes the whole host back: the MB held for it and its line request. */
export interface AwayAsk {
  readonly reserveMb: number;
  readonly request?: TicketRequest;
}

/**
 * Who holds the lock: a step, with `waitsFor` the steps still sharing the host (small or heavy), which it waits to end before its
 * own runs, when any are; or no one that can be named (a file still being written, or a damaged one).
 */
export type LockHolder = { readonly kind: 'held'; readonly info: HostLockInfo; readonly waitsFor?: readonly HostShare[] } | { readonly kind: 'unknown' };

/**
 * A step waiting for the lock, as its ticket in the line says: the file `<lock>.queue/<arrival ms>-<id>.json`, the
 * arrival in 15 digits so the folder's names sort in arrival order.
 */
export interface LockWaiter {
  readonly id: string;
  /** The waiting process; once it is gone, the ticket is stale. */
  readonly pid: number;
  readonly session: string;
  readonly purpose: string;
  /** The teamrig version that wrote the ticket; an older teamrig leaves it out. */
  readonly kit?: string;
  /** An ISO time: when it joined the line. */
  readonly arrivedAt: string;
  /** An ISO time: when its wait runs out, plus `TICKET_GRACE_MS` for its last look; from it on, the ticket is stale. */
  readonly expiresAt: string;
  /**
   * True when its step stops once its ticket is withdrawn (`withdraw`); a step of an older kit never looks for its
   * ticket and runs anyway.
   */
  readonly stopsOnWithdraw?: boolean;
  /** What its step asks; left out by an older kit, and for a step that names no request. */
  readonly request?: TicketRequest;
  /** What it waited on at its last look; left out before its first look, and by an older kit. */
  readonly waitingOn?: WaitingOn;
  /** True when its step is taking back the share it set aside ({@link HostLock.takeBack}), so admission keeps its arrival place (T4196); left out otherwise. */
  readonly back?: boolean;
}

/**
 * What a ticket or a share says its step asks, for admission to order the line by (T2210): its line request, the MB
 * held for it while it runs (`needMb`), whether it is a heavy step (`heavy`: it holds the lock or a heavy share) or a
 * small one, and whether it takes the whole host (`exclusive`: the lock file, which waits for every share to end).
 */
export interface TicketRequest extends LineRequest {
  readonly needMb: number;
  readonly heavy: boolean;
  readonly exclusive: boolean;
  /** The minutes its step may run before it is killed (`--max-minutes`), when its asker says, for a reader to show when that comes. */
  readonly maxRunMinutes?: number;
  /**
   * The detached run its step runs in, when it runs in one, for a reader to name its run and log: a dispatcher runs many
   * steps in one process, so its pid names no one step (T3364).
   */
  readonly run?: string;
}

/**
 * What a waiter waits on, as its ticket says for a reader of the line (`teamrig pipeline`): its cause, its report as
 * the waiting step hears it (`waitText`), and since when (an ISO time) it has waited on that cause without a break.
 * The waiter writes it again only when its report changes (a new holder, a new place in line), so the numbers of a
 * wait on memory are the ones it first saw.
 */
export interface WaitingOn {
  readonly reason: WaitCause;
  readonly text: string;
  readonly since: string;
}

/** A ticket in the line: its file name and what it says. */
interface Ticket {
  readonly name: string;
  readonly waiter: LockWaiter;
}

/** This step's own ticket, `waiter` what its last write says. */
interface OwnTicket {
  readonly name: string;
  waiter: LockWaiter;
  /** What its step last waited on, which its refusal names when its ticket ran out before its last look (T7777). */
  waitedOn: LockWait;
  /** Whether its look now holds the admit file; one that does not claims it to pass the CPU ceiling ({@link HostLock.passCeiling}). */
  admitting: boolean;
  /** Whether the CPU ceiling let its step in: a whole host taken while shares still ran is asked once they ended. */
  passedCeiling: boolean;
  /**
   * Since when it has waited for the host, epoch ms ({@link HostLock.tellWait}): when this ticket was made, not its
   * `arrivedAt`, as a share taken back and a run another process took on carry the arrival of a wait long over.
   */
  hostSince: number;
}

/** A waiter's place in the line in admission order: the waiters ahead that it may not pass, and its session's cap when reached. */
interface LinePlace {
  readonly ahead: readonly LockWaiter[];
  readonly capped?: SessionCapWait;
}

/**
 * The class turns as one look found them: the turns file's text (undefined when there is none), its state once the
 * steps' ends were read, and the names of the ended markers read.
 */
interface TurnsLook {
  readonly text: string | undefined;
  readonly state: TurnsState;
  readonly markers: readonly string[];
}

/** A waiter's place in the admission order, with the class turns it was ordered by and the classes with a step in line, its own among them. */
interface AdmissionView {
  readonly place: LinePlace;
  readonly turns: TurnsLook;
  readonly waiting: ReadonlySet<string>;
}

/**
 * How a step holds the host: a small share, at most `cap` small shares at once (no cap in `serial` mode, T3286), a heavy
 * share at most `cap` heavy shares at once, the whole host (the lock file), or nothing until it comes back (`away`).
 */
type Hold = { readonly kind: 'away' } | { readonly kind: 'small'; readonly cap: number | undefined } | { readonly kind: 'heavy'; readonly cap: number } | { readonly kind: 'whole' };

/**
 * A step running on the host now, as admission counts it: the lock's holder or a share, whether it is a small step's
 * share (T3286), and whether its share holds the ship slot (T4333; never the lock's holder, which keeps every step out).
 */
interface RunningLock {
  readonly info: HostLockInfo;
  readonly small: boolean;
  readonly shipSlot: boolean;
  /** The repository whose slot its share holds (#1711); left out, every repository's. */
  readonly shipRepo?: string;
}

/** One look in line: the waiters ahead that this step may not pass, and what it found. */
interface LineLook {
  readonly ahead: readonly LockWaiter[];
  readonly look: Look;
}

/**
 * A step sharing the host: a lock's fields under its own id, in the file `<lock>.shared/<id>.json`, with the memory
 * held for it while it runs. A small step (`teamrig queue --small`), or in admission's `pipeline` mode a heavy one
 * (`heavy`), while fewer than `maxHeavyParallel` heavy steps share it (T2210).
 */
export interface HostShare extends HostLockInfo {
  /** The MB held for it: another step is let in only while the host has this free besides. Kept beside `request.needMb`, as an older kit reads this one. */
  readonly reserveMb: number;
  /** True on a heavy step's share; left out on a small step's, and by an older kit, whose shares are all small. */
  readonly heavy?: boolean;
  /** What its step asked, copied from its ticket; left out by an older kit, and for a step that named no request. */
  readonly request?: TicketRequest;
}

/**
 * What a step asks of the host: to share it as a small step (`teamrig queue --small`) or to take the lock, and the MB
 * held for it while it runs. A step that asks nothing takes the lock with the gate's `heavyReserveMb` held for it.
 */
export interface StepNeed {
  readonly shares: boolean;
  readonly reserveMb: number;
  /** Where `reserveMb` came from, which a wait on memory names (`learned from 12 runs`); unset for a default. */
  readonly basis?: string;
  /** The minutes the step is expected to run: the median of the past runs its need was learned from; unset when none was. */
  readonly expectedMinutes?: number;
}

/**
 * What a step in line asks of the host: how it holds it (`need`; none is a heavy step, with the gate's
 * `heavyReserveMb` held for it), whether it takes the whole host (`exclusive`: the lock file, in `pipeline` mode too,
 * as a merge or a deploy does; it wins over a small need), and what it works for (`request`), which its ticket and
 * share carry. `arrivedAt` (epoch ms, never past now) is when the step first joined the line, for a run that took a
 * step over after its launching shell ended (T2304): its ticket keeps that place instead of going to the end.
 * `back` is a step taking back the share it set aside ({@link HostLock.takeBack}). `cutoffUtc` (`HH:MM`, UTC,
 * `delivery.schedule.queueCutoffUtc`) holds the step in its place from then until midnight UTC (T2896): it takes no
 * turn meanwhile and its wait does not run out, so the line starts again in its order after.
 * `outlastRunning`: its wait does not run out while a step runs on the host (T7777).
 * `light`: the step starts holding no share, as if it had stepped away at once (`teamrig queue --light`, T7350). It
 * waits only for the host's CPU, in a line of its own; its local work takes the whole host in turn
 * ({@link HostLock.takeBack}) and sets it aside again after ({@link HostLock.setAside}).
 */
export interface StepAsk {
  readonly light?: boolean;
  readonly need?: StepNeed;
  readonly exclusive?: boolean;
  readonly request?: LineRequest;
  /** The minutes the step may run, carried by its ticket and share as `maxRunMinutes`. */
  readonly maxRunMinutes?: number;
  /** The detached run the step runs in, carried by its ticket and share as `run`. */
  readonly run?: string;
  readonly arrivedAt?: number;
  readonly back?: StepBack;
  readonly cutoffUtc?: string;
  readonly outlastRunning?: boolean;
}

/** The queue cutoff holding a step in its place in line (`StepAsk.cutoffUtc`): from `from` until `until`, epoch ms. */
export interface CutoffWait {
  readonly kind: 'cutoff';
  readonly from: number;
  readonly until: number;
}

/**
 * The share a step set aside while it waited on a remote service, as it takes it back: its ticket and its share carry
 * the share's `id`, so the step keeps one identity (`$TEAMRIG_HOST_LOCK`) and its end releases it; the share names
 * `pid`, the step's own process, as the process asking ends once it is back.
 */
export interface StepBack {
  readonly id: string;
  readonly pid: number;
  /** The ms the step spent away before it last stepped away ({@link HostLockInfo.awayMs}). */
  readonly awayMs: number;
  /** When it last stepped away (epoch ms); left out for a share an older teamrig set aside, whose away time counts nothing. */
  readonly awayAt?: number;
  /** What it asks again once back, for a step that takes the whole host back ({@link HostLockInfo.asked}); left out otherwise. */
  readonly asked?: AwayAsk;
}

/**
 * Who a taking names as its holder: its step's process, the ms that step spent away before it (a share taken back),
 * and what a step admitted away asks again ({@link HostLockInfo.asked}).
 */
interface Holding {
  readonly pid: number;
  readonly awayMs?: number;
  readonly asked?: AwayAsk;
}

/**
 * A share set aside, as `<lock>.away/<id>.json` keeps it: `awayAt`, when it was set aside; left out by an older teamrig.
 * `whole`: its step takes the whole host (the lock file) when it comes back, as a step admitted away does (T7350).
 */
export interface AwayShare extends HostShare {
  readonly awayAt?: string;
  readonly whole?: boolean;
}

/**
 * What setting a share aside did: `aside`, its share released and kept to be taken back; `whole`, kept, as its step
 * holds the whole host (the lock file: `--exclusive`, or `serial` mode); `olderKit`, kept, as the teamrig that took it
 * and will release it is older than {@link FIRST_AWAY_KIT}; `none`, as no live share or lock has the id.
 */
export type SetAside =
  | { readonly kind: 'aside'; readonly share: HostShare }
  | { readonly kind: 'whole'; readonly lock: HostLockInfo }
  | { readonly kind: 'olderKit'; readonly share: HostShare }
  | { readonly kind: 'none' };

/**
 * The first teamrig whose release of a share also removes the share it set aside (T3336). A step can run a newer
 * teamrig than the queue that took its share (ship.ts runs its own checkout's CLI); a share set aside under an older
 * queue would outlive its step, as that queue's release looks only at the shares it knows.
 */
const FIRST_AWAY_KIT: Version = { major: 0, minor: 448, patch: 0 };

/** True when the teamrig `kit` names releases a share set aside; a share with no kit was taken by one older still. */
function releasesAway(kit: string | undefined): boolean {
  const version = kit === undefined ? undefined : parseVersion(kit);
  return version !== undefined && compareVersions(version, FIRST_AWAY_KIT) >= 0;
}

/** What taking a share back did: the lock's taking in line, or `none` when no share with the id was set aside by a live step. */
export type TakeBack = Taking | { readonly kind: 'none' };

/**
 * How a share was let in: the host's free memory then (when the lock has a memory gate), the steps already sharing it,
 * and whether it is a heavy step's share.
 */
export interface Sharing {
  readonly freeMb?: number;
  readonly others: readonly HostShare[];
  readonly heavy: boolean;
}

/** The host's memory too short for a step, with the steps sharing the host (small or heavy) whose held MB counted as taken. */
export type MemoryWait = (MemoryShort | CommitShort) & { readonly shares: readonly HostShare[] };

/** A heavy waiter's own session already running its cap of heavy steps (`perSessionRunning`): `running`, the lock's holder and the heavy shares it runs. */
export interface SessionCapWait {
  readonly kind: 'sessionCap';
  readonly cap: number;
  readonly running: readonly HostLockInfo[];
}

/** A heavy step first in line while `maxHeavyParallel` heavy steps already share the host (`cap`): `running`, those shares. */
export interface HeavyCapWait {
  readonly kind: 'heavyCap';
  readonly cap: number;
  readonly running: readonly HostShare[];
}

/** A small step first in the small line while `maxSmallParallel` small steps already share the host (`cap`, T3286): `running`, those shares. */
export interface SmallCapWait {
  readonly kind: 'smallCap';
  readonly cap: number;
  readonly running: readonly HostShare[];
}

/**
 * A heavy step first in line, below the heavy cap, while the host's CPU is too busy for it beside the heavy steps
 * already sharing the host (`running`, {@link CpuShort}, T2700, `delivery.queue.heavyIdleCpuPct`).
 */
export interface CpuWait extends CpuShort {
  readonly running: readonly HostShare[];
}

/**
 * A heavy step whose runner uses every core (`delivery.queue.allCoreKinds`) first in line, below the heavy cap, while
 * another such step shares the host (`running`, T6513): each would get half the cores its per-test time limits assume.
 */
export interface AllCoreWait {
  readonly kind: 'allCore';
  readonly running: readonly HostShare[];
}

/**
 * A step that moves a main branch (`takesShipSlot`: a ship, a merge, a deploy) first in line while another such step
 * of the same repository (`sharesShipSlot`, #1711) shares the host (`running`, T2727): the two would race to main, and
 * the later one's rebase or merge would fail after its whole run.
 */
export interface ShipSlotWait {
  readonly kind: 'shipSlot';
  readonly running: readonly HostShare[];
}

/**
 * What a waiter waits on: the lock's holder, the earlier waiter the free lock goes to next, the steps sharing the host
 * that a step that took the lock waits to end, or, for the first in line, the host's free memory or commit charge
 * (`MemoryWait`). In admission's `pipeline` mode also its session's cap (`sessionCap`), the heavy steps sharing the
 * host at their cap (`heavyCap`) or with the CPU too busy for one more (`cpu`) or another all-core step among them
 * (`allCore`, T6513), the small steps sharing it at their cap (`smallCap`, T3286), another step that moves a main branch
 * holding the ship slot (`shipSlot`), and, for a moment, another step being admitted (`admitting`), which holds the
 * admit file. Any waiter, too, on the queue cutoff (`cutoff`), which holds the whole line in its order.
 */
export type LockWait =
  | LockHolder
  | { readonly kind: 'queued'; readonly first: LockWaiter }
  | { readonly kind: 'draining'; readonly shares: readonly HostShare[] }
  | MemoryWait
  | SessionCapWait
  | HeavyCapWait
  | SmallCapWait
  | CpuWait
  | CeilingFull
  | AllCoreWait
  | ShipSlotWait
  | { readonly kind: 'admitting' }
  | CutoffWait;

/**
 * A lock taken, `sharing` set when it is a share of the host (a small step's, or a heavy one's), with the host's idle
 * CPU in the look that let the step in; what the step still waits on; or its ticket withdrawn from the line, so the
 * step must not run.
 */
export type Taking =
  | ({ readonly kind: 'taken'; readonly lock: HostLockInfo; readonly sharing?: Sharing; readonly away?: true } & StartIdleCpu)
  | { readonly kind: 'busy'; readonly holder: LockWait }
  | { readonly kind: 'withdrawn' };

/** A {@link Taking} that took the lock or a share. */
type Taken = Extract<Taking, { readonly kind: 'taken' }>;

/** One look at the lock: taken, or what the step still waits on; only a step in line learns it was withdrawn. */
export type Look = Exclude<Taking, { readonly kind: 'withdrawn' }>;

/**
 * What `withdraw` did with a waiting step's ticket: removed it, so the step stops at its next look and never runs; found
 * the step took its turn first and is `running` under the lock or a share, or has `left` the line (it ran, or its wait
 * ran out); or `kept` it, as an older kit's step runs anyway.
 */
export type Withdrawal = { readonly kind: 'withdrawn' | 'running' | 'left' | 'kept'; readonly waiter: LockWaiter };

/** A detached run as the process `pid` runs it: a run another dispatcher took on is in two processes for a while. */
export interface RunInProcess {
  readonly pid: number;
  readonly run: string;
}

/**
 * Hears what a waiter waits on, with the number of waiters ahead of it and how many of those arrived after it: in
 * admission order a later step can rank ahead, so the count can rise while the waiter waits (#1441).
 */
type Tell = (holder: LockWait, ahead: number, arrivedAfter: number) => void;

/** The lock as a reader sees it: free, held, stale (expired or its process gone; the next step removes it) or being written. */
export type LockState = { readonly kind: 'free' } | { readonly kind: 'stale'; readonly info: HostLockInfo } | LockHolder;

/** One look that found a step still waiting for the host, as a {@link WaitNotice} hears it. */
export interface WaitedLook {
  readonly holder: LockWait;
  /** Since when the step has waited for the host without a break, epoch ms. */
  readonly since: number;
  /** The live waiters, the step among them, in the order they are let in ({@link HostLock.line}); it reads every ticket. */
  line(): Promise<LockWaiter[]>;
}

/** Hears every look of a step that waits for the host, where `onWait` hears only a change, so it can tell of a long, still wait (T4594). */
export interface WaitNotice {
  look(look: WaitedLook): Promise<void>;
}

export interface HostLockPorts {
  readonly files: Files;
  readonly clock: Clock;
  readonly sleep: Sleep;
  /** This process: the lock names it as the holder. */
  readonly pid: number;
  /** Whether a process still runs. */
  alive(pid: number): boolean;
  /** A new unique id. */
  newId(): string;
  /** The team's clock, which a waiter's ticket says its report on (`waitingOn`). */
  readonly zone: TimeZone;
  /**
   * The gate every step passes on the host's memory before it takes the lock or a share; none for a lock that guards no
   * step, as the deploy freezes' writers share.
   */
  readonly memory?: MemoryGate;
  /**
   * The gate a heavy step passes on the host's CPU before it joins another heavy step sharing the host (T2700), which
   * also fits a step to the cores found idle; none lets it join on memory alone.
   */
  readonly cpu?: CpuGate;
  /** The CPU ceiling every step passes as it starts, whatever it holds (T8427); none starts it on a full host too. */
  readonly ceiling?: StartCeiling;
  /** The wakes the ceiling holds: a step about to start lets those more urgent than it go first. */
  readonly heldWakes?: Pick<HeldWakes, 'releaseAhead'>;
  /**
   * How the line is ordered (T2210): absent or `serial`, in arrival order, with no admit file and no session cap;
   * `pipeline`, in admission order (see the class). Read again at each look, so a rule the team changes reaches the
   * steps already in line (T2942).
   */
  readonly admission?: AdmissionSource;
  /**
   * Where a waiting step reads its line request again (T4082), at most once each {@link REQUEST_REFRESH_MS}, so a task
   * raised, or put at the front, while its step waits moves that step in the line; none keeps the request it joined with.
   */
  readonly requests?: RequestSource;
  /** The ticket reads this step shares with the others waiting in its process (T7997); none reads every ticket at each look. */
  readonly ticketReads?: TicketReads;
  /** Told of each look that leaves a step waiting for the host; none tells no one. */
  readonly waitNotice?: WaitNotice;
}

type Seen = { readonly kind: 'missing' } | { readonly kind: 'unknown'; readonly text: string } | { readonly kind: 'held'; readonly info: HostLockInfo };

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
function sameLinePlace(a: LineRequest, b: LineRequest): boolean {
  return a.priority === b.priority && a.class === b.class && a.classPct === b.classPct && a.frontAt === b.frontAt && a.rush?.goal === b.rush?.goal && a.rush?.endsAt === b.rush?.endsAt;
}

/** A ticket's `expiresAt` for a wait that runs out at `deadline`. */
function ticketExpiry(deadline: number): string {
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
function markerId(name: string): string {
  return name.slice(0, -MARKER_SUFFIX.length);
}

function byAcquiredAt(a: HostLockInfo, b: HostLockInfo): number {
  return Date.parse(a.acquiredAt) - Date.parse(b.acquiredAt);
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/** A record's `kit`: a version, or left out by a writer that does not name one. */
function isKit(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

/**
 * `value` without a `kit` that is not a version: a team's own deploy tool may write a field of that name for its own
 * use, and a field another writer adds is ignored, never a reason to read its lock as damaged and remove it.
 */
function withoutForeignKit(value: unknown): unknown {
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
function withId(value: unknown): unknown {
  if (!isRecord(value) || !('token' in value)) {
    return value;
  }
  const { token, ...rest } = value;
  return typeof rest['id'] === 'string' || typeof token !== 'string' ? rest : { id: token, ...rest };
}

/** `record` as its file holds it: its id under {@link STORED_ID}. */
function stored<T extends { readonly id: string }>(record: T): string {
  const { id, ...rest } = record;
  return JSON.stringify({ [STORED_ID]: id, ...rest });
}

function isHostLockInfo(value: unknown): value is HostLockInfo {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['pid'] === 'number' &&
    typeof value['session'] === 'string' &&
    typeof value['purpose'] === 'string' &&
    isKit(value['kit']) &&
    isTime(value['acquiredAt']) &&
    isTime(value['expiresAt']) &&
    (value['awayMs'] === undefined || isNonNegativeInteger(value['awayMs'])) &&
    (value['asked'] === undefined || isAwayAsk(value['asked']))
  );
}

function isAwayAsk(value: unknown): value is AwayAsk {
  return isRecord(value) && isNonNegativeInteger(value['reserveMb']) && (value['request'] === undefined || isTicketRequest(value['request']));
}

function isLockWaiter(value: unknown): value is LockWaiter {
  return (
    isRecord(value) &&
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
    (value['back'] === undefined || typeof value['back'] === 'boolean')
  );
}

function isTicketRequest(value: unknown): value is TicketRequest {
  return (
    isLineRequest(value) &&
    isRecord(value) &&
    isNonNegativeInteger(value['needMb']) &&
    typeof value['heavy'] === 'boolean' &&
    typeof value['exclusive'] === 'boolean' &&
    (value['maxRunMinutes'] === undefined || isNonNegativeInteger(value['maxRunMinutes'])) &&
    (value['run'] === undefined || typeof value['run'] === 'string')
  );
}

function isWaitCause(value: unknown): value is WaitCause {
  return WAIT_CAUSES.some((cause) => cause === value);
}

function isWaitingOn(value: unknown): value is WaitingOn {
  return isRecord(value) && isWaitCause(value['reason']) && typeof value['text'] === 'string' && isTime(value['since']);
}

/**
 * `value` without its field `key` when `is` cannot read it (a cause or a kind a later kit added): a ticket or a share
 * read as damaged is removed, and its step would lose its place, or its held MB, for a field it does not hold the host by.
 */
function withoutUnreadable(value: unknown, key: string, is: (field: unknown) => boolean): unknown {
  return isRecord(value) && value[key] !== undefined && !is(value[key]) ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) : value;
}

/** A ticket's or a share's fields that {@link withoutUnreadable} drops: what a reader of the line or admission reads, never what holds the host. */
function tidyTicket(value: unknown): unknown {
  return withoutUnreadable(withoutUnreadable(value, 'waitingOn', isWaitingOn), 'request', isTicketRequest);
}

/**
 * A lock's or a share's away fields that {@link withoutUnreadable} drops: the away times only move its step's time
 * limit (T4218), and a lock whose `asked` is dropped keeps the whole host when set aside, as a lock of an older kit does.
 */
function tidyAway(value: unknown): unknown {
  return withoutUnreadable(withoutUnreadable(withoutUnreadable(value, 'awayMs', isNonNegativeInteger), 'awayAt', isTime), 'asked', isAwayAsk);
}

function isAwayShare(value: unknown): value is AwayShare {
  return isHostShare(value) && isRecord(value) && (value['awayAt'] === undefined || isTime(value['awayAt'])) && (value['whole'] === undefined || typeof value['whole'] === 'boolean');
}

function isHostShare(value: unknown): value is HostShare {
  return (
    isHostLockInfo(value) &&
    isRecord(value) &&
    typeof value['reserveMb'] === 'number' &&
    Number.isSafeInteger(value['reserveMb']) &&
    value['reserveMb'] >= 0 &&
    (value['heavy'] === undefined || typeof value['heavy'] === 'boolean') &&
    (value['request'] === undefined || isTicketRequest(value['request']))
  );
}

/** The record `text` holds when `is` takes it, once read and passed through `tidy` (by default, as it is). */
function parseAs<T>(text: string, is: (value: unknown) => value is T, tidy: (value: unknown) => unknown = (value) => value): T | undefined {
  try {
    const value = tidy(withId(withoutForeignKit(JSON.parse(text))));
    return is(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function parseLock(text: string): HostLockInfo | undefined {
  return parseAs(text, isHostLockInfo, tidyAway);
}

function parseWaiter(text: string): LockWaiter | undefined {
  return parseAs(text, isLockWaiter, tidyTicket);
}

function parseShare(text: string): HostShare | undefined {
  return parseAs(text, isHostShare, (value) => tidyAway(tidyTicket(value)));
}

function parseAway(text: string): AwayShare | undefined {
  return parseAs(text, isAwayShare, (value) => tidyAway(tidyTicket(value)));
}

/**
 * `env` for a process a step starts while it holds `lock`: a `teamrig queue` that process starts (a git hook's checks
 * under a commit or a push) runs at once under the same lock, since waiting for it would wait on its own parent. It
 * carries the worker count of the step's own `fit`, and none without one: an inherited count is another step's, taken
 * on the host as it was then (a detached run started inside a fitted step).
 */
export function underLock(env: Env, lock: HostLockInfo, fit: CpuFit | undefined): Env {
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => name !== ENV.cpuWorkers));
  return { ...own, [ENV.hostLock]: lock.id, ...(fit === undefined ? {} : { [ENV.cpuWorkers]: String(fit.workers) }) };
}

/**
 * What a waiter waits on as a session reads it: `<session> (<purpose>) since <minute on zone's clock>` for a holder,
 * then its teamrig when another one took the lock (see {@link kitText}), then the steps sharing the host it still waits
 * for (`, waiting for 1 small step: <session> (<purpose>) since <minute>`).
 */
export function holderText(holder: LockWait, zone: TimeZone): string {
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
const CAUSE_WORDS: Readonly<Record<WaitCause, string>> = {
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
function nextInLineText(first: LockWaiter, zone: TimeZone): string {
  const on = first.waitingOn;
  return on === undefined ? `waiting since ${zone.minute(new Date(first.arrivedAt))}` : `waiting on ${CAUSE_WORDS[on.reason]} since ${zone.minute(new Date(on.since))}`;
}

/** `1 step`, `2 heavy steps`: `count` steps of `kind` (a word and a space, or nothing). */
function stepsText(count: number, kind: string): string {
  return `${count} ${kind}step${count === 1 ? '' : 's'}`;
}

/** Each of `steps` as a holder: `<session> (<purpose>) since <minute on zone's clock>`, joined. */
function heldText(steps: readonly HostLockInfo[], zone: TimeZone): string {
  return steps.map((info) => holderText({ kind: 'held', info }, zone)).join(', ');
}

/** Whether `share` is a heavy step's share; an older kit's shares are all small. */
export function isHeavyShare(share: HostShare): boolean {
  return share.heavy === true;
}

/**
 * Nothing for a holder this teamrig took the lock with, else which one did: a version, or none named by a teamrig
 * older than the `kit` field or a team's own deploy tool, which may take a free lock without joining the line.
 */
function kitText(kit: string | undefined): string {
  if (kit === KIT_VERSION) {
    return '';
  }
  return kit === undefined ? ', on an older teamrig or another deploy tool' : `, on teamrig ${kit}`;
}

/**
 * The steps sharing the host, the heavy ones first when any run: `2 small steps: <session> (<purpose>) since <minute
 * on zone's clock>, ...`, or `1 heavy step: ... and 2 small steps: ...`.
 */
export function sharesText(shares: readonly HostShare[], zone: TimeZone): string {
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
export function sharesCount(shares: readonly HostShare[]): string {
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
export function waitText(holder: LockWait, ahead: number, zone: TimeZone, arrivedAfter = 0): string {
  if (ahead === 0) {
    return holderText(holder, zone);
  }
  const later = arrivedAfter === 0 ? '' : ` (${arrivedAfter} arrived after this step)`;
  return `${holderText(holder, zone)}; ${ahead} ahead in line${later}`;
}

/** How many of `ahead` arrived after `own`. */
function arrivedAfterOwn(ahead: readonly LockWaiter[], own: LockWaiter): number {
  const at = Date.parse(own.arrivedAt);
  return ahead.filter((waiter) => Date.parse(waiter.arrivedAt) > at).length;
}

/** Why a step was refused when its wait ran out: `host memory still short: …`, `session cap still reached: …` or `host lock still held by …`. */
export function busyText(holder: LockWait, zone: TimeZone): string {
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
function idsOf(locks: readonly HostLockInfo[]): string {
  return locks.map((lock) => lock.id).join(',');
}

/** Tells one report apart from the last: a new holder, a step its holder waits for ending, or a new place in line. */
function waitKey(holder: LockWait, ahead: number): string {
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
  private readonly onWait: Tell;
  private readonly zone: TimeZone;
  private told: string | undefined;
  private waitingOn: WaitingOn | undefined;

  constructor(onWait: Tell, zone: TimeZone) {
    this.onWait = onWait;
    this.zone = zone;
  }

  /** Takes in the report of one look at `now`: what the ticket waits on next when it is new (and `onWait` heard it), else undefined. */
  report(holder: LockWait, ahead: number, arrivedAfter: number, now: number): WaitingOn | undefined {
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
function standingBehind(ahead: readonly LockWaiter[], holder: LockWait): Set<string> {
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
function waitsForCpu(wait: LockWait): boolean {
  return wait.kind === 'full' || (wait.kind === 'queued' && wait.first.waitingOn?.reason === 'cpu');
}

/** The queue cutoff holding a step in line at `now` ({@link StepAsk}'s `cutoffUtc`); undefined outside it, or with none set. */
function cutoffWaitOf(cutoffUtc: string | undefined, now: number): CutoffWait | undefined {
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
  private readonly maxWaitMs: number;
  private movedAt: number;
  private behind: ReadonlySet<string> = new Set();

  constructor(start: number, maxWaitMs: number) {
    this.movedAt = start;
    this.maxWaitMs = maxWaitMs;
  }

  get deadline(): number {
    return this.movedAt + this.maxWaitMs;
  }

  /** Takes in one look at `now`, the steps this one stands behind then; true when the line moved since the last look. */
  look(behind: ReadonlySet<string>, now: number): boolean {
    const moved = [...this.behind].some((id) => !behind.has(id));
    this.behind = behind;
    if (moved) {
      this.movedAt = now;
    }
    return moved;
  }

  /** Whether half the wait or more is gone at `now`. */
  halfGone(now: number): boolean {
    return now - this.movedAt >= this.maxWaitMs / 2;
  }

  /**
   * Starts the wait again from `now`, for a wait running out while a step still runs. False, changing nothing, for a wait
   * of no length, whose step asked not to wait at all.
   */
  startAgain(now: number): boolean {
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
  holdUntil(until: number): boolean {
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
  static readonly UNREADABLE_GRACE_MS = 10_000;

  private readonly path: string;
  private readonly queue: string;
  private readonly shared: string;
  private readonly admit: AdmitFile;
  private readonly turns: string;
  private readonly ended: string;
  private readonly away: string;
  private readonly status: string;
  private readonly ttlMs: number;
  private readonly ports: HostLockPorts;

  constructor(path: string, ttlMs: number, ports: HostLockPorts) {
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
  async tryTake(session: string, purpose: string, removeUnknown: boolean = false): Promise<Look> {
    return this.take(session, purpose, removeUnknown, undefined, { pid: this.ports.pid });
  }

  /**
   * {@link tryTake}, the lock carrying `id` when given (a waiter's ticket id), else a new one each attempt, and naming
   * `holding` as its holder.
   */
  private async take(session: string, purpose: string, removeUnknown: boolean, id: string | undefined, holding: Holding): Promise<Look> {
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
      } else if (seen.kind === 'held') {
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
  private async heldBy(info: HostLockInfo): Promise<LockHolder> {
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
  async acquire(session: string, purpose: string, maxWaitMs: number, pollMs: number, onWait: Tell, ask: StepAsk = {}, stop?: AbortSignal): Promise<Taking> {
    const patience = new Patience(this.ports.clock.now(), maxWaitMs);
    const ticket = await this.joinLine(session, purpose, patience.deadline, this.ticketRequestOf(ask, await this.rulesNow()), ask);
    const reports = new WaitReports(onWait, this.ports.zone);
    let result: Taking;
    try {
      const waited = await this.waitInLine(ticket, patience, pollMs, reports, ask, stop);
      result = waited.kind === 'taken' ? await this.orGiveUp(waited, () => this.settleIn(waited, ticket, patience, reports, ask, stop)) : waited;
    } catch (error) {
      await this.leaveLine(ticket);
      throw error;
    }
    if (result.kind !== 'taken') {
      await this.ports.files.remove(join(this.queue, ticket.name));
    }
    return result;
  }

  /** From a hold just taken to its step's run: the whole host waits for the shares to end ({@link drain}), then the ticket goes ({@link commit}). */
  private async settleIn(taken: Taken, ticket: OwnTicket, patience: Patience, reports: WaitReports, ask: StepAsk, stop: AbortSignal | undefined): Promise<Taking> {
    const result = taken.sharing === undefined && taken.away === undefined ? await this.drain(taken, ticket, patience, reports, ask, stop) : taken;
    return result.kind === 'taken' ? this.commit(result, ticket) : result;
  }

  /**
   * Runs `go` for the hold just `taken`, and gives the hold up when it throws: its step never runs, and a hold
   * naming a live process, such as the queue's dispatcher, would else keep every step out until it expires (T7087).
   * The error thrown is `go`'s; a giving up that fails too says nothing more of it, and leaves the hold to its expiry.
   */
  private async orGiveUp<T>(taken: Taken, go: () => Promise<T>): Promise<T> {
    try {
      return await go();
    } catch (error) {
      await this.giveUp(taken).catch(() => false);
      throw error;
    }
  }

  /** Gives up what a step that will not run has `taken`: the lock or share, or the away record of a light step. */
  private async giveUp({ lock, away }: Taken): Promise<boolean> {
    return away === true ? this.ports.files.remove(join(this.away, `${lock.id}.json`)) : this.dropHeld(lock.id);
  }

  /** Removes the ticket of a wait that threw, whose error stands: a ticket that cannot be removed goes stale with its wait's end. */
  private async leaveLine(ticket: OwnTicket): Promise<void> {
    await this.ports.files.remove(join(this.queue, ticket.name)).catch(() => false);
  }

  /**
   * Releases a lock or share this step took; false when it is no longer the holder (it expired and another step took
   * it). Its end is marked first while its class's charge is open ({@link markEnded}). A share set aside
   * ({@link setAside}) is dropped, its end marked as it stepped away.
   */
  async release(lock: HostLockInfo): Promise<boolean> {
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
  statusPathOf(id: string): string {
    return join(this.status, `${id}.json`);
  }

  /**
   * The shares set aside while their steps wait on a remote service ({@link setAside}), oldest first, one whose step's
   * process is gone or that cannot be read left out; takes and removes nothing. Each names when it was set aside
   * (`awayAt`), for a reader to stop its run limit's clock meanwhile (T4218).
   */
  async asideShares(): Promise<AwayShare[]> {
    const { files } = this.ports;
    const found: AwayShare[] = [];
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
  private async dropHeld(id: string): Promise<boolean> {
    let dropped = false;
    try {
      await this.markEnded(id);
    } finally {
      // A mark that cannot be written costs its class one correction; a hold left behind would cost every step its turn.
      dropped = await this.removeHeld(id);
    }
    return dropped;
  }

  /** Removes the lock file or share the taking with `id` holds; false when it holds neither. */
  private async removeHeld(id: string): Promise<boolean> {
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
  async setAside(id: string): Promise<SetAside> {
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
    const away: AwayShare = { ...found.share, awayAt: new Date(this.ports.clock.now()).toISOString() };
    await this.ports.files.write(join(this.away, `${id}.json`), stored(away));
    await this.dropHeld(id);
    return { kind: 'aside', share: found.share };
  }

  /** Sets aside the whole host `lock` a step admitted away took back, kept to be taken back whole asking `asked` again. */
  private async wholeAside(lock: HostLockInfo, asked: AwayAsk): Promise<SetAside> {
    const { asked: _asked, ...info } = lock;
    const share: HostShare = { ...info, reserveMb: asked.reserveMb, heavy: true, ...(asked.request === undefined ? {} : { request: asked.request }) };
    const away: AwayShare = { ...share, whole: true, awayAt: new Date(this.ports.clock.now()).toISOString() };
    await this.ports.files.write(join(this.away, `${lock.id}.json`), stored(away));
    await this.dropHeld(lock.id);
    return { kind: 'aside', share };
  }

  /** The share set aside under `id` while its step lives; undefined when there is none. */
  private async awayWith(id: string): Promise<AwayShare | undefined> {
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
  async takeBack(id: string, maxWaitMs: number, pollMs: number, onWait: Tell, stop?: AbortSignal): Promise<TakeBack> {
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
    const asked: AwayAsk = { reserveMb: share.reserveMb, ...(share.request === undefined ? {} : { request: share.request }) };
    const ask: StepAsk = {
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
  async awayMs(id: string): Promise<number> {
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
  private async markEnded(id: string): Promise<void> {
    const { files, clock } = this.ports;
    const name = `${id}${MARKER_SUFFIX}`;
    if (!MARKER_NAME.test(name) || !parseTurns(await files.read(this.turns)).open.some(({ ticket }) => ticket === id)) {
      return;
    }
    await files.write(join(this.ended, name), endedText(new Date(clock.now()).toISOString()));
  }

  /** The lock or share while the taking with `id` holds it and it is not stale; undefined otherwise. Takes and removes nothing. */
  async heldWith(id: string): Promise<HostLockInfo | undefined> {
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
  async line(): Promise<LockWaiter[]> {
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
  async withdraw(session: string, chosen: (waiter: LockWaiter) => boolean): Promise<Withdrawal[]> {
    return await this.withdrawWhere((waiter) => waiter.session === session && chosen(waiter));
  }

  /**
   * Withdraws the waiting tickets of `runs` ({@link withdraw}), whatever their session: each only where both its process
   * and its detached run match, as one dispatcher's runs share its pid and a run taken on by another process waits there
   * under the same id. A ticket that names no run matches none.
   */
  async withdrawRuns(runs: readonly RunInProcess[]): Promise<Withdrawal[]> {
    return await this.withdrawWhere(({ pid, request }) => runs.some((one) => one.pid === pid && one.run === request?.run));
  }

  /** Withdraws the waiting steps `chosen` picks, as {@link withdraw} says. */
  private async withdrawWhere(chosen: (waiter: LockWaiter) => boolean): Promise<Withdrawal[]> {
    const done: Withdrawal[] = [];
    for (const { name, waiter } of await this.tickets()) {
      if (!chosen(waiter)) {
        continue;
      }
      if (waiter.stopsOnWithdraw !== true) {
        done.push({ kind: 'kept', waiter });
      } else if (await this.removeTicket(name)) {
        done.push({ kind: 'withdrawn', waiter });
      } else {
        done.push({ kind: (await this.heldWith(waiter.id)) === undefined ? 'left' : 'running', waiter });
      }
    }
    return done;
  }

  /** The steps sharing the host (small, or heavy in `pipeline` mode), oldest first, a stale share left out; takes and removes nothing. */
  async shares(): Promise<HostShare[]> {
    return (await this.shareFiles()).flatMap(({ share }) => (share === undefined || this.isStale(share) ? [] : [share])).sort(byAcquiredAt);
  }

  /** The lock's state, taking and removing nothing, for a reader that only shows it. */
  async state(): Promise<LockState> {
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
  private async waitInLine(ticket: OwnTicket, patience: Patience, pollMs: number, reports: WaitReports, ask: StepAsk, stop: AbortSignal | undefined): Promise<Taking> {
    const { clock, sleep } = this.ports;
    let unknownSince: number | undefined;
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
        await this.tellWait(ticket, cutoff);
        await sleep(Math.min(pollMs, cutoff.until - clock.now()));
        continue;
      }
      const removeUnknown = unknownSince !== undefined && clock.now() - unknownSince >= HostLock.UNREADABLE_GRACE_MS;
      let looked: LineLook | undefined;
      try {
        looked = await this.lookInLine(ticket, removeUnknown, ask, await this.rulesNow());
      } catch (error) {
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
      await this.tellWait(ticket, holder);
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
  private async lookInLine(ticket: OwnTicket, removeUnknown: boolean, ask: StepAsk, admission: AdmissionRules | undefined): Promise<LineLook | undefined> {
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
    let looked: LineLook | undefined;
    ticket.admitting = true;
    try {
      looked = await this.lookAdmitting(ticket, removeUnknown, ask, admission);
    } catch (error) {
      await this.admit.release(claim).catch(() => undefined);
      throw error;
    } finally {
      ticket.admitting = false;
    }
    const release = (): Promise<void> => this.admit.release(claim);
    await (looked?.look.kind === 'taken' ? this.orGiveUp(looked.look, release) : release());
    return looked;
  }

  /** {@link lookInLine}'s look of a step first in line, under the admit file it claimed. */
  private async lookAdmitting(ticket: OwnTicket, removeUnknown: boolean, ask: StepAsk, admission: AdmissionRules): Promise<LineLook | undefined> {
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
  private async lookFrom(place: LinePlace, ticket: OwnTicket, removeUnknown: boolean, ask: StepAsk, rules: AdmissionRules): Promise<LineLook> {
    const look: Look = place.capped === undefined ? await this.inTurn(ticket, place.ahead, removeUnknown, ask, rules) : { kind: 'busy', holder: place.capped };
    return { ahead: place.ahead, look };
  }

  /**
   * One look in line for a light step: it starts once no light one is ahead and the host's CPU has room, beside whatever
   * runs. Its record `<lock>.away/<id>.json` names this process, so it goes once this process is gone
   * ({@link dropGoneAway}), and its release removes it.
   */
  private async startInTurn(ticket: OwnTicket, ahead: readonly LockWaiter[], need: StepNeed | undefined): Promise<Look> {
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
    const share: AwayShare = {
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
  private async inTurn(ticket: OwnTicket, ahead: readonly LockWaiter[], removeUnknown: boolean, ask: StepAsk, rules: AdmissionRules | undefined): Promise<Look> {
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
  private holdingOf(back: StepBack | undefined): Holding {
    if (back === undefined) {
      return { pid: this.ports.pid };
    }
    const since = back.awayAt === undefined ? 0 : Math.max(0, this.ports.clock.now() - back.awayAt);
    return { pid: back.pid, awayMs: back.awayMs + since, ...(back.asked === undefined ? {} : { asked: back.asked }) };
  }

  /** The rules the line is ordered by as the team's config reads now ({@link HostLockPorts.admission}); none for a lock with no rules. */
  private async rulesNow(): Promise<AdmissionRules | undefined> {
    return this.ports.admission?.rules();
  }

  /**
   * How a step that asks `ask` holds the host: the whole of it (the lock file) when exclusive; a small share when its
   * need shares, in admission's `pipeline` mode at most `maxSmallParallel` at once; a heavy share in `pipeline` mode,
   * at most `maxHeavyParallel` at once; else the whole host.
   */
  private holdOf(ask: StepAsk, admission: AdmissionRules | undefined): Hold {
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
  private async placeOf(ticket: OwnTicket, rules: AdmissionRules, maxAgeMs: number): Promise<AdmissionView | undefined> {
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
    const capped: SessionCapWait = { kind: 'sessionCap', cap: place.cap, running: mine.map(({ info }) => info) };
    return { place: { ahead, capped }, turns, waiting };
  }

  /**
   * The class turns as they stand, given the ids of the steps running now (`running`: the lock's live holder and the
   * live shares), which the caller reads BEFORE this reads the ended markers: a release writes its marker before it
   * removes its lock or share, so a step that ends meanwhile is seen running or ended, never neither, which would close
   * its charge as a dead step's and drop the correction to the minutes it ran.
   */
  private async turnsLook(running: ReadonlySet<string>): Promise<TurnsLook> {
    const { files } = this.ports;
    const text = await files.read(this.turns);
    const markers = (await files.list(this.ended)).filter((name) => MARKER_NAME.test(name));
    const ended = new Map<string, number>();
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
  private async keepTurns(view: AdmissionView, step: OpenCharge | undefined): Promise<void> {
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
  private openCharge(waiter: LockWaiter, need: StepNeed | undefined): OpenCharge | undefined {
    const { request } = waiter;
    if (request === undefined) {
      return undefined;
    }
    const at = new Date(this.ports.clock.now()).toISOString();
    return { ticket: waiter.id, class: request.class, pct: request.classPct, at, minutes: need?.expectedMinutes ?? DEFAULT_EXPECTED_MINUTES };
  }

  /** The steps running on the host: the lock's live holder, then the live shares, oldest first (a stale share is removed). */
  private async running(): Promise<RunningLock[]> {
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
  private async drain(taken: Taken, ticket: OwnTicket, patience: Patience, reports: WaitReports, ask: StepAsk, stop: AbortSignal | undefined): Promise<Taking> {
    const { clock, sleep } = this.ports;
    let { lock } = taken;
    let startIdle = startIdleOf(taken);
    let waited = false;
    for (;;) {
      stop?.throwIfAborted();
      const shares = await this.liveShares();
      let holder: LockWait = { kind: 'draining', shares };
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
      await this.tellWait(ticket, holder);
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
  private async commit(taken: Taken, ticket: OwnTicket): Promise<Taking> {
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
  private outOfLine(ticket: OwnTicket): Taking {
    const expired = Date.parse(ticket.waiter.expiresAt) <= this.ports.clock.now();
    return expired ? { kind: 'busy', holder: ticket.waitedOn } : { kind: 'withdrawn' };
  }

  /**
   * Takes in a look that found this step behind the steps `behind`, with what it waits on when that is new: when the
   * line moved, its wait runs out later and its ticket says so, so no waiter removes it as stale meanwhile; a new
   * `waitingOn` goes in the same write. False when its ticket was withdrawn.
   */
  private async waitOn(ticket: OwnTicket, patience: Patience, behind: ReadonlySet<string>, waitingOn: WaitingOn | undefined): Promise<boolean> {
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
  private async outlast(ticket: OwnTicket, patience: Patience, ask: StepAsk): Promise<boolean> {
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
   * Tells the {@link WaitNotice} of a look that left this step waiting on `holder`. The queue cutoff and the session's
   * own cap are no wait for the host, so the count starts again after each; another step's admission lasts a moment and
   * says nothing. A notice that fails never costs the step its place.
   */
  private async tellWait(ticket: OwnTicket, holder: LockWait): Promise<void> {
    const { clock, waitNotice } = this.ports;
    switch (holder.kind) {
      case 'admitting':
        return;
      case 'cutoff':
        ticket.hostSince = holder.until;
        return;
      case 'sessionCap':
        ticket.hostSince = clock.now();
        return;
      default:
        await waitNotice?.look({ holder, since: ticket.hostSince, line: () => this.line() }).catch(() => undefined);
    }
  }

  /**
   * Takes in a look that found the queue cutoff holding the line: the step looks at nothing else, its wait runs out no
   * sooner than `maxWaitMs` after the cutoff ends, and its ticket says both once, so it keeps its place and no waiter
   * removes it as stale meanwhile. False when its ticket was withdrawn, which a held step sees at each look.
   */
  private async holdOn(ticket: OwnTicket, patience: Patience, cutoff: CutoffWait, reports: WaitReports): Promise<boolean> {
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
  private async readRequestAgain(ticket: OwnTicket): Promise<boolean> {
    const source = this.ports.requests;
    const held = ticket.waiter.request;
    if (source === undefined || held?.task === undefined) {
      return true;
    }
    let current: LineRequest;
    try {
      current = await source.current(held);
    } catch (error) {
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
  private async rewrite(ticket: OwnTicket, waiter: LockWaiter): Promise<boolean> {
    const path = join(this.queue, ticket.name);
    if (!(await this.ports.files.remove(path))) {
      return false;
    }
    await this.ports.files.write(path, stored(waiter));
    ticket.waiter = waiter;
    return true;
  }

  /** Removes a ticket: true when this call removed it. One being renewed (`extend`) is away for a moment, so a ticket back in line is tried once more. */
  private async removeTicket(name: string): Promise<boolean> {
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
  private async renew(lock: HostLockInfo): Promise<HostLockInfo> {
    const now = this.ports.clock.now();
    const renewed: HostLockInfo = { ...lock, expiresAt: new Date(now + this.ttlMs).toISOString() };
    try {
      await this.ports.files.write(this.path, stored(renewed));
    } catch (error) {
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
  private async shareInTurn(ticket: OwnTicket, ahead: readonly LockWaiter[], removeUnknown: boolean, need: StepNeed | undefined, hold: Exclude<Hold, { kind: 'whole' | 'away' }>, holding: Holding): Promise<Look> {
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
    let startIdle: StartIdleCpu = {};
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
    const share: HostShare = {
      ...this.newLock(waiter.session, waiter.purpose, waiter.id, holding),
      reserveMb: this.heldMbOf(need),
      ...(heavy ? { heavy: true } : {}),
      ...(waiter.request === undefined ? {} : { request: waiter.request }),
    };
    await this.ports.files.write(join(this.shared, `${share.id}.json`), stored(share));
    return { kind: 'taken', lock: share, sharing: look === undefined ? { others, heavy } : { freeMb: look.freeMb, others, heavy }, ...startIdle };
  }

  /** The MB held for a step with `need` while it runs: its reserve, else the gate's `heavyReserveMb`, else 0 for a lock with no gate. */
  private heldMbOf(need: StepNeed | undefined): number {
    return need?.reserveMb ?? this.ports.memory?.config.heavyReserveMb ?? 0;
  }

  /**
   * The memory gate's look for a step holding its `need`'s MB (the gate's `heavyReserveMb` when it states none) beside
   * the steps sharing the host (`shares`, small or heavy), whose held MB counts as taken; a short look carries the need's `basis`, so its wait line
   * says where the MB came from. Undefined for a lock with no gate.
   */
  private async lookAtMemory(need: StepNeed | undefined, shares: readonly HostShare[]): Promise<MemoryLook | undefined> {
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
  private async passCeiling(ticket: OwnTicket, step: 'small' | 'heavy' | 'light'): Promise<{ readonly kind: 'room'; readonly startIdle: StartIdleCpu } | CeilingFull | { readonly kind: 'admitting' }> {
    const { ceiling, cpu, heldWakes } = this.ports;
    if (ceiling === undefined) {
      return { kind: 'room', startIdle: {} };
    }
    const reading = await ceiling.measure();
    const fitted = (reading.kind === 'measured' ? cpu?.startIdleOf({ kind: 'room', idlePct: 100 - reading.busyPct }) : undefined) ?? {};
    const startIdle = step === 'heavy' ? cappedAt(fitted, ceiling.workerCap()) : fitted;
    if (ticket.waiter.back !== true) {
      const { request, arrivedAt } = ticket.waiter;
      const ask = async (): Promise<CeilingAnswer> => {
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
  private async underAdmitFile<T>(id: string, go: () => Promise<T>): Promise<T | undefined> {
    const claim = await this.admit.claim(id);
    if (claim === undefined) {
      return undefined;
    }
    try {
      return await go();
    } finally {
      await this.admit.release(claim);
    }
  }

  /** Every share file, with what it says: undefined when it cannot be read as a share. */
  private async shareFiles(): Promise<{ readonly path: string; readonly share: HostShare | undefined }[]> {
    const { files } = this.ports;
    const found: { readonly path: string; readonly share: HostShare | undefined }[] = [];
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
  private async liveShares(): Promise<HostShare[]> {
    const live: HostShare[] = [];
    for (const { path, share } of await this.shareFiles()) {
      if (share === undefined || this.isStale(share)) {
        await this.ports.files.remove(path);
      } else {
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
  private async dropGoneAway(): Promise<void> {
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
  private async shareWith(id: string): Promise<{ readonly path: string; readonly share: HostShare } | undefined> {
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
  private async takeInTurn(ticket: OwnTicket, ahead: readonly LockWaiter[], removeUnknown: boolean, need: StepNeed | undefined, holding: Holding): Promise<Look> {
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
    let startIdle: StartIdleCpu = {};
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
  private ticketRequestOf(ask: StepAsk, rules: AdmissionRules | undefined): TicketRequest | undefined {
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
  private async joinLine(session: string, purpose: string, deadline: number, request: TicketRequest | undefined, { arrivedAt, back, light }: Pick<StepAsk, 'arrivedAt' | 'back' | 'light'>): Promise<OwnTicket> {
    const now = Math.min(arrivedAt ?? this.ports.clock.now(), this.ports.clock.now());
    const waiter: LockWaiter = {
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
    return { name, waiter, waitedOn: { kind: 'admitting' }, admitting: false, passedCeiling: false, hostSince: this.ports.clock.now() };
  }

  /** The live waiters of `ticket`'s line, the light steps' or the others', whose tickets come before it, oldest first; undefined once it is gone, withdrawn ({@link liveTickets}). */
  private async waitersAhead(ticket: OwnTicket): Promise<LockWaiter[] | undefined> {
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
  private async liveLine(ticket: OwnTicket, maxAgeMs: number): Promise<Ticket[] | undefined> {
    const names = await this.ports.files.list(this.queue);
    if (!names.includes(ticket.name)) {
      return undefined;
    }
    const others = await this.liveTickets(names.filter((name) => name !== ticket.name), maxAgeMs);
    this.ports.ticketReads?.keep(this.queue, names);
    return [...others, { name: ticket.name, waiter: ticket.waiter }];
  }

  /** The live tickets among the entries `names`, oldest first, by reads up to `maxAgeMs` old ({@link liveWaiter}). */
  private async liveTickets(names: readonly string[], maxAgeMs: number): Promise<Ticket[]> {
    const live: Ticket[] = [];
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
  private async liveWaiter(name: string, maxAgeMs: number): Promise<LockWaiter | undefined> {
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
  private async tickets(): Promise<Ticket[]> {
    const { files } = this.ports;
    const found: Ticket[] = [];
    for (const name of (await files.list(this.queue)).filter((entry) => TICKET_NAME.test(entry)).sort()) {
      const text = await files.read(join(this.queue, name));
      const waiter = text === undefined ? undefined : parseWaiter(text);
      if (waiter !== undefined && !this.isStale(waiter)) {
        found.push({ name, waiter });
      }
    }
    return found;
  }

  private isStale(entry: Pick<HostLockInfo, 'pid' | 'expiresAt'>): boolean {
    return Date.parse(entry.expiresAt) <= this.ports.clock.now() || !this.ports.alive(entry.pid);
  }

  private newLock(session: string, purpose: string, id: string, holding: Holding): HostLockInfo {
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

  private async read(): Promise<Seen> {
    const text = await this.ports.files.read(this.path);
    if (text === undefined) {
      return { kind: 'missing' };
    }
    const info = parseLock(text);
    return info === undefined ? { kind: 'unknown', text } : { kind: 'held', info };
  }

  /** Removes the file at `path` (the lock) while its text still passes `still`, so one another step wrote meanwhile stays. */
  private async removeAt(path: string, still: (text: string) => boolean): Promise<boolean> {
    const text = await this.ports.files.read(path);
    if (text === undefined || !still(text)) {
      return false;
    }
    await this.ports.files.remove(path);
    return true;
  }
}
