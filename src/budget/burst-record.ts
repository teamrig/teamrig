/**
 * The record of a burst (src/budget/burst.ts says what one is and decides when it may start): its shape in the log,
 * and which burst or rush the records hold in force. It imports nothing, since every guard hook reads it at its
 * start through the team's config (src/cli/kit.ts); the week, pace and work readers a burst's start needs stay in
 * burst.ts.
 */

export const BURST_KINDS = ['surplus', 'deadline', 'rush'] as const;
export type BurstKind = (typeof BURST_KINDS)[number];

export function isBurstKind(value: unknown): value is BurstKind {
  return BURST_KINDS.some((kind) => kind === value);
}

export interface Burst {
  readonly kind: BurstKind;
  /** The sessions in it: each gets at least its floor (`burstFloorOf`) a day and the burst's line. */
  readonly sessions: readonly string[];
  /** The most helpers each of its sessions runs at once. */
  readonly helpers: number;
  /** The most sessions it may hire (`hire --burst`). */
  readonly hires: number;
  /**
   * Each of its sessions' daily budget floor at its start, in % of the week: the start reading its lines print.
   * The floor in force is recomputed at every reading (`burstFloorOf`); an older teamrig reads this one.
   */
  readonly dailyPct: number;
  /** The week's use, in %, at which it ends. */
  readonly stopPct: number;
  /** When it ends at the latest, epoch ms. */
  readonly endsAt: number;
  /** A deadline burst's tasks, worked first; none for a surplus burst. */
  readonly tasks: readonly string[];
  /** A deadline burst's deadline, epoch ms. */
  readonly deadline?: number;
  /** A rush's goal: the goal tag whose tasks, and the tasks under them, are its work. */
  readonly goal?: string;
  readonly reason: string;
  /** Who approved it, under `burst.policy` `owner`. */
  readonly approvedBy?: string;
  /** The lead that started it. */
  readonly by: string;
  readonly at: number;
}

/** The lead's end of a burst before its time or stop %. */
export interface BurstEnd {
  readonly kind: 'end';
  /** The `at` of the burst it ends. */
  readonly burstAt: number;
  readonly reason: string;
  readonly by: string;
  readonly at: number;
}

export type BurstRecord = Burst | BurstEnd;

export function isBurst(record: BurstRecord): record is Burst {
  return record.kind !== 'end';
}

/** Whether the burst is over at `now`: ended by the lead, by its time or, when the week's use is known, by its stop %. */
export function isBurstOver(burst: Burst, records: readonly BurstRecord[], now: number, usedPct: number | undefined): boolean {
  if (now >= burst.endsAt || (usedPct !== undefined && usedPct >= burst.stopPct)) {
    return true;
  }
  return records.some((record) => record.kind === 'end' && record.burstAt === burst.at && record.at <= now);
}

/** The burst in force at `now`: the newest one started by now, unless it is over. */
export function activeBurst(records: readonly BurstRecord[], now: number, usedPct: number | undefined): Burst | undefined {
  const newest = records.filter(isBurst).filter((burst) => burst.at <= now).at(-1);
  return newest === undefined || isBurstOver(newest, records, now, usedPct) ? undefined : newest;
}

/** A rush: a burst whose goal is set, as `decideBurst` and the log's parse make every rush. */
export type Rush = Burst & { readonly kind: 'rush'; readonly goal: string };

export function isRush(burst: Burst): burst is Rush {
  return burst.kind === 'rush' && burst.goal !== undefined;
}

/** The rush in force at `now`: the burst in force (`activeBurst`) when it is a rush. */
export function activeRush(records: readonly BurstRecord[], now: number, usedPct: number | undefined): Rush | undefined {
  const inForce = activeBurst(records, now, usedPct);
  return inForce !== undefined && isRush(inForce) ? inForce : undefined;
}

/** The reason on the end record the budget hook writes for a rush past its stop %. */
export const RUSH_STOP_REASON = 'the week reached its stop %';

/**
 * The rush the log alone still holds in force though the week is past its stop %: the one whose end the budget hook
 * writes down, since the overlay (`openKit`) reads only the log.
 */
export function rushPastStop(records: readonly BurstRecord[], now: number, usedPct: number): Rush | undefined {
  const byLog = activeRush(records, now, undefined);
  return byLog !== undefined && activeBurst(records, now, usedPct) === undefined ? byLog : undefined;
}

/** The `at` of every burst over at `now`, so the hires each one made are due to retire. */
export function burstsOver(records: readonly BurstRecord[], now: number, usedPct: number | undefined): ReadonlySet<number> {
  return new Set(
    records
      .filter(isBurst)
      .filter((burst) => isBurstOver(burst, records, now, usedPct))
      .map((burst) => burst.at),
  );
}
