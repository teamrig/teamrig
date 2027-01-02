import type { Clock } from '../core/lock.ts';
import { isTransientFileError } from '../core/retry.ts';
import type { AdmitFile } from './admit-file.ts';
import { placeInLine } from './admission.ts';
import { DEFAULT_EXPECTED_MINUTES, type OpenCharge } from './class-turns.ts';
import type { CommitCharge } from './memory.ts';
import { standingSince } from './cpu-wait-file.ts';
import type { CpuGate, CpuLook, StartIdleCpu } from './cpu.ts';
import type { HostLine, LineView } from './host-line.ts';
import type { AwayAsk, HostLockInfo, HostShare, LockWait, LockWaiter, Look, StepAsk, StepBack, Taking, TicketRequest, WaitReports } from './host-lock.ts';
import { READING_EVERY_MS, SHARE_START_MS, type HostReading } from './host-readings.ts';
import type { Judgement, KeptStep, StepOutcome } from './line-keeper.ts';
import { arrivedAfterOwn, cutoffWaitOf, runningSteps, sameLinePlace, ticketExpiry } from './line-order.ts';
import type { LineTicket } from './line-state.ts';
import { isHeavyShare, stored } from './lock-records.ts';
import { FREE_READS, READ_GAP_MS, type CommitShort, type MemoryGate, type MemoryShort } from './memory-gate.ts';
import { standingBehind, type Patience } from './patience.ts';
import type { LineRequest, RequestSource } from './process-request.ts';
import { queueCutoffSpan } from './schedule.ts';
import { cpuKeyOf, holdOf, waitBeforeTurn, waitOnShares, type Hold } from './turn.ts';

/** How soon a step that had its turn but could not take it, as a file was refused, is judged again though nothing changed. */
export const RETRY_MS = 2_000;

/**
 * How long past its wait's end a heavy step stays for a reading it may be judged by: a share just taken beside it may miss
 * the next reading and show in the one after. Less than `TICKET_GRACE_MS`, so its ticket lasts as long; bounded, as a
 * step beside it whose command never begins leaves no reading to judge by.
 */
export const LAST_READING_MS = READING_EVERY_MS + SHARE_START_MS + (FREE_READS - 1) * READ_GAP_MS;

/** How old a waiting step's line request may be before a look reads it again. */
const REQUEST_AGE_MS = 60_000;

/** A {@link Taking} that took the lock or a share. */
type Taken = Extract<Taking, { readonly kind: 'taken' }>;

/** Who a hold names: its step's process, and for a step that was away, the ms it spent so and what it asks again. */
export interface StepHolder {
  readonly pid: number;
  readonly awayMs?: number;
  readonly asked?: AwayAsk;
}

/** The acts on a lock's own files that a step in line shares with the lock's other callers. */
export interface StepHolds {
  /** What a lock or share taken now for `waiter` says, under its ticket's id. */
  newLock(waiter: LockWaiter, holder: StepHolder): HostLockInfo;
  /** Takes the lock for `waiter` when it is free or stale, or, when `removeUnknown`, a file that is no lock. */
  takeLock(waiter: LockWaiter, removeUnknown: boolean, holder: StepHolder): Promise<Look>;
  /** Removes the lock file while its text is still `text`, which is no lock. */
  removeUnknown(text: string): Promise<boolean>;
  /** Moves the end of a lock this step holds to a whole TTL from now. */
  renew(lock: HostLockInfo): Promise<HostLockInfo>;
  /** Gives up the lock or share `id`, whose step never ran. */
  drop(id: string): Promise<boolean>;
}

export interface LineStepPorts {
  /** With readings when `memory` or `cpu` is given. */
  readonly line: HostLine;
  readonly admit: AdmitFile;
  readonly holds: StepHolds;
  readonly clock: Clock;
  /** This process. */
  readonly pid: number;
  readonly memory?: MemoryGate | undefined;
  readonly cpu?: CpuGate | undefined;
  readonly requests?: RequestSource | undefined;
}

export interface LineStepSetup {
  /** Its ticket, in the line already. */
  readonly ticket: LineTicket;
  readonly ask: StepAsk;
  readonly patience: Patience;
  readonly reports: Pick<WaitReports, 'report'>;
  readonly stop?: AbortSignal | undefined;
}

/** What a step waits on, behind the waiters `ahead`. */
interface Waited {
  readonly holder: LockWait;
  readonly ahead: readonly LockWaiter[];
}

/** What a step finds when it is judged. */
type Verdict =
  | ({ readonly kind: 'waits'; readonly onReading: boolean } & Waited)
  /** No reading of the host it may be judged by now. */
  | { readonly kind: 'reading' }
  /** Its ticket left the line. */
  | { readonly kind: 'gone' }
  | { readonly kind: 'go'; readonly hold: Hold; readonly freeMb?: number; readonly startIdle: StartIdleCpu; readonly endsCpuWait: boolean };

type Go = Extract<Verdict, { readonly kind: 'go' }>;

/** What the gates find: room, with what the start is told of it, or what the step waits on. */
type Gates = { readonly kind: 'room'; readonly freeMb?: number; readonly startIdle: StartIdleCpu; readonly endsCpuWait: boolean } | { readonly kind: 'short'; readonly holder: LockWait; readonly onReading: boolean };

/**
 * One step in a host lock's line, from its ticket to its hold on the host. It is judged from memory at each look and
 * takes its turn on files read then, under the admit file when the line has class turns. A step that takes the whole
 * host holds the lock first, then waits for the steps sharing the host to end. {@link outcome} says how its wait ended.
 */
export class LineStep implements KeptStep<LineView> {
  readonly ticket: string;
  readonly stop: AbortSignal | undefined;
  private readonly ports: LineStepPorts;
  private readonly setup: LineStepSetup;
  private waiter: LockWaiter;
  private result: Taking | undefined;
  /** The lock it took, while steps still share the host. */
  private draining: Taken | undefined;
  /** What the last look found. */
  private verdict: Verdict = { kind: 'reading' };
  /** What kept it from the turn the last look gave it. */
  private refused: Waited | undefined;
  /** The reading it was judged by: reading the commit charge may take longer than a reading stays current. */
  private reading: HostReading | undefined;
  /** Whether there was a reading at any look: one gone stale since does not hold its refusal back for ever. */
  private wasRead = false;
  /** Whether the line has class turns, so a turn is taken under the admit file. */
  private byTurns = false;
  /** What it last waited on, which its refusal names. */
  private waitedOn: LockWait = { kind: 'admitting' };
  /** When it first waited on a busy CPU, which bounds that wait where the line's own file cannot be kept. */
  private cpuWaitSince: number | undefined;
  private requestReadAt: number;
  /** When half the wait its ticket says is gone: a later end is written then, not at each move of the line. */
  private halfAt: number;
  private due = Number.POSITIVE_INFINITY;

  constructor(ports: LineStepPorts, setup: LineStepSetup) {
    this.ports = ports;
    this.setup = setup;
    this.ticket = setup.ticket.name;
    this.stop = setup.stop;
    this.waiter = setup.ticket.waiter;
    this.requestReadAt = ports.clock.now();
    this.halfAt = this.halfFromNow();
  }

  /** How its wait ended; call it once the line kept it to its end. */
  outcome(): Taking {
    if (this.result === undefined) {
      throw new Error('the step still waits in line');
    }
    return this.result;
  }

  judge(view: LineView): Judgement {
    if (this.draining !== undefined) {
      return view.shares.length === 0 ? { kind: 'ready' } : { kind: 'waits', onReading: false };
    }
    const { readings } = this.ports.line;
    this.byTurns = view.turns !== undefined;
    this.reading = readings?.current;
    this.wasRead ||= this.reading !== undefined;
    this.verdict = this.look(view, readings?.holdingCharge);
    const { verdict } = this;
    return verdict.kind === 'go' ? { kind: 'ready' } : { kind: 'waits', onReading: verdict.kind === 'reading' || (verdict.kind === 'waits' && verdict.onReading) };
  }

  async take(): Promise<StepOutcome> {
    const { draining } = this;
    this.refused = undefined;
    if (draining === undefined) {
      return this.orWait(() => this.takeTurn());
    }
    return this.orGiveUp(draining, () => this.orWait(() => this.takeDrained(draining)));
  }

  async stillWaits(view: LineView): Promise<StepOutcome> {
    const { clock, line } = this.ports;
    const { patience } = this.setup;
    const waited = this.waited(view);
    const ready = this.draining === undefined ? this.verdict.kind === 'go' : view.shares.length === 0;
    this.refused = undefined;
    const request = await this.newRequest();
    const waitingOn = waited === undefined ? undefined : await this.takeIn(waited, view);
    this.outlast(view);
    const now = clock.now();
    const expiresAt = ticketExpiry(patience.deadline);
    if (waitingOn !== undefined || request !== undefined || (now >= this.halfAt && expiresAt !== this.waiter.expiresAt)) {
      const next: LockWaiter = { ...this.waiter, expiresAt, ...(waitingOn === undefined ? {} : { waitingOn }), ...(request === undefined ? {} : { request }) };
      if (!(await line.line.tickets.replace(this.ticket, next))) {
        await this.withdrawn();
        return 'done';
      }
      this.waiter = next;
      this.halfAt = this.halfFromNow();
    }
    if (this.isOutOfTime()) {
      await this.leave();
      this.result = { kind: 'busy', holder: this.waitedOn };
      return 'done';
    }
    // The admit file's end is a change the line hears; an own request written anew is none, yet it moves the others too.
    const again = request !== undefined ? now + 1 : ready && waited?.holder.kind !== 'admitting' ? now + RETRY_MS : Number.POSITIVE_INFINITY;
    this.due = this.nextDue(view, again);
    return 'waits';
  }

  dueAt(): number {
    return this.due;
  }

  async withdrawn(): Promise<void> {
    await this.giveUp();
    this.result = this.outOfLine();
  }

  async quit(): Promise<void> {
    await this.leave();
  }

  /** What keeps the step from its turn in `view`, judged by its last reading and, when given, the commit `charge`. */
  private look(view: LineView, charge: CommitCharge | undefined): Verdict {
    const { cpu } = this.ports;
    const { ask } = this.setup;
    const waits = (holder: LockWait, ahead: readonly LockWaiter[], onReading = false): Verdict => ({ kind: 'waits', holder, ahead, onReading });
    const cutoff = cutoffWaitOf(ask.cutoffUtc, view.now);
    if (cutoff !== undefined) {
      return waits(cutoff, []);
    }
    const place = placeInLine(view.order, this.ticket, runningSteps(view.running), view.rules, view.now);
    if (place === undefined) {
      return { kind: 'gone' };
    }
    const ahead = place.ahead.map(({ waiter }) => waiter);
    if (place.kind === 'sessionCap') {
      const running = view.running.filter(({ info, small }) => !small && info.session === this.waiter.session).map(({ info }) => info);
      return waits({ kind: 'sessionCap', cap: place.cap, running }, ahead);
    }
    const hold = holdOf(ask, view.rules);
    const holder = waitBeforeTurn(view.lock, ahead[0], mayRemoveUnknown(view)) ?? waitOnShares(this.waiter.request, hold, view.shares, (kind) => cpu?.takesEveryCore(kind) === true);
    if (holder !== undefined) {
      return waits(holder, ahead);
    }
    const gates = this.gatesOf(view, hold, charge);
    if (gates.kind === 'short') {
      return waits(gates.holder, ahead, gates.onReading);
    }
    return gates.kind === 'room' ? { ...gates, kind: 'go', hold } : gates;
  }

  /** The gates on the host: for a heavy step beside another the CPU before the memory, else the memory first; the commit charge always last. */
  private gatesOf(view: LineView, hold: Hold, charge: CommitCharge | undefined): Gates | Extract<Verdict, { readonly kind: 'reading' }> {
    const { memory, cpu } = this.ports;
    const key = cpuKeyOf(hold, view.shares);
    if (memory === undefined && (cpu === undefined || key === undefined)) {
      return { kind: 'room', startIdle: {}, endsCpuWait: false };
    }
    const { readings } = this.ports.line;
    if (readings === undefined) {
      throw new Error('a step with a gate waits in a line that has no readings of the host');
    }
    const { reading } = this;
    if (reading === undefined || (hold.kind !== 'small' && !readings.servesHeavy(reading, view.shares.filter(isHeavyShare)))) {
      return { kind: 'reading' };
    }
    const shortOfMemory = (short: MemoryShort | CommitShort | undefined, onReading: boolean): Gates | undefined => {
      const basis = this.setup.ask.need?.basis;
      return short === undefined ? undefined : { kind: 'short', holder: { ...short, ...(basis === undefined ? {} : { basis }), shares: view.shares }, onReading };
    };
    const reserveMb = this.heldMb();
    const free = shortOfMemory(memory?.judgeFree(reading.freeMb, reserveMb, view.shares.reduce((total, share) => total + share.reserveMb, 0), view.tabs), true);
    const besideHeavy = key === 'heavyIdleCpuPct';
    if (free !== undefined && !besideHeavy) {
      return free;
    }
    const idle = cpu === undefined || key === undefined ? undefined : besideHeavy ? { look: cpu.judge(key, reading.idlePct), endsWait: false } : this.busyLook(cpu, view, reading);
    if (idle?.look.kind === 'cpu') {
      return { kind: 'short', holder: { ...idle.look, running: besideHeavy ? view.shares.filter(isHeavyShare) : [] }, onReading: true };
    }
    const short = free ?? shortOfMemory(memory?.judgeCommit(charge, reserveMb, view.tabs), false);
    if (short !== undefined) {
      return short;
    }
    return { kind: 'room', ...(memory === undefined ? {} : { freeMb: reading.freeMb }), startIdle: cpu?.startIdleOf(idle?.look) ?? {}, endsCpuWait: idle?.endsWait === true };
  }

  /**
   * The CPU for a step with no other heavy one beside it. The line waits at most the gate's `busyWaitMs` in all, then its
   * steps go in for a while whatever is idle, fitted to the cores that are. An idle moment does not end that pass, as the
   * next step on a busy host would else wait all over again.
   */
  private busyLook(cpu: CpuGate, view: LineView, reading: HostReading): { readonly look: CpuLook; readonly endsWait: boolean } {
    const lineSince = standingSince(view.cpuSince, cpu.busyWaitMs, view.now);
    const since = lineSince ?? this.cpuWaitSince;
    const look = cpu.judge('busyIdleCpuPct', reading.idlePct);
    if (since !== undefined && view.now - since >= cpu.busyWaitMs) {
      return { look: look.kind === 'room' ? look : { kind: 'room', idlePct: look.idlePct }, endsWait: false };
    }
    return { look, endsWait: look.kind === 'room' && lineSince !== undefined };
  }

  /** Takes the turn the last look gave it. The commit charge, a slow read, comes before the admit file is claimed. */
  private async takeTurn(): Promise<StepOutcome> {
    const { admit, line, memory } = this.ports;
    const charge = memory === undefined ? undefined : await line.readings?.readCharge();
    const claim = this.byTurns ? await admit.claim(this.waiter.id) : undefined;
    if (this.byTurns && claim === undefined) {
      this.refused = { holder: { kind: 'admitting' }, ahead: [] };
      return 'waits';
    }
    const release = async (): Promise<void> => (claim === undefined ? undefined : admit.release(claim));
    let taken: Taken | undefined;
    try {
      taken = await this.takeHold(charge);
    } catch (error) {
      await release().catch(() => undefined);
      throw error;
    }
    if (taken === undefined) {
      await release();
      return this.result === undefined ? 'waits' : 'done';
    }
    const held = taken;
    return this.orGiveUp(held, async () => {
      await release();
      return this.settleIn(held);
    });
  }

  /** Judges the step once more on files read now, and takes the lock or a share when it may; undefined when it may not after all. */
  private async takeHold(charge: CommitCharge | undefined): Promise<Taken | undefined> {
    const { line } = this.ports;
    const view = await line.viewToTake();
    // The team may have given the line class turns since the last look: the next one claims the admit file for them.
    if (view === undefined || (view.turns !== undefined && !this.byTurns)) {
      return undefined;
    }
    const verdict = this.look(view, charge);
    if (verdict.kind === 'gone') {
      this.result = this.outOfLine();
      return undefined;
    }
    const keepTurns = async (step: OpenCharge | undefined): Promise<void> => {
      if (view.turns !== undefined) {
        await line.turns.keep(view.turns.look, view.turns.waiting, step);
      }
    };
    const took = verdict.kind === 'go' ? await this.hold(view, verdict) : undefined;
    if (took?.kind !== 'taken') {
      this.refused = took !== undefined ? { holder: took.holder, ahead: [] } : verdict.kind === 'waits' ? verdict : undefined;
      await keepTurns(undefined);
      return undefined;
    }
    return this.orGiveUp(took, async () => {
      await keepTurns(this.openCharge());
      if (verdict.kind === 'go' && verdict.endsCpuWait) {
        await line.cpuWait.end();
      }
      return took;
    });
  }

  /** Takes the lock for a step that takes the whole host, else a share of it. */
  private async hold(view: LineView, { hold, freeMb, startIdle }: Go): Promise<Look> {
    const { line, holds } = this.ports;
    const { waiter } = this;
    const holder = this.holderOf(this.setup.ask.back);
    if (hold.kind === 'whole') {
      const took = await holds.takeLock(waiter, mayRemoveUnknown(view), holder);
      if (took.kind !== 'taken') {
        return took;
      }
      line.line.tookLock(stored(took.lock));
      line.letIn(took.lock.id, true);
      return { ...took, ...startIdle };
    }
    const { lock } = line.line;
    if (lock.kind === 'unknown') {
      await holds.removeUnknown(lock.text);
    }
    const heavy = hold.kind === 'heavy';
    const share: HostShare = {
      ...holds.newLock(waiter, holder),
      reserveMb: this.heldMb(),
      ...(heavy ? { heavy: true } : {}),
      ...(waiter.request === undefined ? {} : { request: waiter.request }),
    };
    await line.line.shares.add(`${share.id}.json`, share);
    line.letIn(share.id, heavy);
    return { kind: 'taken', lock: share, sharing: { ...(freeMb === undefined ? {} : { freeMb }), others: view.shares, heavy }, ...startIdle };
  }

  /** From a hold just taken to the step's run: with the whole host, once no step shares it any more. */
  private async settleIn(taken: Taken): Promise<StepOutcome> {
    if (taken.sharing === undefined) {
      // A share written while the lock was being taken is in no earlier read.
      const view = await this.ports.line.viewToTake();
      if (view === undefined || view.shares.length > 0) {
        this.draining = taken;
        return 'waits';
      }
    }
    return this.commit(taken);
  }

  /** Runs on the whole host once the steps that shared it ended, its lock renewed so that it gets its whole time. */
  private async takeDrained(taken: Taken): Promise<StepOutcome> {
    const { line, holds } = this.ports;
    const view = await line.viewToTake();
    if (view === undefined || view.shares.length > 0) {
      return 'waits';
    }
    const lock = await holds.renew(taken.lock);
    line.line.tookLock(stored(lock));
    return this.commit({ ...taken, lock });
  }

  /** Removes its own ticket to run: a withdraw that removed it first wins, and the hold is given up. */
  private async commit(taken: Taken): Promise<StepOutcome> {
    if (await this.ports.line.line.tickets.drop(this.ticket)) {
      this.result = taken;
    } else {
      await this.ports.holds.drop(taken.lock.id);
      this.result = this.outOfLine();
    }
    this.draining = undefined;
    return 'done';
  }

  /** What it waits on after this look; undefined when that says nothing new of its wait, as a reading is due or a file was refused. */
  private waited(view: LineView): Waited | undefined {
    if (this.draining !== undefined) {
      return view.shares.length === 0 ? undefined : { holder: { kind: 'draining', shares: view.shares }, ahead: [] };
    }
    return this.verdict.kind === 'waits' ? this.verdict : this.verdict.kind === 'go' ? this.refused : undefined;
  }

  /** Takes in what it waits on: reports a new cause, and moves the end of its wait when the line moved or the cutoff holds it. */
  private async takeIn({ holder, ahead }: Waited, view: LineView): Promise<LockWaiter['waitingOn']> {
    const { clock, cpu, line } = this.ports;
    const { patience, reports } = this.setup;
    const now = clock.now();
    this.waitedOn = holder;
    if (holder.kind === 'cutoff') {
      patience.holdUntil(holder.until);
    } else {
      patience.look(standingBehind(ahead, holder), now);
    }
    if (holder.kind === 'cpu' && holder.key === 'busyIdleCpuPct' && cpu !== undefined) {
      this.cpuWaitSince ??= now;
      if (standingSince(view.cpuSince, cpu.busyWaitMs, now) === undefined) {
        await line.cpuWait.begin(this.cpuWaitSince);
      }
    }
    return reports.report(holder, ahead.length, arrivedAfterOwn(ahead, this.waiter), now);
  }

  /** Starts the wait of a step that outlasts the running ones again once half of it is gone while a step runs. */
  private outlast(view: LineView): void {
    const { ask, patience } = this.setup;
    const now = this.ports.clock.now();
    // While it drains, its own lock is among the running; the steps it waits for are the shares.
    const othersRun = view.running.some(({ info }) => info.id !== this.waiter.id);
    if (ask.outlastRunning === true && othersRun && patience.halfGone(now)) {
      patience.startAgain(now);
    }
  }

  /** Its line request when the task's place in line changed since it was last read, at most once each {@link REQUEST_AGE_MS}. */
  private async newRequest(): Promise<TicketRequest | undefined> {
    const { clock, requests } = this.ports;
    const held = this.waiter.request;
    if (this.draining !== undefined || requests === undefined || held?.task === undefined || clock.now() - this.requestReadAt < REQUEST_AGE_MS) {
      return undefined;
    }
    this.requestReadAt = clock.now();
    let current: LineRequest;
    try {
      current = await requests.current(held);
    } catch (error) {
      if (isTransientFileError(error)) {
        return undefined;
      }
      throw error;
    }
    if (sameLinePlace(held, current)) {
      return undefined;
    }
    const { needMb, heavy, exclusive, maxRunMinutes, run, repo } = held;
    // The register knows the task's place in line, not what its step said of itself when it joined.
    return { ...current, needMb, heavy, exclusive, ...(maxRunMinutes === undefined ? {} : { maxRunMinutes }), ...(run === undefined ? {} : { run }), ...(repo === undefined ? {} : { repo }) };
  }

  /**
   * Whether its wait ran out. Never before the host was read once, and for {@link LAST_READING_MS} not while no
   * reading may judge it, so a step that may not wait still gets one true look and its refusal names a cause.
   */
  private isOutOfTime(): boolean {
    const now = this.ports.clock.now();
    const { deadline } = this.setup.patience;
    if (this.draining !== undefined) {
      return Math.min(deadline, Date.parse(this.draining.lock.expiresAt)) <= now;
    }
    if (this.verdict.kind === 'reading') {
      return this.wasRead && deadline + LAST_READING_MS <= now;
    }
    return deadline <= now;
  }

  /** The next time that may change what it finds though no file does. */
  private nextDue(view: LineView, again: number): number {
    const now = this.ports.clock.now();
    const { ask, patience } = this.setup;
    const cutoff = queueCutoffSpan(now, ask.cutoffUtc);
    // Half the wait matters only to a wait that may start again then, or to a ticket that must say a later end.
    const looksAtHalf = ask.outlastRunning === true || ticketExpiry(patience.deadline) !== this.waiter.expiresAt;
    const times = [
      again,
      looksAtHalf ? this.halfAt : undefined,
      patience.deadline,
      patience.deadline + LAST_READING_MS,
      view.removeUnknownAt,
      this.ports.line.readings?.chargeHoldsUntil,
      cutoff?.from,
      cutoff?.to,
      this.draining === undefined ? undefined : Date.parse(this.draining.lock.expiresAt),
    ];
    return Math.min(...times.filter((at) => at !== undefined).filter((at) => at > now));
  }

  private halfFromNow(): number {
    const now = this.ports.clock.now();
    return now + (this.setup.patience.deadline - now) / 2;
  }

  /** How a step whose ticket left the line without it ended: out of time once the ticket's own end passed, else withdrawn. */
  private outOfLine(): Taking {
    const expired = Date.parse(this.waiter.expiresAt) <= this.ports.clock.now();
    return expired ? { kind: 'busy', holder: this.waitedOn } : { kind: 'withdrawn' };
  }

  private async leave(): Promise<void> {
    try {
      await this.giveUp();
    } finally {
      await this.ports.line.line.tickets.drop(this.ticket);
    }
  }

  /** Gives up the lock it holds while it waits for the shares to end. */
  private async giveUp(): Promise<void> {
    const { draining } = this;
    if (draining !== undefined) {
      this.draining = undefined;
      await this.ports.holds.drop(draining.lock.id);
    }
  }

  /**
   * Runs `go` for the hold `taken` and gives the hold up when it throws: its step never runs, and a hold naming a live
   * process would else keep every step out until it expires. A giving up that fails too leaves the hold to its expiry.
   */
  private async orGiveUp<T>(taken: Taken, go: () => Promise<T>): Promise<T> {
    try {
      return await go();
    } catch (error) {
      this.draining = undefined;
      await this.ports.holds.drop(taken.lock.id).catch(() => false);
      throw error;
    }
  }

  /** A file refused for a moment says nothing of the step's place, so its wait goes on until it runs out. */
  private async orWait(go: () => Promise<StepOutcome>): Promise<StepOutcome> {
    try {
      return await go();
    } catch (error) {
      if (!isTransientFileError(error) || this.setup.patience.deadline <= this.ports.clock.now()) {
        throw error;
      }
      return 'waits';
    }
  }

  /** The MB held for the step while it runs. */
  private heldMb(): number {
    return this.setup.ask.need?.reserveMb ?? this.ports.memory?.config.heavyReserveMb ?? 0;
  }

  /** A step taking back its share is held by its own process, not the command that asks for it, with the ms it was away until now. */
  private holderOf(back: StepBack | undefined): StepHolder {
    if (back === undefined) {
      return { pid: this.ports.pid };
    }
    const since = back.awayAt === undefined ? 0 : Math.max(0, this.ports.clock.now() - back.awayAt);
    return { pid: back.pid, awayMs: back.awayMs + since, ...(back.asked === undefined ? {} : { asked: back.asked }) };
  }

  /** The charge its turn opens for its class; none for a ticket with no request, as only a request names the class's percent. */
  private openCharge(): OpenCharge | undefined {
    const { id, request } = this.waiter;
    if (request === undefined) {
      return undefined;
    }
    const at = new Date(this.ports.clock.now()).toISOString();
    return { ticket: id, class: request.class, pct: request.classPct, at, minutes: this.setup.ask.need?.expectedMinutes ?? DEFAULT_EXPECTED_MINUTES };
  }
}

/** Whether the first in line may take a lock file that is no lock for one left behind. */
function mayRemoveUnknown({ now, removeUnknownAt }: LineView): boolean {
  return removeUnknownAt !== undefined && now >= removeUnknownAt;
}
