import type { PaceHoldConfig } from '../config/types.ts';
import type { ActivityProfile } from './active-time.ts';
import type { MeterReading } from './calibration.ts';
import { paceLinePct, type WeekWindow } from './pace.ts';
import type { WeekUse } from './snapshot.ts';

/** The pace hold in force: the week runs ahead of its pace line, so only p0 and blocker work runs until the line catches up. */
export interface PaceHold {
  /** The week's use on the provider's meter, in percent. */
  readonly usedPct: number;
  /** How far that use is above the pace line now, in points. */
  readonly gapPts: number;
  readonly startPts: number;
  readonly endPts: number;
}

export interface PaceHoldInput {
  /** `budget.paceHold`; undefined holds nothing. */
  readonly hold: PaceHoldConfig | undefined;
  readonly window: WeekWindow | undefined;
  readonly targetPct: number;
  /** The active time the pace counts. */
  readonly profile: ActivityProfile;
  /** The account's meter log, of any period. */
  readonly readings: readonly Pick<MeterReading, 'at' | 'usedPct' | 'start'>[];
  /** The newest status line reading of the week; undefined with none, and then nothing is held. */
  readonly statusUse: Pick<WeekUse, 'at' | 'usedPct'> | undefined;
  readonly now: number;
}

/**
 * The pace hold at `now`. It starts at a reading `startPts` above the pace line and ends once the line is within
 * `endPts` of the use, so whether it holds between the two depends on the past. That past is replayed from the period's
 * logged readings rather than kept in a file, so every session and team on the account gets the same answer. It reads
 * the meter's own percent, the one the log holds: a finer estimate could start a hold the next replay does not see.
 */
export function paceHoldOf(input: PaceHoldInput): PaceHold | undefined {
  const { hold, window, statusUse, now } = input;
  if (hold === undefined || window === undefined || statusUse === undefined) {
    return undefined;
  }
  const gapAt = (usedPct: number, at: number): number => usedPct - paceLinePct(window, input.targetPct, at, input.profile);
  const logged = input.readings.filter((one) => one.start === window.start && one.at < statusUse.at).toSorted((a, b) => a.at - b.at);
  let holding = false;
  let usedPct = window.startPct;
  for (const reading of [...logged, statusUse]) {
    // The line rose since the last reading, so the hold may have ended before this reading's use came.
    const stillHolding: boolean = holding && gapAt(usedPct, reading.at) > hold.endPts;
    holding = stillHolding || gapAt(reading.usedPct, reading.at) >= hold.startPts;
    usedPct = reading.usedPct;
  }
  const gapPts = gapAt(usedPct, now);
  return holding && gapPts > hold.endPts ? { usedPct, gapPts, startPts: hold.startPts, endPts: hold.endPts } : undefined;
}
