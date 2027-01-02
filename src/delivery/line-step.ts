import type { Clock } from '../core/lock.ts';
import { isTransientFileError } from '../core/retry.ts';
import type { AdmitFile } from './admit-file.ts';
import { placeInLine } from './admission.ts';
import { DEFAULT_EXPECTED_MINUTES, type OpenCharge } from './class-turns.ts';
import type { CommitCharge } from './memory.ts';
import { cappedAt, type CpuGate, type StartIdleCpu } from './cpu.ts';
import { heavyStart, LIGHT_START, type CeilingFull, type CpuReading, type CpuStart, type StartCeiling } from './cpu-ceiling.ts';
import { isBefore, type HeldWakes, type StartPlace } from './held-wakes.ts';
import type { HostLine, LineView } from './host-line.ts';
import type { AwayAsk, HostLockInfo, HostShare, LockWait, LockWaiter, Look, StepAsk, StepBack, Taking, TicketRequest, WaitReports } from './host-lock.ts';
import { READING_EVERY_MS, SHARE_START_MS, type HostReading } from './host-readings.ts';
import type { Judgement, KeptStep, StepOutcome } from './line-keeper.ts';
import { arrivedAfterOwn, cutoffWaitOf, runningSteps, sameLinePlace, ticketExpiry } from './line-order.ts';
import type { LineTicket } from './line-state.ts';
import { isHeavyShare, stored } from './lock-records.ts';
import { FREE_READS, READ_GAP_MS, type CommitShort, type MemoryGate, type MemoryShort } from './memory-gate.ts';
import { standingBehind, waitsForCpu, type Patience } from './patience.ts';
import type { LineRequest, RequestSource } from './process-request.ts';
import { queueCutoffSpan } from './schedule.ts';
import { holdOf, isBesideHeavy, waitBeforeTurn, waitOnShares, type Hold } from './turn.ts';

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

/** A {@link Taking} that took the lock or a share, or let a light step start with neither. */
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
  /** Starts the light step of `waiter` as one that stepped away, with `reserveMb` held for it once it comes back. */
  startAway(waiter: LockWaiter, reserveMb: number): Promise<HostLockInfo>;
  /** Gives up what {@link startAway} wrote for `id`, whose step never ran. */
  dropAway(id: string): Promise<boolean>;
}

export interface LineStepPorts {
  /** With readings when `memory`, `cpu` or `ceiling` is given. */
  readonly line: HostLine;
  readonly admit: AdmitFile;
  readonly holds: StepHolds;
  readonly clock: Clock;
  /** This process. */
  readonly pid: number;
  readonly memory?: MemoryGate | undefined;
  readonly cpu?: CpuGate | undefined;
  /** The CPU ceiling every step passes as it starts; left out, a full host holds none. */
  readonly ceiling?: StartCeiling | undefined;
  /** The wakes the ceiling holds: those more urgent than a step go before it. */
  readonly heldWakes?: Pick<HeldWakes, 'releaseAhead' | 'places'> | undefined;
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

/** What the CPU ceiling must let in, under the admit file, before the step may take its hold. */
interface Admission {
  readonly ceiling: StartCeiling;
  readonly load: CpuReading;
  readonly start: CpuStart;
}

/** How a step would start on the host: what it is told of the idle CPU, and its admission, undefined when it needs none. */
interface Entry {
  readonly startIdle: StartIdleCpu;
  readonly admission: Admission | undefined;
}

/** What a step finds when it is judged. */
type Verdict =
  | ({ readonly kind: 'waits'; readonly onReading: boolean } & Waited)
  /** No reading of the host it may be judged by now. */
  | { readonly kind: 'reading' }
  /** Its ticket left the line. */
  | { readonly kind: 'gone' }
  | ({ readonly kind: 'go'; readonly hold: Hold; readonly freeMb?: number } & Entry);

type Go = Extract<Verdict, { readonly kind: 'go' }>;

/** What the gates find: room, with what the start is told of it, or what the step waits on. */
type Gates = ({ readonly kind: 'room'; readonly freeMb?: number } & Entry) | { readonly kind: 'short'; readonly holder: LockWait; readonly onReading: boolean };

/**
 * One step in a host lock's line, from its ticket to its hold on the host. It is judged from memory at each look and
 * takes its turn on files read then, under the admit file when the line has class turns or the CPU ceiling must let it
 * in. A step that takes the whole host holds the lock first, then waits for the steps sharing the host to end, and asks
 * the ceiling only then, as they may be what keeps the CPU busy. {@link outcome} says how its wait ended.
 */
export class LineStep implements KeptStep<LineView> {
  readonly ticket: string;
  readonly stop: AbortSignal | undefined;
  private readonly ports: LineStepPorts;
  private readonly setup: LineStepSetup;
  /** The ceiling while it is on. */
  private readonly ceiling: StartCeiling | undefined;
  private waiter: LockWaiter;
  private result: Taking | undefined;
  /** The lock it took, while steps still share the host. */
  private draining: Taken | undefined;
  /** When half the time of the lock it drains under is gone: a wait for the CPU has no end, so the lock is renewed then. */
  private lockHalfAt = Number.POSITIVE_INFINITY;
  /** Whether the ceiling let it in when it took its hold; a step that took the lock beside shares asks once they ended. */
  private passedCeiling = false;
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
  /** The reading it last looked at the held wakes on: one look for each is enough. */
  private wakesSeenOn: HostReading | undefined;
  private requestReadAt: number;
  /** When half the wait its ticket says is gone: a later end is written then, not at each move of the line. */
  private halfAt: number;
  private due = Number.POSITIVE_INFINITY;

  constructor(ports: LineStepPorts, setup: LineStepSetup) {
    this.ports = ports;
    this.setup = setup;
    this.ticket = setup.ticket.name;
    this.stop = setup.stop;
    this.ceiling = ports.ceiling?.off === true ? undefined : ports.ceiling;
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
    const { readings } = this.ports.line;
    this.byTurns = view.turns !== undefined;
    this.reading = readings?.current;
    this.wasRead ||= this.reading !== undefined;
    this.verdict = this.draining === undefined ? this.look(view, readings?.holdingCharge) : this.lookDrained(view);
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
    const waited = this.waited();
    const ready = this.verdict.kind === 'go';
    const onFullHost = waited?.holder.kind === 'full';
    this.refused = undefined;
    const request = await this.newRequest();
    const waitingOn = waited === undefined ? undefined : this.takeIn(waited);
    this.outlast(view);
    if (onFullHost) {
      await this.orLater(() => this.renewInTime());
    }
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
    if (onFullHost) {
      await this.orLater(() => this.releaseMoreUrgent(view));
    }
    // The admit file's end is a change the line hears; an own request written anew is none, yet it moves the others too.
    const again = request !== undefined ? now + 1 : ready && waited?.holder.kind !== 'admitting' ? now + RETRY_MS : Number.POSITIVE_INFINITY;
    this.due = this.nextDue(view, again);
    return 'waits';
  }

  dueAt(): number {
    return this.due;
  }

  isPastDeadline(): boolean {
    const now = this.ports.clock.now();
    return this.setup.patience.deadline <= now || this.isLockOver(now);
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
    const cutoff = cutoffWaitOf(ask.cutoffUtc, view.now);
    if (cutoff !== undefined) {
      return waitsOn(cutoff, []);
    }
    const place = placeInLine(view.order, this.ticket, runningSteps(view.running), view.rules, view.now);
    if (place === undefined) {
      return { kind: 'gone' };
    }
    const ahead = place.ahead.map(({ waiter }) => waiter);
    if (place.kind === 'sessionCap') {
      const running = view.running.filter(({ info, small }) => !small && info.session === this.waiter.session).map(({ info }) => info);
      return waitsOn({ kind: 'sessionCap', cap: place.cap, running }, ahead);
    }
    const hold = holdOf(ask, view.rules);
    // A light step starts beside whatever holds the host, so only the light ones ahead of it are in its way.
    const lock = hold.kind === 'away' ? undefined : view.lock;
    const holder = waitBeforeTurn(lock, ahead[0], mayRemoveUnknown(view)) ?? waitOnShares(this.waiter.request, hold, view.shares, (kind) => cpu?.takesEveryCore(kind) === true);
    if (holder !== undefined) {
      return waitsOn(holder, ahead);
    }
    const gates = this.gatesOf(view, hold, charge);
    if (gates.kind === 'short') {
      return waitsOn(gates.holder, ahead, gates.onReading);
    }
    return gates.kind === 'room' ? { ...gates, kind: 'go', hold } : gates;
  }

  /** What keeps a step that holds the lock from its run: the steps still sharing the host, then the CPU ceiling unless it let the step in before. */
  private lookDrained(view: LineView): Verdict {
    const { ceiling, reading } = this;
    if (view.shares.length > 0) {
      return waitsOn({ kind: 'draining', shares: view.shares }, []);
    }
    const hold: Hold = { kind: 'whole' };
    if (ceiling === undefined || this.passedCeiling) {
      return { kind: 'go', hold, startIdle: {}, admission: undefined };
    }
    // Whether the reading serves a heavy step is not asked: this one itself counts as let in and not begun, so none would.
    if (reading === undefined) {
      return { kind: 'reading' };
    }
    const entry = this.entryOn(ceiling, reading, hold);
    const full = fullFor(entry.admission, view);
    return full === undefined ? { kind: 'go', hold, ...entry } : waitsOn(full, [], true);
  }

  /**
   * The gates on the host: for a heavy step beside another the idle CPU before the memory, else the memory first; then the
   * CPU ceiling; the commit charge, a slow read, always last. A light step takes no memory yet, so only the ceiling holds it.
   */
  private gatesOf(view: LineView, hold: Hold, charge: CommitCharge | undefined): Gates | Extract<Verdict, { readonly kind: 'reading' }> {
    const { cpu } = this.ports;
    const memory = hold.kind === 'away' ? undefined : this.ports.memory;
    const besideHeavy = cpu !== undefined && isBesideHeavy(hold, view.shares);
    // The steps still sharing the host may be what keeps its CPU busy: a step that takes it whole asks once they ended.
    const ceiling = hold.kind === 'whole' && view.shares.length > 0 ? undefined : this.ceiling;
    if (memory === undefined && !besideHeavy && ceiling === undefined) {
      return { kind: 'room', startIdle: {}, admission: undefined };
    }
    const { readings } = this.ports.line;
    if (readings === undefined) {
      throw new Error('a step with a gate waits in a line that has no readings of the host');
    }
    const { reading } = this;
    if (reading === undefined || (!isLightStart(hold) && !readings.servesHeavy(reading, view.shares.filter(isHeavyShare)))) {
      return { kind: 'reading' };
    }
    const shortOfMemory = (short: MemoryShort | CommitShort | undefined, onReading: boolean): Gates | undefined => {
      const basis = this.setup.ask.need?.basis;
      return short === undefined ? undefined : { kind: 'short', holder: { ...short, ...(basis === undefined ? {} : { basis }), shares: view.shares }, onReading };
    };
    const reserveMb = this.heldMb();
    const free = shortOfMemory(memory?.judgeFree(reading.freeMb, reserveMb, view.shares.reduce((total, share) => total + share.reserveMb, 0), view.tabs), true);
    if (free !== undefined && !besideHeavy) {
      return free;
    }
    const idle = besideHeavy ? cpu.judge(reading.idlePct) : undefined;
    if (idle?.kind === 'cpu') {
      return { kind: 'short', holder: { ...idle, running: view.shares.filter(isHeavyShare) }, onReading: true };
    }
    if (free !== undefined) {
      return free;
    }
    const entry: Entry = ceiling === undefined ? { startIdle: {}, admission: undefined } : this.entryOn(ceiling, reading, hold);
    const full = fullFor(entry.admission, view);
    if (full !== undefined) {
      return { kind: 'short', holder: full, onReading: true };
    }
    const short = shortOfMemory(memory?.judgeCommit(charge, reserveMb, view.tabs), false);
    if (short !== undefined) {
      return short;
    }
    // Beside another heavy step the fit comes from the pair of reads that step was just judged by; the cap holds either way.
    const startIdle = besideHeavy ? cappedAt(cpu.startIdleOf(idle), ceiling?.workerCap()) : entry.startIdle;
    return { kind: 'room', ...(memory === undefined ? {} : { freeMb: reading.freeMb }), startIdle, admission: entry.admission };
  }

  /**
   * How the step starts by the ceiling's part of `reading`: fitted to the cores idle then, a heavy one never to more than
   * the ceiling leaves room for, so its runner alone does not fill the host; and counted at that many. A step taking back
   * its share was let in when it first started, so it is fitted and never held.
   */
  private entryOn(ceiling: StartCeiling, { load }: HostReading, hold: Hold): Entry {
    const fitted = load.kind === 'measured' ? this.ports.cpu?.startIdleOf({ kind: 'room', idlePct: 100 - load.busyPct }) : undefined;
    const light = isLightStart(hold);
    const startIdle = light ? (fitted ?? {}) : cappedAt(fitted ?? {}, ceiling.workerCap());
    if (this.setup.ask.back !== undefined) {
      return { startIdle, admission: undefined };
    }
    const start = light ? LIGHT_START : heavyStart(startIdle.fit?.workers ?? ceiling.maxWorkers());
    return { startIdle, admission: { ceiling, load, start } };
  }

  /**
   * Lets the step in by the CPU ceiling, which counts it from then on; what holds it otherwise. The caller holds the admit
   * file. The held wakes more urgent than the step go first: with no room left for them there is none for the step either.
   */
  private async passCeiling(admission: Admission | undefined): Promise<CeilingFull | undefined> {
    if (admission === undefined) {
      return undefined;
    }
    const { ceiling, load, start } = admission;
    await this.ports.heldWakes?.releaseAhead(load, this.place);
    const answer = await ceiling.admit(load, start);
    if (answer.kind === 'full') {
      return answer;
    }
    this.passedCeiling = true;
    return undefined;
  }

  /**
   * Releases the held wakes more urgent than this step, which a full host holds: a heavy step may have no room where a wake
   * still has. The admit file is claimed only with such a wake held, and the wakes are listed once for each reading.
   */
  private async releaseMoreUrgent(view: LineView): Promise<void> {
    const { admit, heldWakes } = this.ports;
    const { ceiling, reading } = this;
    if (ceiling === undefined || heldWakes === undefined || reading === undefined || this.wakesSeenOn === reading) {
      return;
    }
    if (ceiling.judge(reading.load, LIGHT_START, view.starts).kind === 'full') {
      return;
    }
    const [first] = await heldWakes.places();
    if (first !== undefined && isBefore(first, this.place)) {
      const claim = await admit.claim(this.waiter.id);
      if (claim === undefined) {
        return;
      }
      try {
        await heldWakes.releaseAhead(reading.load, this.place);
      } finally {
        await admit.release(claim);
      }
    }
    this.wakesSeenOn = reading;
  }

  /** Its place among all that wait to start on the host: a step that names no priority goes after every held wake. */
  private get place(): StartPlace {
    const { request, arrivedAt } = this.waiter;
    return { urgency: request?.priority ?? Number.POSITIVE_INFINITY, since: Date.parse(arrivedAt) };
  }

  /** Whether the ceiling must let it in; a step taking back its share was let in before. */
  private get asksCeiling(): boolean {
    return this.ceiling !== undefined && this.setup.ask.back === undefined;
  }

  /** Takes the turn the last look gave it. The commit charge, a slow read, comes before the admit file is claimed. */
  private async takeTurn(): Promise<StepOutcome> {
    const { admit, line, memory } = this.ports;
    const charge = memory === undefined || this.setup.ask.light === true ? undefined : await line.readings?.readCharge();
    const claims = this.byTurns || this.asksCeiling;
    const claim = claims ? await admit.claim(this.waiter.id) : undefined;
    if (claims && claim === undefined) {
      this.refused = { holder: { kind: 'admitting' }, ahead: [] };
      return 'waits';
    }
    const release = async (): Promise<void> => (claim === undefined ? undefined : admit.release(claim));
    let taken: Taken | undefined;
    try {
      taken = await this.takeHold(charge, claims);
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
  private async takeHold(charge: CommitCharge | undefined, claimed: boolean): Promise<Taken | undefined> {
    const { line } = this.ports;
    const view = await line.viewToTake();
    // The team may have given the line class turns since the last look: the next one claims the admit file for them.
    if (view === undefined || (view.turns !== undefined && !claimed)) {
      return undefined;
    }
    this.passedCeiling = false;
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
    const took = verdict.kind === 'go' ? await this.enter(view, verdict) : undefined;
    if (took?.kind !== 'taken') {
      this.refused = took !== undefined ? { holder: took.holder, ahead: [] } : verdict.kind === 'waits' ? verdict : undefined;
      await keepTurns(undefined);
      return undefined;
    }
    return this.orGiveUp(took, async () => {
      // A light step holds nothing of the host yet: its class is charged once it comes back.
      await keepTurns(took.away === true ? undefined : this.openCharge());
      return took;
    });
  }

  /** Passes the CPU ceiling, then takes the step's hold. */
  private async enter(view: LineView, go: Go): Promise<Look> {
    const full = await this.passCeiling(go.admission);
    return full === undefined ? this.hold(view, go) : { kind: 'busy', holder: full };
  }

  /** Takes the lock for a step that takes the whole host, nothing yet for a light one, else a share of the host. */
  private async hold(view: LineView, { hold, freeMb, startIdle }: Go): Promise<Look> {
    const { line, holds } = this.ports;
    const { waiter } = this;
    if (hold.kind === 'away') {
      // The line is not told: it is no share, so the next look would call it ended and ask for a new reading.
      return { kind: 'taken', lock: await holds.startAway(waiter, this.heldMb()), away: true };
    }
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

  /** From a hold just taken to the step's run: with the whole host, once no step shares it any more and the ceiling let it in. */
  private async settleIn(taken: Taken): Promise<StepOutcome> {
    if (taken.sharing === undefined && taken.away !== true) {
      // A share written while the lock was being taken is in no earlier read.
      const view = await this.ports.line.viewToTake();
      if (view === undefined || view.shares.length > 0 || (this.asksCeiling && !this.passedCeiling)) {
        this.drainUnder(taken);
        return 'waits';
      }
    }
    return this.commit(taken);
  }

  /** Waits on, holding the lock of `taken`. */
  private drainUnder(taken: Taken): void {
    const now = this.ports.clock.now();
    this.draining = taken;
    this.lockHalfAt = now + (Date.parse(taken.lock.expiresAt) - now) / 2;
  }

  /** Runs on the whole host once the steps that shared it ended, its lock renewed so that it gets its whole time. */
  private async takeDrained(taken: Taken): Promise<StepOutcome> {
    const { line, holds } = this.ports;
    const passed = await this.passDrained(taken);
    if (passed === undefined) {
      return 'waits';
    }
    const lock = await holds.renew(passed.lock);
    line.line.tookLock(stored(lock));
    return this.commit({ ...passed, lock });
  }

  /** Judges a step that holds the lock once more on files read now; its hold, with its fit to the host, when it may run. */
  private async passDrained(taken: Taken): Promise<Taken | undefined> {
    const { admit, line } = this.ports;
    const claims = this.asksCeiling && !this.passedCeiling;
    const claim = claims ? await admit.claim(this.waiter.id) : undefined;
    if (claims && claim === undefined) {
      this.refused = { holder: { kind: 'admitting' }, ahead: [] };
      return undefined;
    }
    try {
      const view = await line.viewToTake();
      const verdict = view === undefined ? undefined : this.lookDrained(view);
      if (verdict?.kind !== 'go') {
        this.refused = verdict?.kind === 'waits' ? verdict : undefined;
        return undefined;
      }
      const full = await this.passCeiling(verdict.admission);
      if (full !== undefined) {
        this.refused = { holder: full, ahead: [] };
        return undefined;
      }
      const passed: Taken = { ...taken, ...verdict.startIdle };
      // Kept, as a later look no longer asks the ceiling and so has no fit to give.
      this.draining = passed;
      return passed;
    } finally {
      if (claim !== undefined) {
        await admit.release(claim);
      }
    }
  }

  /** Renews the lock it holds while the ceiling keeps it waiting, once half the lock's time is gone: that wait has no end. */
  private async renewInTime(): Promise<void> {
    const { clock, holds, line } = this.ports;
    const { draining } = this;
    if (draining === undefined || clock.now() < this.lockHalfAt) {
      return;
    }
    const lock = await holds.renew(draining.lock);
    line.line.tookLock(stored(lock));
    this.drainUnder({ ...draining, lock });
  }

  /** Removes its own ticket to run: a withdraw that removed it first wins, and the hold is given up. */
  private async commit(taken: Taken): Promise<StepOutcome> {
    if (await this.ports.line.line.tickets.drop(this.ticket)) {
      this.result = taken;
    } else {
      await this.release(taken);
      this.result = this.outOfLine();
    }
    this.draining = undefined;
    return 'done';
  }

  /** Gives up a hold whose step never ran. */
  private release({ lock, away }: Taken): Promise<boolean> {
    const { holds } = this.ports;
    return away === true ? holds.dropAway(lock.id) : holds.drop(lock.id);
  }

  /** What it waits on after this look; undefined when that says nothing new of its wait, as a reading is due or a file was refused. */
  private waited(): Waited | undefined {
    return this.verdict.kind === 'waits' ? this.verdict : this.verdict.kind === 'go' ? this.refused : undefined;
  }

  /** Takes in what it waits on: reports a new cause, and moves the end of its wait when the line moved or the cutoff holds it. */
  private takeIn({ holder, ahead }: Waited): LockWaiter['waitingOn'] {
    const { patience, reports } = this.setup;
    const now = this.ports.clock.now();
    this.waitedOn = holder;
    if (holder.kind === 'cutoff') {
      patience.holdUntil(holder.until);
    } else {
      patience.look(standingBehind(ahead, holder), now);
    }
    return reports.report(holder, ahead.length, arrivedAfterOwn(ahead, this.waiter), now);
  }

  /**
   * Starts the wait again once half of it is gone, for a step that waits for the host's CPU, as no step's end is due then,
   * and for one that outlasts the running ones while a step runs.
   */
  private outlast(view: LineView): void {
    const { ask, patience } = this.setup;
    const now = this.ports.clock.now();
    // While it drains, its own lock is among the running; the steps it waits for are the shares.
    const othersRun = view.running.some(({ info }) => info.id !== this.waiter.id);
    if ((waitsForCpu(this.waitedOn) || (ask.outlastRunning === true && othersRun)) && patience.halfGone(now)) {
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
   * reading may judge it, so a step that may not wait still gets one true look and its refusal names a cause. A lock it
   * holds meanwhile ends the wait with it.
   */
  private isOutOfTime(): boolean {
    const now = this.ports.clock.now();
    const { deadline } = this.setup.patience;
    if (this.isLockOver(now)) {
      return true;
    }
    if (this.verdict.kind === 'reading') {
      return this.wasRead && deadline + LAST_READING_MS <= now;
    }
    return deadline <= now;
  }

  /** Whether the lock it holds while it waits for the shares to end has run out. */
  private isLockOver(now: number): boolean {
    return this.draining !== undefined && Date.parse(this.draining.lock.expiresAt) <= now;
  }

  /** The next time that may change what it finds though no file does. */
  private nextDue(view: LineView, again: number): number {
    const now = this.ports.clock.now();
    const { ask, patience } = this.setup;
    const cutoff = queueCutoffSpan(now, ask.cutoffUtc);
    // Half the wait matters only to a wait that may start again then, or to a ticket that must say a later end.
    const looksAtHalf = ask.outlastRunning === true || waitsForCpu(this.waitedOn) || ticketExpiry(patience.deadline) !== this.waiter.expiresAt;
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
      this.draining !== undefined && this.waitedOn.kind === 'full' ? this.lockHalfAt : undefined,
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
      await this.release(taken).catch(() => false);
      throw error;
    }
  }

  /** Runs what the next look may as well do: a file refused for a moment ends no wait. */
  private async orLater(go: () => Promise<void>): Promise<void> {
    try {
      await go();
    } catch (error) {
      if (!isTransientFileError(error)) {
        throw error;
      }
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

function waitsOn(holder: LockWait, ahead: readonly LockWaiter[], onReading = false): Verdict {
  return { kind: 'waits', holder, ahead, onReading };
}

/** Whether a step that holds the host so starts as little as a tab does: many may be let in on one reading. */
function isLightStart(hold: Hold): boolean {
  return hold.kind === 'small' || hold.kind === 'away';
}

/** What the CPU ceiling holds the step with, by the starts this look read; undefined when it has room, or need not be asked. */
function fullFor(admission: Admission | undefined, { starts }: LineView): CeilingFull | undefined {
  const answer = admission?.ceiling.judge(admission.load, admission.start, starts);
  return answer?.kind === 'full' ? answer : undefined;
}

/** Whether the first in line may take a lock file that is no lock for one left behind. */
function mayRemoveUnknown({ now, removeUnknownAt }: LineView): boolean {
  return removeUnknownAt !== undefined && now >= removeUnknownAt;
}
