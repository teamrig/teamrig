import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_HOUR } from '../core/time.ts';
import { DailyProfile } from './active-time.ts';
import { paceHoldOf, type PaceHoldInput } from './p0-hold.ts';
import type { WeekWindow } from './pace.ts';

const START = Date.parse('2026-10-14T01:00:00Z');
/** A line that rises one point an hour, from 0 to the target of 100, so a gap is the use minus the hours gone. */
const WINDOW: WeekWindow = { start: START, startPct: 0, reset: START + 168 * MS_PER_HOUR, paceEnd: START + 100 * MS_PER_HOUR };
const HOLD = { startPts: 10, endPts: 2 };

function hour(hours: number): number {
  return START + hours * MS_PER_HOUR;
}

/** One reading of the meter, `hours` into the week. */
function read(hours: number, usedPct: number, start = START) {
  return { at: hour(hours), usedPct, start };
}

/** The gap of the hold at `hours`, its last reading the status line's; undefined when nothing holds. */
function gapOf(hours: number, readings: readonly ReturnType<typeof read>[], over: Partial<PaceHoldInput> = {}): number | undefined {
  const found = paceHoldOf({
    hold: HOLD,
    window: WINDOW,
    targetPct: 100,
    profile: DailyProfile.even(),
    readings: readings.slice(0, -1),
    statusUse: readings.at(-1),
    now: hour(hours),
    ...over,
  });
  return found === undefined ? undefined : Math.round(found.gapPts * 100) / 100;
}

describe('paceHoldOf', () => {
  it('starts at startPts above the line, not below it', () => {
    assert.equal(gapOf(20, [read(20, 29)]), undefined);
    assert.equal(gapOf(20, [read(20, 30)]), 10);
  });

  it('names the use, the gap and both bounds', () => {
    const hold = paceHoldOf({ hold: HOLD, window: WINDOW, targetPct: 100, profile: DailyProfile.even(), readings: [], statusUse: read(20, 35), now: hour(20) });
    assert.deepEqual(hold, { usedPct: 35, gapPts: 15, startPts: 10, endPts: 2 });
  });

  it('holds on between the two bounds and ends once the line is within endPts', () => {
    assert.equal(gapOf(25, [read(20, 30)]), 5);
    assert.equal(gapOf(27.9, [read(20, 30)]), 2.1);
    assert.equal(gapOf(28, [read(20, 30)]), undefined);
  });

  it('holds on when a later reading, itself under startPts, comes before the end', () => {
    assert.equal(gapOf(24, [read(20, 30), read(24, 31)]), 7);
  });

  it('does not hold between the bounds when no reading reached startPts', () => {
    assert.equal(gapOf(24, [read(20, 29), read(24, 31)]), undefined);
  });

  it('stays ended when use comes after the line caught up, until a reading reaches startPts again', () => {
    assert.equal(gapOf(30, [read(20, 30), read(30, 35)]), undefined);
    assert.equal(gapOf(31, [read(20, 30), read(30, 35), read(31, 41)]), 10);
  });

  it('reads the log in time order, whatever order its lines are in', () => {
    assert.equal(gapOf(30, [read(29, 34), read(20, 30), read(30, 35)]), undefined);
  });

  it('leaves out the readings of another period and those after the status line reading', () => {
    assert.equal(gapOf(24, [read(20, 30, START - MS_PER_HOUR), read(24, 31)]), undefined);
    assert.equal(gapOf(24, [read(25, 60), read(24, 31)]), undefined);
  });

  it('counts from the use a reset inside the week left', () => {
    const window = { ...WINDOW, startPct: 50 };
    assert.equal(gapOf(20, [read(20, 65)], { window }), undefined);
    assert.equal(gapOf(20, [read(20, 70)], { window }), 10);
  });

  it('holds nothing unset, with no week known or with no reading of the meter', () => {
    const past = [read(20, 90), read(21, 91)];
    assert.equal(gapOf(21, past), 70);
    assert.equal(gapOf(21, past, { hold: undefined }), undefined);
    assert.equal(gapOf(21, past, { window: undefined }), undefined);
    assert.equal(gapOf(21, past, { statusUse: undefined }), undefined);
  });
});
