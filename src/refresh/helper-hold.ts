import type { HelperHoldAction, RefreshConfig } from '../config/types.ts';
import { errorMessage, isNonNegativeInteger, isRecord, stringField } from '../core/guards.ts';
import { parseObject, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';
import type { Clock } from '../core/lock.ts';
import type { RefreshStore } from './store.ts';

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

/** The team's cap on a hold by helpers: `refresh.helperHoldMaxMinutes` in ms, 0 for none, and what happens past it. */
export interface HelperCap {
  readonly maxMs: number;
  readonly action: HelperHoldAction;
}

export function helperCapOf(refresh: Pick<RefreshConfig, 'helperHoldMaxMinutes' | 'helperHoldAction'>): HelperCap {
  return { maxMs: refresh.helperHoldMaxMinutes * 60_000, action: refresh.helperHoldAction };
}

/** Live helpers' hold of a restart: since when, in milliseconds since the epoch, and the tab's reason, which names them. */
export interface HelpersHold {
  readonly since: number;
  readonly why: string;
}

/**
 * What a restart that helpers held records of itself (`<id>.hold.json`), rewritten at each look: that it still runs
 * past the time a request alone counts (`restartStillActs`), who holds it, and whether their leader was told.
 */
export interface RestartHold {
  /** The restart request's `at`. */
  readonly at: string;
  readonly hostSession: string;
  /** Until when the restart counts as alive without another write. */
  readonly aliveUntil: string;
  /** The hold of the last ask; null when something else held it, or the tab could not list its helpers. */
  readonly helpers: HelpersHold | null;
  /** The `since` of the hold the leader was told of; null before. */
  readonly toldOf: number | null;
}

function helpersOf(value: unknown): HelpersHold | null | undefined {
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
export function parseRestartHold(text: string): RestartHold | undefined {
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

export function formatRestartHold(hold: RestartHold): string {
  return toJsonlLine({ [VERSION_FIELD]: HOLD_FORMAT, ...hold });
}

/**
 * Whether the restart of the request asked `at` still runs, by its hold record: until `aliveUntil`. A record that
 * cannot be read, or says more than any restart writes, names no request: the restart then counts as alive for
 * ALIVE_MAX_MS after the file's last write (`writtenAt`), as a live one rewrites it sooner.
 */
export function holdAlive(hold: RestartHold | undefined, writtenAt: number | undefined, at: string, now: number): boolean {
  const until = hold === undefined ? undefined : Date.parse(hold.aliveUntil);
  if (hold === undefined || until === undefined || until - now > ALIVE_MAX_MS) {
    return writtenAt !== undefined && Math.abs(now - writtenAt) < ALIVE_MAX_MS;
  }
  return hold.at === at && now < until;
}

export interface HelperWatchDeps {
  readonly store: RefreshStore;
  readonly clock: Clock;
  /** Tells the session's leader that helpers hold its refresh past the cap; why it could not, undefined once told. */
  tellLeader(hold: HelpersHold): Promise<string | undefined>;
}

/** What the watch reads of the restart it is for. */
export interface HelperWatchPlan {
  readonly id: string;
  readonly at: string;
  readonly delayMs: number;
  readonly helperCap: HelperCap;
}

/**
 * One restart run's view of the helpers that hold it, under the team's cap: how long it goes on, how often it asks,
 * whether a /clear may end them, and the one line to their leader. The tab's `since` is the only clock of a hold; an
 * answer without one (a draft, the person, the count, helpers the tab could not list) never counts towards the cap.
 * With no cap the run is as it was before it: a fixed end, one interval and no record.
 */
export class HelperHoldWatch {
  private readonly deps: HelperWatchDeps;
  private readonly plan: HelperWatchPlan;
  private readonly hostSession: string;
  private readonly started: number;
  private readonly giveUpMs: number;
  /** How long helpers held the run so far, which does not count towards its give-up. */
  private heldMs = 0;
  /** When the tab last held an ask: a hold counts from there on. */
  private lastHeldAt: number;
  private helpers: HelpersHold | null = null;
  private toldOf: number | null = null;
  /** The hold passed the cap at the last answer that named one, so a count after it still leads to a /clear. */
  private wasPast = false;
  /** The interval the last ask carried. */
  private asked: number;
  private recorded = false;

  constructor(deps: HelperWatchDeps, plan: HelperWatchPlan, run: { readonly hostSession: string; readonly started: number; readonly giveUpMs: number }) {
    this.deps = deps;
    this.plan = plan;
    this.hostSession = run.hostSession;
    this.started = run.started;
    this.giveUpMs = run.giveUpMs;
    this.lastHeldAt = run.started;
    this.asked = plan.delayMs;
  }

  /** Takes over whether the leader was told from a restart of this tab that died, so a hold is told of once. */
  async begin(): Promise<void> {
    const before = this.capped ? await this.deps.store.hold(this.plan.id) : undefined;
    this.toldOf = before?.hostSession === this.hostSession ? before.toldOf : null;
  }

  /** When the run gives up: its hour, plus the time helpers held it, up to its last end. */
  get givesUpAt(): number {
    const { maxMs } = this.plan.helperCap;
    return Math.min(this.started + this.giveUpMs + this.heldMs, this.started + Math.max(LAST_END_MS, maxMs + CAP_ROOM_MS));
  }

  /** The minutes the run was kept from its restart, for its give-up: its hour, or all of it at its last end. */
  get givenUpMinutes(): number {
    return Math.round((this.givesUpAt - this.started - this.heldMs < this.giveUpMs ? this.givesUpAt - this.started : this.giveUpMs) / 60_000);
  }

  /** Whether the next ask lets a /clear end the helpers: they held it past the cap, and the team chose so. */
  get clears(): boolean {
    return this.plan.helperCap.action === 'clear' && this.past;
  }

  /** What the next ask carries of the cap, and the interval it says. */
  askFields(): { readonly askEveryMs: number; readonly givesUpAt: number; readonly helpersSince?: true; readonly helperHoldMaxMs?: number } {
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
  get nextWaitMs(): number {
    return this.helpers === null ? this.plan.delayMs : this.asked;
  }

  /** The tab held the last ask, for live helpers when it says `since`. */
  async held(why: string, since: number | undefined, pending: () => Promise<boolean>): Promise<void> {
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
  async beat(waitMs: number): Promise<void> {
    if (this.recorded) {
      await this.write(waitMs);
    }
  }

  /** The run is over: its record goes, unless a newer request waits, whose run takes over what the leader was told. */
  async end(): Promise<void> {
    const { store } = this.deps;
    const { id, at } = this.plan;
    const [hold, request] = [await store.hold(id), await store.restart(id)];
    if (hold?.at === at && (request === undefined || request.at === at)) {
      await store.clearHold(id);
    }
  }

  private get capped(): boolean {
    return this.plan.helperCap.maxMs > 0;
  }

  private get past(): boolean {
    return this.helpers === null ? this.wasPast : this.capped && this.deps.clock.now() - this.helpers.since >= this.plan.helperCap.maxMs;
  }

  private interval(): number {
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
  private async tell(pending: () => Promise<boolean>): Promise<void> {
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
  private async write(waitMs: number = this.nextWaitMs): Promise<boolean> {
    const { id, at, delayMs } = this.plan;
    const aliveUntil = new Date(this.deps.clock.now() + waitMs + delayMs + ALIVE_SLACK_MS).toISOString();
    try {
      await this.deps.store.setHold(id, { at, hostSession: this.hostSession, aliveUntil, helpers: this.helpers, toldOf: this.toldOf });
      this.recorded = true;
      return true;
    } catch {
      return false;
    }
  }
}
