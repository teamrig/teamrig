import { basename } from 'node:path';
import type { Files } from '../core/files.ts';
import type { FolderSignals } from '../core/folder-signals.ts';
import type { Clock } from '../core/lock.ts';
import type { Timers } from '../core/timers.ts';
import { admissionOrder, classOf, type AdmissionRules, type AdmissionSource } from './admission.ts';
import { turnsFor } from './class-turns.ts';
import type { ListedStart, StartCeiling } from './cpu-ceiling.ts';
import type { HostShare, LockHolder } from './host-lock.ts';
import type { HostReadings } from './host-readings.ts';
import { LineKeeper, type KeptStep, type LineKeeperPorts } from './line-keeper.ts';
import { runningLocks, type RunningLock } from './line-order.ts';
import { LineState, type LineTicket } from './line-state.ts';
import type { LoadingTab, LoadingTabs } from './memory-gate.ts';
import { entryText } from './record-folder.ts';
import { TurnsFile, type TurnsLook } from './turns-file.ts';

/** How long a lock file that cannot be read as a lock is left alone: a writer that creates it in two steps may not have finished. */
export const UNREADABLE_GRACE_MS = 10_000;

/** The class turns as a look read them, and the classes with a step in line then. */
export interface LineTurns {
  readonly look: TurnsLook;
  readonly waiting: ReadonlySet<string>;
}

/** The line of one host lock as one look found it, in order: all that a step is judged by from memory. */
export interface LineView {
  /** When the line was put in order, in ms. */
  readonly now: number;
  /** The rules it is ordered by; with none, or in `serial` mode, it is in arrival order. */
  readonly rules: AdmissionRules | undefined;
  readonly order: readonly LineTicket[];
  /** Who holds the lock; undefined when it is free or stale. */
  readonly lock: LockHolder | undefined;
  /** The steps sharing the host, oldest first. */
  readonly shares: readonly HostShare[];
  /** The steps running now: the lock's live holder, then the shares. */
  readonly running: readonly RunningLock[];
  /** Undefined when the line is in arrival order, which takes no class turns. */
  readonly turns: LineTurns | undefined;
  /** Every team's tabs still loading on the host. */
  readonly tabs: readonly LoadingTab[];
  /** The starts the host let in lately, which its CPU ceiling counts until a reading shows them. */
  readonly starts: readonly ListedStart[];
  /** From when on the first in line may remove a lock file that cannot be read as a lock; undefined while there is none. */
  readonly removeUnknownAt: number | undefined;
}

export interface HostLinePorts {
  readonly files: Files;
  readonly clock: Clock;
  /** Whether a process still runs. */
  alive(pid: number): boolean;
  readonly signals: FolderSignals;
  readonly timers: Timers;
  /** The host's CPU and free memory, one reading for all steps; left out where no step waits on them. */
  readonly readings?: HostReadings | undefined;
  /** The host's CPU ceiling, asked here only for the starts it counts, once per look for all steps; left out, there are none. */
  readonly ceiling?: Pick<StartCeiling, 'starts'> | undefined;
  /**
   * The rules the line is ordered by; left out, it is in arrival order. One source serves every step of the process, the
   * first one's: the order is the line's, so two steps that judged it by different rules could both hold the turn theirs.
   */
  readonly admission?: AdmissionSource | undefined;
  /** The tabs still loading; left out, none are. */
  readonly loading?: LoadingTabs | undefined;
  /** Tells a trouble of the line's own. */
  tell(text: string): void;
}

/** For a line whose steps wait on no reading. */
const NO_READINGS: LineKeeperPorts<LineView>['readings'] = {
  dueInMs: () => Number.POSITIVE_INFINITY,
  take: () => Promise.reject(new Error('this line has no readings of the host')),
};

/**
 * One host lock's line for all steps of this process that wait in it: it keeps the line in memory, puts it in order once
 * per look for all of them, and tells the host's readings which steps ended, so that each step judges from memory alone.
 */
export class HostLine {
  readonly line: LineState;
  readonly turns: TurnsFile;
  readonly readings: HostReadings | undefined;
  private readonly ports: HostLinePorts;
  private readonly keeper: LineKeeper<LineView>;
  /** The tickets of the steps kept here. */
  private readonly own = new Set<string>();
  private rules: AdmissionRules | undefined;
  private rulesRead = false;
  /** The ids of the steps last seen running, and of each let in since. */
  private runningIds: ReadonlySet<string> = new Set();
  /** The lock file's text that is no lock, and when it was first seen so. */
  private unknown: { readonly text: string; readonly since: number } | undefined;
  /** The troubles told since the first of the steps kept now came: the same one comes back at each look. */
  private readonly told = new Set<string>();

  constructor(path: string, ports: HostLinePorts) {
    const { files, clock, signals, timers, readings } = ports;
    const alive = (pid: number): boolean => ports.alive(pid);
    this.ports = ports;
    this.readings = readings;
    this.line = new LineState(path, { files, clock, alive });
    this.turns = new TurnsFile(path, { files, clock });
    this.keeper = new LineKeeper({
      path,
      beside: [`${basename(path)}.admit`],
      line: this.line,
      signals,
      timers,
      clock,
      alive,
      readings: readings ?? NO_READINGS,
      order: (look) => this.order(look),
      tell: (text) => ports.tell(text),
    });
  }

  /** Keeps `step`, whose ticket is in the line, until its wait is over; rejects with what ended it otherwise. */
  async keep(step: KeptStep<LineView>): Promise<void> {
    if (this.own.size === 0) {
      // Nobody looked since the last step left, so a text seen then may have been written anew.
      this.unknown = undefined;
      this.told.clear();
    }
    this.own.add(step.ticket);
    try {
      await this.keeper.keep(step);
    } finally {
      this.own.delete(step.ticket);
    }
  }

  /**
   * The line read for a step about to take its turn, under the admit file ({@link LineState.refreshToTake}), by rules read
   * now; undefined when a file that could hold the step back could not be read, and the step waits.
   */
  async viewToTake(): Promise<LineView | undefined> {
    const { holdsStarts } = await this.line.refreshToTake(this.own);
    return holdsStarts ? undefined : this.order('whole');
  }

  /**
   * A step of this process took the lock or a share, `id`, in its turn. Told here and not left to the next look, as there
   * is none once the last step kept has its turn: its end would then be told to nobody, and a heavy step whose command
   * never began would hold back every later one.
   */
  letIn(id: string, heavy: boolean): void {
    this.runningIds = new Set([...this.runningIds, id]);
    if (heavy) {
      this.readings?.letInHeavy(id);
    }
  }

  /**
   * Puts the line, as last refreshed, in order. The ended markers are read here, after the lock and the shares
   * ({@link TurnsFile.look} says why).
   */
  private async order(look: 'whole' | 'change'): Promise<LineView> {
    const { line } = this;
    const now = this.ports.clock.now();
    const shares = line.sharing();
    const running = runningLocks(line.holder(), shares);
    const runningIds = new Set(running.map(({ info }) => info.id));
    this.noteRunning(runningIds);
    const removeUnknownAt = this.unknownUntil(now);
    const rules = await this.rulesFor(look);
    const waiting = line.waiting();
    const [turns, tabs, starts] = await Promise.all([this.turnsOf(waiting, rules, runningIds), this.ports.loading?.() ?? [], this.ports.ceiling?.starts() ?? []]);
    const classTurns = turns === undefined ? new Map<string, number>() : turnsFor(turns.look.state, turns.waiting);
    return { now, rules, order: admissionOrder(waiting, now, rules, classTurns), lock: this.lockOf(shares), shares, running, turns, tabs, starts, removeUnknownAt };
  }

  private async rulesFor(look: 'whole' | 'change'): Promise<AdmissionRules | undefined> {
    if (look === 'whole' || !this.rulesRead) {
      this.rules = await this.ports.admission?.rules();
      this.rulesRead = true;
    }
    return this.rules;
  }

  private async turnsOf(waiting: readonly LineTicket[], rules: AdmissionRules | undefined, runningIds: ReadonlySet<string>): Promise<LineTurns | undefined> {
    if (rules === undefined || rules.mode === 'serial') {
      return undefined;
    }
    const look = await this.turns.look(runningIds);
    for (const { folder, name, code } of look.failed) {
      this.tellOnce(`${entryText(folder, name)} could not be read (${code})`);
    }
    return { look, waiting: new Set(waiting.map(({ waiter }) => classOf(waiter, rules))) };
  }

  private tellOnce(text: string): void {
    if (!this.told.has(text)) {
      this.told.add(text);
      this.ports.tell(text);
    }
  }

  /**
   * Tells the readings each step that ran and no longer does. The lock's holder counts as the shares do: one this process
   * let in as heavy would hold back every later reading.
   */
  private noteRunning(ids: ReadonlySet<string>): void {
    for (const id of this.runningIds) {
      if (!ids.has(id)) {
        this.readings?.ended(id);
      }
    }
    this.runningIds = ids;
  }

  /** From when on a lock file that is no lock may be removed, counted from the first look that found this text. */
  private unknownUntil(now: number): number | undefined {
    const { lock } = this.line;
    if (lock.kind !== 'unknown') {
      this.unknown = undefined;
      return undefined;
    }
    if (this.unknown?.text !== lock.text) {
      this.unknown = { text: lock.text, since: now };
    }
    return this.unknown.since + UNREADABLE_GRACE_MS;
  }

  /** The lock's holder as a step behind it names it. A teamrig that names no version in its lock waits for no share. */
  private lockOf(shares: readonly HostShare[]): LockHolder | undefined {
    const { lock } = this.line;
    if (lock.kind === 'unknown' || lock.kind === 'unread') {
      return { kind: 'unknown' };
    }
    const info = this.line.holder();
    if (info === undefined) {
      return undefined;
    }
    return info.kit === undefined || shares.length === 0 ? { kind: 'held', info } : { kind: 'held', info, waitsFor: shares };
  }
}

/**
 * The lines of one process, one per lock, which its steps share: each is made by the first step that waits in it and
 * kept for the later ones, so a process with many steps waiting keeps one line and not one per step.
 */
export class HostLines {
  /** Tells a line's own troubles where the process tells its own, as the step that made the line may end before it. */
  readonly tell: (text: string) => void;
  private readonly lines = new Map<string, HostLine>();

  constructor(tell: (text: string) => void) {
    this.tell = tell;
  }

  /** The line of the lock at `path`, made by `make` when this process has none yet. */
  at(path: string, make: () => HostLine): HostLine {
    const known = this.lines.get(path);
    if (known !== undefined) {
      return known;
    }
    const line = make();
    this.lines.set(path, line);
    return line;
  }
}
