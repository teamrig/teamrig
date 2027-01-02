import { basename, dirname } from 'node:path';
import type { FolderChange, FolderSignals, FolderWatch } from '../core/folder-signals.ts';
import { errorCode } from '../core/guards.ts';
import type { Clock } from '../core/lock.ts';
import { isTransientFileError } from '../core/retry.ts';
import type { Timers } from '../core/timers.ts';
import type { HostReadings } from './host-readings.ts';
import type { LineLook, LineState } from './line-state.ts';
import { entryText } from './record-folder.ts';

/** How often each process the line names is asked whether it still runs: one that ends changes no file. */
export const PID_CHECK_MS = 2_000;

/** How often the line is looked at whole though no signal came: a signal can be missed, and steps age past each other. */
export const WHOLE_LOOK_MS = 30_000;

/** The same while a folder of the line cannot be watched. */
export const UNWATCHED_LOOK_MS = 2_000;

/** How long a signal waits for those that come with it: one act on the line changes several files. */
export const SIGNAL_JOIN_MS = 50;

/** The least time from the start of one look to the start of the next that a signal or a step's own time asks for. */
export const LOOK_GAP_MS = 250;

/**
 * How many looks at the whole line, or readings of the host, may fail in a row before the waits that need them end. A look
 * that failed at a file refused for a moment is none of them.
 */
const FAILURES_IN_A_ROW = 3;

/** What an act of a step came to: its wait is over, or it still waits. */
export type StepOutcome = 'done' | 'waits';

/** What a step makes of the line: it may take its turn now, or it waits, `onReading` when a new reading of the host could let it in. */
export type Judgement = { readonly kind: 'ready' } | { readonly kind: 'waits'; readonly onReading: boolean };

/**
 * A step that waits in the line. The keeper tells it when to act and runs one act at a time over all its steps; the step
 * holds its own result. `V` is the ordered line as the steps judge it.
 */
export interface KeptStep<V> {
  /** The file name of its ticket. */
  readonly ticket: string;
  /** Ends the wait when aborted. */
  readonly stop?: AbortSignal | undefined;
  /** Whether it may take its turn, from memory alone. */
  judge(view: V): Judgement;
  /** Takes its turn, judging again on files read now; `waits` when it may not after all. */
  take(): Promise<StepOutcome>;
  /** Called at the end of each look it still waits after: it tells why, renews its ticket, and ends a wait that ran out. */
  stillWaits(view: V): Promise<StepOutcome>;
  /** When it must be judged again though nothing changed, in ms; infinity for never. Later than now after {@link stillWaits}. */
  dueAt(): number;
  /** Whether the time it may wait is over: asked after a look that failed, as {@link stillWaits} is not called then. */
  isPastDeadline(): boolean;
  /** Its ticket is gone, as another process withdrew it: its wait is over. */
  withdrawn(): Promise<void>;
  /** Its wait ends by its `stop` or an error: it leaves the line and gives up what it holds. */
  quit(): Promise<void>;
}

export interface LineKeeperPorts<V> {
  /** The lock file the line is for. */
  readonly path: string;
  /** The names beside the lock whose change may let a step take the turn it could not: the file that guards a turn. */
  readonly beside: readonly string[];
  readonly line: LineState;
  readonly signals: FolderSignals;
  readonly timers: Timers;
  readonly clock: Clock;
  /** Whether a process still runs. */
  alive(pid: number): boolean;
  readonly readings: Pick<HostReadings, 'dueInMs' | 'take'>;
  /** Puts the line in order. `whole` reads the rules it goes by again, the first time always; `change` uses the last ones. */
  order(look: 'whole' | 'change'): Promise<V>;
  /** Tells a trouble of the keeper's own. */
  tell(text: string): void;
}

/**
 * Keeps all steps of this process that wait in one host lock's line. It hears changes by folder signals and looks once
 * per change for all of them, so a line where nothing moves costs a check of its processes each 2 s and a whole look
 * each 30 s, however many steps wait. With no step waiting, it holds no watch and no timer.
 */
export class LineKeeper<V> {
  private readonly ports: LineKeeperPorts<V>;
  private watchkeeping: Watchkeeping<V> | undefined;

  constructor(ports: LineKeeperPorts<V>) {
    this.ports = ports;
  }

  /** Keeps `step`, whose ticket is in the line, until its wait is over; rejects with what ended it otherwise. */
  keep(step: KeptStep<V>): Promise<void> {
    this.watchkeeping ??= new Watchkeeping(this.ports, () => {
      this.watchkeeping = undefined;
    });
    return this.watchkeeping.keep(step);
  }
}

/** A step being kept, with how its promise ends. */
interface Kept<V> {
  readonly step: KeptStep<V>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  /** Set once its wait must end with an error: the next round ends it. */
  ending: { readonly error: unknown } | undefined;
}

/** What the next look is for. */
interface Ask {
  /** Compare every file's stamp, not only the files the signals named. */
  readonly stamps: boolean;
  /** A whole look: every stamp, a new watch, the rules read again. */
  readonly whole: boolean;
  /** Judge the steps though the files show no change. */
  readonly forced: boolean;
}

const NO_ASK: Ask = { stamps: false, whole: false, forced: false };

/** One stretch of time in which at least one step waits. Its looks run one at a time; what is asked meanwhile shares the next. */
class Watchkeeping<V> {
  private readonly ports: LineKeeperPorts<V>;
  private readonly onOver: () => void;
  private readonly lockFolder: string;
  private readonly lockName: string;
  private readonly beside: ReadonlySet<string>;
  private readonly steps = new Set<Kept<V>>();
  /** The steps last judged ready that did not start. */
  private couldStart: ReadonlySet<Kept<V>> = new Set();
  /** The steps a new reading of the host could let in. */
  private onReading: ReadonlySet<Kept<V>> = new Set();

  private next: Ask = { stamps: true, whole: true, forced: true };
  private asked = false;
  private looking = false;
  private callOff: () => void = () => {};
  private watch: FolderWatch | undefined;

  private changes: FolderChange[] = [];
  private besideHeard = false;
  /** When the first signal not looked at yet came. */
  private signalAt: number | undefined;

  private lookedAt: number;
  private wholeAt: number;
  /** True when the last look failed, or a file of the line could not be read or removed in it. */
  private failing = false;
  private readonly lookFailures = new FailuresInARow();
  private readonly deadPids: DeadPids;

  private reading = false;
  /** True from a reading that failed to the next whole look: it would be due again at once. */
  private readingsHeld = false;
  private readonly readingFailures = new FailuresInARow();
  private readonly told = new Set<string>();
  /** True from the start of a whole look until the line is put in order by rules read anew: a look may fail before that. */
  private rulesDue = true;

  constructor(ports: LineKeeperPorts<V>, onOver: () => void) {
    this.ports = ports;
    this.onOver = onOver;
    this.lockFolder = dirname(ports.path);
    this.lockName = basename(ports.path);
    this.beside = new Set(ports.beside);
    const now = ports.clock.now();
    this.lookedAt = now;
    this.wholeAt = now;
    this.deadPids = new DeadPids(ports);
  }

  keep(step: KeptStep<V>): Promise<void> {
    return new Promise((resolve, reject) => {
      const { stop } = step;
      const onStop = (): void => {
        kept.ending = { error: stop?.reason };
        this.lookNow({});
      };
      const settled = (end: () => void): void => {
        stop?.removeEventListener('abort', onStop);
        end();
      };
      const kept: Kept<V> = {
        step,
        resolve: () => settled(resolve),
        reject: (error) => settled(() => reject(error)),
        ending: stop?.aborted === true ? { error: stop.reason } : undefined,
      };
      stop?.addEventListener('abort', onStop, { once: true });
      this.steps.add(kept);
      this.lookNow({ forced: true });
    });
  }

  private ask(ask: Partial<Ask>): void {
    this.asked = true;
    this.next = joined(this.next, ask);
  }

  private lookNow(ask: Partial<Ask>): void {
    this.ask(ask);
    if (!this.looking) {
      void this.run();
    }
  }

  private async run(): Promise<void> {
    this.looking = true;
    this.callOff();
    while (this.asked && this.steps.size > 0) {
      this.asked = false;
      await this.look();
    }
    this.looking = false;
    if (this.steps.size === 0) {
      this.watch?.close();
      this.onOver();
      return;
    }
    this.readWhenDue();
    this.setTimer();
  }

  private hear(change: FolderChange): void {
    if (change.folder === this.lockFolder && change.name !== this.lockName) {
      if (change.name !== undefined && !this.countsBeside(change.name)) {
        return;
      }
      this.besideHeard = true;
    }
    this.changes.push(change);
    this.signalAt ??= this.ports.clock.now();
    if (!this.looking) {
      this.setTimer();
    }
  }

  /** Whether a change of `name`, beside the lock, may move a step: each turn on the host changes the file that guards it. */
  private countsBeside(name: string): boolean {
    return this.beside.has(name) && (this.looking || this.couldStart.size > 0);
  }

  /** The one timer, for whatever comes first. */
  private setTimer(): void {
    this.callOff();
    const { deadPids, ports } = this;
    const waits = [deadPids.dueInMs(), this.wholeDueInMs(), this.stepDueInMs(), this.signalDueInMs(), this.readingIsWanted() ? ports.readings.dueInMs() : Infinity];
    this.callOff = ports.timers.after(Math.max(0, Math.min(...waits)), () => this.wake());
  }

  private wake(): void {
    if (this.wholeDueInMs() === 0) {
      this.ask({ whole: true, forced: true });
    }
    if (this.stepDueInMs() === 0) {
      this.ask({ forced: true });
    }
    if (this.signalDueInMs() === 0) {
      this.ask({});
    }
    if (this.deadPids.dueInMs() === 0) {
      if (this.deadPids.findNew()) {
        this.ask({ forced: true });
      } else if (this.failing) {
        // Not forced: once the files can be read again, the refresh itself tells a change.
        this.ask({});
      }
    }
    if (this.asked) {
      void this.run();
      return;
    }
    this.readWhenDue();
    this.setTimer();
  }

  private wholeDueInMs(): number {
    const watched = this.watch !== undefined && this.watch.unwatched().length === 0;
    return leftOf(this.wholeAt, watched ? WHOLE_LOOK_MS : UNWATCHED_LOOK_MS, this.ports.clock);
  }

  private stepDueInMs(): number {
    const dueAt = Math.min(...[...this.steps].map(({ step }) => step.dueAt()));
    return Math.max(0, dueAt - this.ports.clock.now(), leftOf(this.lookedAt, this.failing ? PID_CHECK_MS : LOOK_GAP_MS, this.ports.clock));
  }

  private signalDueInMs(): number {
    const { clock } = this.ports;
    return this.signalAt === undefined ? Infinity : Math.max(leftOf(this.signalAt, SIGNAL_JOIN_MS, clock), leftOf(this.lookedAt, LOOK_GAP_MS, clock));
  }

  /** One look at the line. It never throws: what fails is told, and tried again. */
  private async look(): Promise<void> {
    const ask = this.next;
    this.next = NO_ASK;
    this.lookedAt = this.ports.clock.now();
    let old: FolderWatch | undefined;
    try {
      if (ask.whole) {
        this.wholeAt = this.lookedAt;
        this.rulesDue = true;
        this.readingsHeld = false;
        // The new watch is open before the stamps are compared and the old one closes after, so no change falls between.
        old = this.watch;
        this.watch = old === undefined ? undefined : this.openWatch();
      }
      await this.rounds(ask);
      this.lookFailures.clear();
    } catch (error) {
      this.lookFailed(error, ask);
    } finally {
      old?.close();
    }
    if (this.steps.size > 0 && this.watch === undefined) {
      // Only a step that must wait opens the watch, then looks once more: the line may have changed before it was open.
      this.watch = this.openWatch();
      this.ask({ stamps: true });
    }
  }

  private openWatch(): FolderWatch {
    return this.ports.signals.watch(this.ports.line.folders(), (change) => this.hear(change));
  }

  private lookFailed(error: unknown, ask: Ask): void {
    this.failing = true;
    // Kept for the look that comes next, not asked for now: at once it would fail the same way.
    this.next = joined(this.next, { stamps: true, forced: true });
    const text = `the line of ${this.ports.path} could not be looked at (${codeOf(error)})`;
    this.tellOnce(text);
    if (ask.whole && !isTransientFileError(error) && this.lookFailures.add()) {
      this.endWith(this.steps, text);
      return;
    }
    // No look gets as far as their own check while the files stay refused, so they would wait for ever.
    const late = this.staying().filter(({ step }) => step.isPastDeadline());
    if (late.length > 0) {
      this.endWith(new Set(late), text);
    }
  }

  /** Refreshes, orders and judges the line, again after each step that started or left, until none of this process's can move. */
  private async rounds(ask: Ask): Promise<void> {
    const tried = new Set<Kept<V>>();
    const besideMoved = this.besideHeard && this.couldStart.size > 0;
    // Heard later in this look, it stays for the next one: a turn refused under a file that keeps changing is not tried in a loop.
    this.besideHeard = false;
    let moved = ask.forced || ask.whole || besideMoved;
    for (let first = true; ; first = false) {
      moved = (await this.endThoseEnding()) || moved;
      if (this.steps.size === 0) {
        return;
      }
      const byStamps = first && (ask.stamps || ask.whole);
      const look = await this.refresh(byStamps);
      moved = (await this.endWithdrawn()) || moved;
      if (this.steps.size === 0 || (!look.changed && !moved)) {
        return;
      }
      const view = await this.ports.order(this.rulesDue ? 'whole' : 'change');
      this.rulesDue = false;
      const ready = this.judge(view);
      const turn = look.holdsStarts ? undefined : ready.find((kept) => !tried.has(kept));
      if (turn !== undefined) {
        tried.add(turn);
        await this.act(turn, () => turn.step.take());
        moved = true;
      } else {
        moved = await this.tellWaiting(view);
      }
      if (!moved && !this.someEnding()) {
        return;
      }
    }
  }

  private async refresh(byStamps: boolean): Promise<LineLook> {
    const { changes } = this;
    this.changes = [];
    if (!this.besideHeard) {
      this.signalAt = undefined;
    }
    const look = await this.ports.line.refresh(byStamps ? 'stamps' : changes, new Set([...this.steps].map(({ step }) => step.ticket)));
    for (const { folder, name, code } of look.failed) {
      this.tellOnce(`${entryText(folder, name)} could not be read or removed (${code})`);
    }
    this.failing = look.failed.length > 0;
    if (!this.failing) {
      this.deadPids.actedOn();
    }
    return look;
  }

  /** The steps that may take their turn. An error of one ends its own wait alone. */
  private judge(view: V): Kept<V>[] {
    const ready: Kept<V>[] = [];
    const onReading = new Set<Kept<V>>();
    for (const kept of this.staying()) {
      try {
        const judgement = kept.step.judge(view);
        if (judgement.kind === 'ready') {
          ready.push(kept);
        } else if (judgement.onReading) {
          onReading.add(kept);
        }
      } catch (error) {
        kept.ending = { error };
      }
    }
    this.couldStart = new Set(ready);
    this.onReading = onReading;
    return ready;
  }

  /** True when a step's wait ended by it: those behind it may move up. */
  private async tellWaiting(view: V): Promise<boolean> {
    let ended = false;
    for (const kept of this.staying()) {
      ended = (await this.act(kept, () => kept.step.stillWaits(view))) || ended;
    }
    return ended;
  }

  private async endWithdrawn(): Promise<boolean> {
    const gone = this.staying().filter(({ step }) => !this.ports.line.tickets.has(step.ticket));
    for (const kept of gone) {
      await this.act(kept, async () => {
        await kept.step.withdrawn();
        return 'done';
      });
    }
    return gone.length > 0;
  }

  private async endThoseEnding(): Promise<boolean> {
    let ended = false;
    for (const kept of this.steps) {
      if (kept.ending === undefined) {
        continue;
      }
      try {
        await kept.step.quit();
      } catch {
        // The wait ends with its own error; a ticket left behind goes once its process or its time ends.
      }
      this.forget(kept);
      kept.reject(kept.ending.error);
      ended = true;
    }
    return ended;
  }

  /** Runs one act of `kept`: true when its wait is over by it. An act that throws ends the wait of its own step alone. */
  private async act(kept: Kept<V>, run: () => Promise<StepOutcome>): Promise<boolean> {
    try {
      if ((await run()) === 'waits') {
        return false;
      }
    } catch (error) {
      // A wait already stopped ends with the reason it was stopped for.
      kept.ending ??= { error };
      return false;
    }
    this.forget(kept);
    kept.resolve();
    return true;
  }

  private staying(): Kept<V>[] {
    return [...this.steps].filter(({ ending }) => ending === undefined);
  }

  private someEnding(): boolean {
    return [...this.steps].some(({ ending }) => ending !== undefined);
  }

  private forget(kept: Kept<V>): void {
    this.steps.delete(kept);
    this.couldStart = without(this.couldStart, kept);
    this.onReading = without(this.onReading, kept);
  }

  private readingIsWanted(): boolean {
    return this.onReading.size > 0 && !this.reading && !this.readingsHeld;
  }

  /** Starts a reading when one is due. No look waits for it: it takes 2 s, and a step that needs none may start meanwhile. */
  private readWhenDue(): void {
    if (this.readingIsWanted() && this.ports.readings.dueInMs() <= 0) {
      void this.read();
    }
  }

  private async read(): Promise<void> {
    this.reading = true;
    try {
      await this.ports.readings.take();
      this.readingFailures.clear();
    } catch (error) {
      this.readingsHeld = true;
      const text = `the host's CPU and free memory could not be read (${codeOf(error)})`;
      this.tellOnce(text);
      if (this.readingFailures.add()) {
        this.endWith(this.onReading, text);
      }
    }
    this.reading = false;
    if (this.steps.size > 0) {
      this.lookNow({ forced: true });
    }
  }

  private endWith(steps: ReadonlySet<Kept<V>>, text: string): void {
    for (const kept of steps) {
      kept.ending ??= { error: new Error(text) };
    }
    this.ask({});
  }

  /** Tells `text` the first time only: the same trouble comes back at each look. */
  private tellOnce(text: string): void {
    if (!this.told.has(text)) {
      this.told.add(text);
      this.ports.tell(text);
    }
  }
}

type DeadPidsPorts = Pick<LineKeeperPorts<never>, 'line' | 'clock' | 'alive'>;

/** The processes the line names that have ended, each acted on once: the line goes on naming one that left a lock behind. */
class DeadPids {
  private readonly ports: DeadPidsPorts;
  private checkedAt: number;
  private dead: ReadonlySet<number> = new Set();
  private known: ReadonlySet<number> = new Set();

  constructor(ports: DeadPidsPorts) {
    this.ports = ports;
    this.checkedAt = ports.clock.now();
  }

  dueInMs(): number {
    return leftOf(this.checkedAt, PID_CHECK_MS, this.ports.clock);
  }

  /** Asks for each process once: true when one has ended that no look acted on yet. */
  findNew(): boolean {
    this.checkedAt = this.ports.clock.now();
    this.dead = new Set([...this.ports.line.pids()].filter((pid) => !this.ports.alive(pid)));
    this.known = new Set([...this.known].filter((pid) => this.dead.has(pid)));
    return [...this.dead].some((pid) => !this.known.has(pid));
  }

  /** A look that failed at no file took in the processes found dead before it. */
  actedOn(): void {
    this.known = this.dead;
  }
}

/** Counts failures with no success between them. */
class FailuresInARow {
  private count = 0;

  /** Counts one more: true when it is one too many, and the count starts again. */
  add(): boolean {
    this.count = (this.count + 1) % FAILURES_IN_A_ROW;
    return this.count === 0;
  }

  clear(): void {
    this.count = 0;
  }
}

function joined(ask: Ask, more: Partial<Ask>): Ask {
  return { stamps: ask.stamps || more.stamps === true, whole: ask.whole || more.whole === true, forced: ask.forced || more.forced === true };
}

/** What is left of `ms` counted from `at`: none when `at` is ahead of now, as the clock was set back since. */
function leftOf(at: number, ms: number, clock: Clock): number {
  const age = clock.now() - at;
  return age < 0 ? 0 : Math.max(0, ms - age);
}

/** The code of `error` alone: its message may hold what a file says. */
function codeOf(error: unknown): string {
  return errorCode(error) ?? 'no code';
}

function without<T>(set: ReadonlySet<T>, gone: T): ReadonlySet<T> {
  return new Set([...set].filter((each) => each !== gone));
}
