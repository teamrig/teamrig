import { join } from 'node:path';
import { QUEUE_TTL_MARGIN_MINUTES } from '../config/defaults.ts';
import type { Files } from '../core/files.ts';
import type { FolderSignals } from '../core/folder-signals.ts';
import { ENV, type Env } from '../core/home.ts';
import type { Clock } from '../core/lock.ts';
import { isTransientFileError } from '../core/retry.ts';
import { compareVersions, parseVersion, type Version } from '../core/release-version.ts';
import type { Timers } from '../core/timers.ts';
import { KIT_VERSION } from '../core/version.ts';
import type { TimeZone } from '../core/zone.ts';
import { AdmitFile, admitFileOf } from './admit-file.ts';
import { admissionOrder, classOf, placeInLine, type AdmissionRules, type AdmissionSource } from './admission.ts';
import type { HeldWakes } from './held-wakes.ts';
import { ceilingFullText, type CeilingFull, type StartCeiling } from './cpu-ceiling.ts';
import type { CpuFit, CpuGate, CpuShort, StartIdleCpu } from './cpu.ts';
import { turnsFor } from './class-turns.ts';
import { ARRIVAL_DIGITS, byAcquiredAt, isHeavyShare, parseAway, parseLock, parseShare, parseWaiter, SHARE_NAME, stored, TICKET_NAME } from './lock-records.ts';
import { HostLine, UNREADABLE_GRACE_MS, type HostLines } from './host-line.ts';
import type { HostReadings } from './host-readings.ts';
import { runningLocks, runningSteps, ticketExpiry, type RunningLock } from './line-order.ts';
import type { LineTicket } from './line-state.ts';
import { LineStep, type StepHolder, type StepHolds } from './line-step.ts';
import { shortText, type CommitShort, type MemoryGate, type MemoryShort } from './memory-gate.ts';
import { Patience } from './patience.ts';
import type { LineRequest, RequestSource } from './process-request.ts';
import { holdOf } from './turn.ts';
import { TurnsFile } from './turns-file.ts';
import type { WaitCause } from './wait-cause.ts';
import { causeOfLockWait } from './wait-log.ts';

/**
 * The host lock's file. Its fields are the ones a team's own deploy tool writes too, so both take the same
 * lock while a team moves its callers to teamrig; a field either adds is ignored.
 */
export interface HostLockInfo {
  /** Unique to one taking: only the step that took the lock releases it. Stored as `id` (`lock-records.ts`). */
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
  /** True for a step that will hold no share ({@link StepAsk}'s `light`), which stands in the light steps' own line; left out otherwise. */
  readonly light?: boolean;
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
 * What a waiter waits on, as its ticket says for a reader of the line (`teamrig pipeline`): its cause, that cause in
 * words ({@link ticketText}), and since when (an ISO time) it has waited on it without a break. The waiter writes it
 * again only when the cause changes, so it names no step, and the numbers of a wait on memory are the ones it first saw;
 * a view puts the holder and the count ahead of now beside it (`liveWaitText`).
 */
export interface WaitingOn {
  readonly reason: WaitCause;
  readonly text: string;
  readonly since: string;
}

/** A waiter in the line, with the waiters ahead of it that it may not pass, first in line first. */
export interface PlacedWaiter {
  readonly waiter: LockWaiter;
  readonly ahead: readonly LockWaiter[];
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

export interface HostLockPorts {
  readonly files: Files;
  readonly clock: Clock;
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
  readonly heldWakes?: Pick<HeldWakes, 'releaseAhead' | 'places'>;
  /**
   * How the line is ordered (T2210): absent or `serial`, in arrival order, with no admit file and no session cap;
   * `pipeline`, in admission order (see the class). Read again at each look, so a rule the team changes reaches the
   * steps already in line (T2942).
   */
  readonly admission?: AdmissionSource;
  /**
   * Where a waiting step reads its line request again (T4082), at most once a minute (`REQUEST_AGE_MS` of line-step.ts), so a task
   * raised, or put at the front, while its step waits moves that step in the line; none keeps the request it joined with.
   */
  readonly requests?: RequestSource;
  /** Hears the changes of the line's folders. */
  readonly signals: FolderSignals;
  readonly timers: Timers;
  /** The host's CPU and free memory, one reading for all steps; needed with a `memory` or `cpu` gate. */
  readonly readings?: HostReadings;
  /** The lines the steps of this process share; none gives this lock a line of its own. */
  readonly lines?: HostLines;
  /** Tells a trouble of the line's own, such as a folder it cannot watch. */
  tell(text: string): void;
}

type Seen = { readonly kind: 'missing' } | { readonly kind: 'unknown'; readonly text: string } | { readonly kind: 'held'; readonly info: HostLockInfo };

/** Tries per taking: a stale lock removed may be retaken by another step first. */
const ATTEMPTS = 3;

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
      return `${ticketText(holder, zone)} beside ${stepsText(holder.running.length, 'heavy ')}: ${heldText(holder.running, zone)}`;
    case 'full':
      return ticketText(holder, zone);
    case 'allCore':
      return `every core taken (delivery.queue.allCoreKinds) by ${heldText(holder.running, zone)}`;
    case 'shipSlot':
      return `the ship slot, held by ${heldText(holder.running, zone)}`;
    case 'admitting':
      return 'another step being admitted';
    case 'cutoff':
      return ticketText(holder, zone);
  }
}

/**
 * What a waiter's ticket says it waits on: the cause, with its limit or the numbers it was first told, and no running
 * step or other waiter by name. The ticket is written again only when the cause changes ({@link WaitReports}), so a name
 * in it would outlast its step.
 */
export function ticketText(holder: LockWait, zone: TimeZone): string {
  switch (holder.kind) {
    case 'held':
    case 'unknown':
      return CAUSE_WORDS.lock;
    case 'queued':
    case 'admitting':
      return CAUSE_WORDS.line;
    case 'draining':
      return CAUSE_WORDS.draining;
    case 'memory':
    case 'commit':
      return shortText(holder, holder.shares.length, 'counted');
    case 'sessionCap':
      return `${CAUSE_WORDS.session} of ${stepsText(holder.cap, '')}`;
    case 'heavyCap':
      return `${CAUSE_WORDS.heavyCap} of ${holder.cap}`;
    case 'smallCap':
      return `${CAUSE_WORDS.smallCap} of ${holder.cap} (delivery.queue.maxSmallParallel)`;
    case 'cpu':
      return `host CPU ${holder.idlePct}% idle, ${holder.needPct}% needed (delivery.queue.heavyIdleCpuPct)`;
    case 'full':
      return ceilingFullText(holder);
    case 'allCore':
      return 'every core taken (delivery.queue.allCoreKinds)';
    case 'shipSlot':
      return CAUSE_WORDS.shipSlot;
    case 'cutoff':
      return `the queue cutoff ${zone.clockSpan(new Date(holder.from), new Date(holder.until))}, held in its place until ${zone.clock(new Date(holder.until))}`;
  }
}

/** A wait cause in words, for a waiter's own ticket and for the waiter next in line as another waiter reads it. */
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
  return `${holderText(holder, zone)}${aheadText(ahead, arrivedAfter)}`;
}

/** The end of a waiter's report that counts the waiters ahead of it; nothing when none is. */
export function aheadText(ahead: number, arrivedAfter = 0): string {
  const later = arrivedAfter === 0 ? '' : ` (${arrivedAfter} arrived after this step)`;
  return ahead === 0 ? '' : `; ${ahead} ahead in line${later}`;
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

/** Whether `holder` stands for a moment only: a lock file still being written, or another step holding the admit file. */
function isMomentary(holder: LockWait): boolean {
  return holder.kind === 'unknown' || holder.kind === 'admitting';
}

/**
 * One waiter's reports: `onWait` hears each new cause, with the holder and the place in line of that look, and the
 * ticket says it from then on (`WaitingOn`). A new holder or place under the same cause is no report: with a hundred
 * waiters each start would else write a hundred tickets and log lines. Another step being admitted holds the admit file
 * only for a moment, so once a wait was told it is passed over (T7666), as is a lock file being written once the lock
 * was told. When such a moment was told first, the settled holder of the same cause is told after it, for the log to
 * name it; the ticket says the cause alone, so it stays as it is.
 */
export class WaitReports {
  private readonly onWait: Tell;
  private readonly zone: TimeZone;
  private told: { readonly cause: WaitCause; readonly momentary: boolean } | undefined;

  constructor(onWait: Tell, zone: TimeZone) {
    this.onWait = onWait;
    this.zone = zone;
  }

  /** Takes in the report of one look at `now`: what the ticket waits on next when its cause is new, else undefined. */
  report(holder: LockWait, ahead: number, arrivedAfter: number, now: number): WaitingOn | undefined {
    const { told } = this;
    if (holder.kind === 'admitting' && told !== undefined) {
      return undefined;
    }
    const cause = causeOfLockWait(holder);
    const momentary = isMomentary(holder);
    const sameCause = told?.cause === cause;
    if (sameCause && (momentary || !told.momentary)) {
      return undefined;
    }
    this.told = { cause, momentary };
    this.onWait(holder, ahead, arrivedAfter);
    return sameCause ? undefined : { reason: cause, text: ticketText(holder, this.zone), since: new Date(now).toISOString() };
  }
}

/** Each ticket of `order` with the waiters it may not pass, by the rule its own step is told its place by ({@link placeInLine}). */
function placed(order: readonly LineTicket[], running: readonly RunningLock[], rules: AdmissionRules | undefined, now: number): PlacedWaiter[] {
  const steps = runningSteps(running);
  return order.map(({ name, waiter }) => ({ waiter, ahead: (placeInLine(order, name, steps, rules, now)?.ahead ?? []).map((ticket) => ticket.waiter) }));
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
  static readonly UNREADABLE_GRACE_MS = UNREADABLE_GRACE_MS;

  private readonly path: string;
  private readonly queue: string;
  private readonly shared: string;
  private readonly admit: AdmitFile;
  private readonly turns: TurnsFile;
  private readonly away: string;
  private readonly status: string;
  private readonly ttlMs: number;
  private readonly ports: HostLockPorts;
  /** The line its steps wait in. Made here, it starts no watch and no timer before a step waits. */
  private readonly waitLine: HostLine;
  private readonly holds: StepHolds = {
    newLock: (waiter, holder) => this.newLock(waiter.session, waiter.purpose, waiter.id, holder),
    takeLock: (waiter, removeUnknown, holder) => this.take(waiter.session, waiter.purpose, removeUnknown, waiter.id, holder),
    removeUnknown: (text) => this.removeAt(this.path, (seen) => seen === text),
    renew: (lock) => this.renew(lock),
    drop: (id) => this.dropHeld(id),
    startAway: (waiter, reserveMb) => this.startAway(waiter, reserveMb),
    dropAway: (id) => this.ports.files.remove(join(this.away, `${id}.json`)),
  };

  constructor(path: string, ttlMs: number, ports: HostLockPorts) {
    this.path = path;
    this.queue = `${path}.queue`;
    this.shared = `${path}.shared`;
    this.away = `${path}.away`;
    this.status = `${path}.status`;
    this.admit = new AdmitFile(admitFileOf(path), ports);
    const make = (): HostLine =>
      new HostLine(path, {
        files: ports.files,
        clock: ports.clock,
        alive: (pid) => ports.alive(pid),
        signals: ports.signals,
        timers: ports.timers,
        readings: ports.readings,
        ceiling: ports.ceiling,
        admission: ports.admission,
        loading: ports.memory?.loading,
        tell: (text) => ports.tell(text),
      });
    this.waitLine = ports.lines?.at(path, make) ?? make();
    this.turns = this.waitLine.turns;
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
  private async take(session: string, purpose: string, removeUnknown: boolean, id: string | undefined, holding: StepHolder): Promise<Look> {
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
   * before its step runs; one without a `kit` (an older teamrig or a team's own deploy tool) runs beside them.
   */
  private async heldBy(info: HostLockInfo): Promise<LockHolder> {
    if (info.kit === undefined) {
      return { kind: 'held', info };
    }
    const waitsFor = await this.shares();
    return waitsFor.length === 0 ? { kind: 'held', info } : { kind: 'held', info, waitsFor };
  }

  /**
   * Takes the lock in its turn: joins the line, then waits in it ({@link HostLine}), judged at each change of the line
   * or of the host's readings, until its line has not moved for `maxWaitMs`, and leaves the line when done.
   * `onWait` hears each new holder or place in line once, with the number of waiters ahead, and the step's ticket says
   * it as its `waitingOn` from then on. A lock taken then waits,
   * held, for the steps sharing the host to end. With an `ask` whose need shares, a small step shares the host in its
   * turn instead (see the class), and so does a heavy step that is not `exclusive` in admission's `pipeline` mode, while
   * fewer than `maxHeavyParallel` heavy steps share it; its reserve is the MB the memory gate needs for it. Busy when the wait ran out;
   * withdrawn when its ticket was withdrawn before it took its turn. Once `stop` aborts, the wait rejects with its
   * reason before its next look, as `fetch` does, leaving the line and releasing a lock it held while the small steps
   * ended, so a step no one waits for any more never takes the lock.
   */
  async acquire(session: string, purpose: string, maxWaitMs: number, onWait: Tell, ask: StepAsk = {}, stop?: AbortSignal): Promise<Taking> {
    const { clock, pid, memory, cpu, ceiling, heldWakes, requests, zone } = this.ports;
    const patience = new Patience(clock.now(), maxWaitMs);
    const ticket = await this.joinLine(session, purpose, patience.deadline, this.ticketRequestOf(ask, await this.rulesNow()), ask);
    const step = new LineStep(
      { line: this.waitLine, admit: this.admit, holds: this.holds, clock, pid, memory, cpu, ceiling, heldWakes, requests },
      { ticket, ask, patience, reports: new WaitReports(onWait, zone), stop },
    );
    await this.waitLine.keep(step);
    return step.outcome();
  }

  /**
   * Starts a light step as if it had stepped away at once, holding `reserveMb` once it comes back. Its record
   * `<lock>.away/<id>.json` names this process, so it goes once this process is gone, and its release removes it.
   */
  private async startAway(waiter: LockWaiter, reserveMb: number): Promise<HostLockInfo> {
    const lock = this.newLock(waiter.session, waiter.purpose, waiter.id, { pid: this.ports.pid });
    const share: AwayShare = {
      ...lock,
      reserveMb,
      heavy: true,
      ...(waiter.request === undefined ? {} : { request: waiter.request }),
      whole: true,
      awayAt: new Date(this.ports.clock.now()).toISOString(),
    };
    await this.ports.files.write(join(this.away, `${lock.id}.json`), stored(share));
    return lock;
  }

  /**
   * The command of the step holding `id` began, so its load shows in the host's readings from now on: a heavy step let in
   * holds back the later ones until then.
   */
  began(id: string): void {
    this.waitLine.readings?.began(id);
  }

  /**
   * Runs `go` for the `lock` or share just taken, and gives the hold up when it throws: its step never runs, and a hold
   * naming a live process, such as the queue's dispatcher, would else keep every step out until it expires (T7087).
   * The error thrown is `go`'s; a giving up that fails too says nothing more of it, and leaves the hold to its expiry.
   */
  private async orGiveUp<T>(lock: HostLockInfo, go: () => Promise<T>): Promise<T> {
    try {
      return await go();
    } catch (error) {
      await this.dropHeld(lock.id).catch(() => false);
      throw error;
    }
  }

  /**
   * Releases a lock or share this step took; false when it is no longer the holder (it expired and another step took
   * it). Its end is marked first while its class's charge is open ({@link TurnsFile.markEnded}). A share set aside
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
      await this.turns.markEnded(id);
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
   * it stepped away does not close (`settle` in class-turns.ts).
   */
  async takeBack(id: string, maxWaitMs: number, onWait: Tell, stop?: AbortSignal): Promise<TakeBack> {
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
    const taking = await this.acquire(share.session, share.purpose, maxWaitMs, onWait, ask, stop);
    if (taking.kind === 'taken') {
      await this.orGiveUp(taking.lock, () => files.remove(path));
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
    return (await this.places()).map(({ waiter }) => waiter);
  }

  /** The line as {@link line} gives it, each waiter with the ones ahead of it that it may not pass, as its own step is told them. */
  async places(): Promise<PlacedWaiter[]> {
    const line = await this.tickets();
    const rules = await this.rulesNow();
    const { clock } = this.ports;
    if (rules === undefined || rules.mode === 'serial') {
      return placed(line, [], rules, clock.now());
    }
    const state = await this.state();
    const running = runningLocks(state.kind === 'held' ? state.info : undefined, await this.shares());
    const turns = await this.turns.look(new Set(running.map(({ info }) => info.id)));
    const waiting = new Set(line.map(({ waiter }) => classOf(waiter, rules)));
    const now = clock.now();
    return placed(admissionOrder(line, now, rules, turnsFor(turns.state, waiting)), running, rules, now);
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

  /** The rules the line is ordered by as the team's config reads now ({@link HostLockPorts.admission}); none for a lock with no rules. */
  private async rulesNow(): Promise<AdmissionRules | undefined> {
    return this.ports.admission?.rules();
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

  /** The MB held for a step with `need` while it runs: its reserve, else the gate's `heavyReserveMb`, else 0 for a lock with no gate. */
  private heldMbOf(need: StepNeed | undefined): number {
    return need?.reserveMb ?? this.ports.memory?.config.heavyReserveMb ?? 0;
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
   * What the ticket of a step that asks `ask` says it asks: its request, with the MB its need holds ({@link heldMbOf}),
   * whether it is a heavy step and whether it takes the whole host ({@link holdOf}). Undefined without a request.
   */
  private ticketRequestOf(ask: StepAsk, rules: AdmissionRules | undefined): TicketRequest | undefined {
    const { need, request } = ask;
    if (request === undefined) {
      return undefined;
    }
    const hold = holdOf(ask, rules);
    const limit = ask.maxRunMinutes === undefined ? {} : { maxRunMinutes: ask.maxRunMinutes };
    const run = ask.run === undefined ? {} : { run: ask.run };
    return { ...request, needMb: this.heldMbOf(need), heavy: hold.kind !== 'small', exclusive: hold.kind === 'whole' || hold.kind === 'away', ...limit, ...run };
  }

  /**
   * Writes this step's ticket in line, its wait running out at `deadline`, saying what it asks when it names a `request`:
   * at the end, or at its first arrival `arrivedAt` when it joins again (never later than now), marked `back` when it
   * joins to take back its share and `light` when it will hold none.
   */
  private async joinLine(session: string, purpose: string, deadline: number, request: TicketRequest | undefined, { arrivedAt, back, light }: Pick<StepAsk, 'arrivedAt' | 'back' | 'light'>): Promise<LineTicket> {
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
    await this.waitLine.line.tickets.add(name, waiter);
    return { name, waiter };
  }

  /** The live tickets in line, oldest first, with their names; a stale or unreadable one is left out, and left. */
  private async tickets(): Promise<LineTicket[]> {
    const { files } = this.ports;
    const found: LineTicket[] = [];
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

  private newLock(session: string, purpose: string, id: string, holding: StepHolder): HostLockInfo {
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
