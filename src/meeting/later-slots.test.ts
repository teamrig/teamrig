import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { QuietHours } from '../config/types.ts';
import { TimeZone } from '../core/zone.ts';
import { LATER_SLOTS_MAX, laterSlots } from './later-slots.ts';

const NIGHT: QuietHours = { startUtc: '16:00', endUtc: '06:00', action: 'ask' };

function labels(now: string, zone = TimeZone.UTC, quiet?: QuietHours): string[] {
  return laterSlots(Date.parse(now), zone, quiet).map((slot) => slot.label);
}

describe('the Later today slots (T2776)', () => {
  it('offers the whole hours past the next hour, at most a row of them, each with the instant it books', () => {
    assert.deepEqual(labels('2030-01-08T12:25:00.000Z'), ['14:00', '15:00', '16:00', '17:00']);
    assert.equal(LATER_SLOTS_MAX, 4);
    assert.deepEqual(laterSlots(Date.parse('2030-01-08T12:25:00.000Z'), TimeZone.UTC, undefined)[0], { label: '14:00', at: '2030-01-08T14:00:00.000Z' });
  });

  it('skips the hour In 1 h already covers, even on the hour', () => {
    assert.deepEqual(labels('2030-01-08T12:00:00.000Z').slice(0, 1), ['14:00']);
    assert.deepEqual(labels('2030-01-08T12:59:00.000Z').slice(0, 1), ['14:00']);
  });

  it('stops before the quiet hours and offers none in them', () => {
    assert.deepEqual(labels('2030-01-08T12:25:00.000Z', TimeZone.UTC, NIGHT), ['14:00', '15:00']);
    assert.deepEqual(labels('2030-01-08T16:30:00.000Z', TimeZone.UTC, NIGHT), []);
  });

  it('offers none past the day, the next day being Tomorrow', () => {
    assert.deepEqual(labels('2030-01-08T21:30:00.000Z'), ['23:00']);
    assert.deepEqual(labels('2030-01-08T22:00:00.000Z'), []);
  });

  it("counts whole hours on the team's clock, a zone a half hour off UTC too", () => {
    const zone = TimeZone.of('Asia/Kolkata');
    assert.ok(zone !== undefined);
    const slots = laterSlots(Date.parse('2030-01-08T06:55:00.000Z'), zone, undefined);
    assert.deepEqual(slots[0], { label: '14:00', at: '2030-01-08T08:30:00.000Z' });
  });
});
