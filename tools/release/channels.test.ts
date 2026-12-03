import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clockText, currentSlot, minutesIn, nextSlot, parseChannels, quietEnd, quietHold, readChannels, slotHold, slotHoldAt, slotStart, stableStart, weekdayIn, type Channels } from './channels.ts';

const TEXT = JSON.stringify({ zone: 'Asia/Jerusalem', previewSlots: ['09:00', '12:00', '21:00'], stableAt: '20:00', soakHours: 3 });
const CHANNELS: Channels = parseChannels(TEXT);
/** 2026-11-22 is in winter time: Asia/Jerusalem is UTC+2. */
const at = (utc: string): Date => new Date(`2026-11-22T${utc}Z`);

describe('parseChannels', () => {
  it('reads times as minutes after midnight', () => {
    assert.deepEqual(CHANNELS, { zone: 'Asia/Jerusalem', previewSlots: [540, 720, 1260], stableAt: 1200, soakHours: 3, quiet: [] });
  });

  it('reads quiet windows, each in the channels zone unless it names its own', () => {
    const quiet = [{ from: '00:00', to: '08:00' }, { zone: 'UTC', days: ['Tue'], from: '21:00', to: '01:00' }];
    assert.deepEqual(parseChannels(JSON.stringify({ ...JSON.parse(TEXT), quiet })).quiet, [
      { zone: 'Asia/Jerusalem', days: null, from: 0, to: 480 },
      { zone: 'UTC', days: ['Tue'], from: 1260, to: 60 },
    ]);
  });

  for (const [what, quiet, expected] of [
    ['a quiet list of another shape', 'nights', /quiet is not a list of windows/],
    ['a quiet window that is no object', ['00:00'], /quiet\[0\] is not \{/],
    ['a quiet window of no length', [{ from: '08:00', to: '08:00' }], /quiet\[0\] starts and ends at the same time/],
    ['a quiet window with an odd end', [{ from: '00:00', to: '8am' }], /quiet\[0\]\.to is not an HH:MM time/],
    ['a quiet window on no day', [{ from: '00:00', to: '08:00', days: [] }], /quiet\[0\]\.days is not a list/],
    ['a quiet window on an unknown day', [{ from: '00:00', to: '08:00', days: ['Tuesday'] }], /quiet\[0\]\.days is not a list/],
    ['a quiet window in an unknown zone', [{ zone: 'Mars/Olympus', from: '00:00', to: '08:00' }], /not a time zone this Node knows/],
  ] as const) {
    it(`refuses ${what}`, () => {
      assert.throws(() => parseChannels(JSON.stringify({ ...JSON.parse(TEXT), quiet })), expected);
    });
  }

  it("reads the repo's own channels.json", () => {
    assert.ok(readChannels().previewSlots.length > 0);
  });

  for (const [what, over, expected] of [
    ['a time of another shape', { stableAt: '8pm' }, /stableAt is not an HH:MM time/],
    ['an hour past 23', { previewSlots: ['24:00'] }, /previewSlots\[0\] is not an HH:MM time/],
    ['no slots', { previewSlots: [] }, /previewSlots is not a list/],
    ['slots out of order', { previewSlots: ['12:00', '09:00'] }, /not in ascending order/],
    ['a zone Node does not know', { zone: 'Mars/Olympus' }, /not a time zone this Node knows/],
    ['no zone', { zone: '' }, /zone is not a time zone name/],
    ['a soak of no hours', { soakHours: 0 }, /soakHours is not a whole number/],
    ['a soak of part of an hour', { soakHours: 2.5 }, /soakHours is not a whole number/],
  ] as const) {
    it(`refuses ${what}`, () => {
      assert.throws(() => parseChannels(JSON.stringify({ ...JSON.parse(TEXT), ...over })), expected);
    });
  }

  it('refuses a file that is not an object', () => {
    assert.throws(() => parseChannels('[]'), /expected \{/);
  });
});

describe('the preview slot clock', () => {
  it("reads the zone's wall clock, not UTC's", () => {
    assert.equal(minutesIn(at('07:30:00'), 'Asia/Jerusalem'), 9 * 60 + 30);
    assert.equal(clockText(9 * 60 + 5), '09:05');
  });

  it('puts a time in the slot that started last, up to the next, wrapping past midnight', () => {
    assert.equal(currentSlot(at('07:00:00'), CHANNELS), 540);
    assert.equal(currentSlot(at('09:59:00'), CHANNELS), 540);
    assert.equal(currentSlot(at('10:00:00'), CHANNELS), 720);
    assert.equal(currentSlot(at('05:00:00'), CHANNELS), 1260);
    assert.equal(nextSlot(at('05:00:00'), CHANNELS), 540);
    assert.equal(nextSlot(at('20:00:00'), CHANNELS), 540);
  });

  it("starts a slot at its time on the zone's clock, to the minute", () => {
    assert.deepEqual(slotStart(at('08:41:17'), CHANNELS), at('07:00:00'));
    assert.deepEqual(slotStart(at('05:00:00'), CHANNELS), new Date('2026-11-21T19:00:00Z'));
  });

  it('starts a slot at its true instant across a clock change inside it', () => {
    // Israel's clocks went forward an hour at 02:00 on 2026-03-27: 08:00 the next morning is 05:00 UTC, and the 21:00
    // slot of the evening before, still winter time, started at 19:00 UTC.
    assert.deepEqual(slotStart(new Date('2026-03-27T05:00:00Z'), CHANNELS), new Date('2026-03-26T19:00:00Z'));
  });
});

describe('slotHold', () => {
  it('lets the first release of a slot merge, however late in it', () => {
    assert.equal(slotHold(at('09:55:00'), null, CHANNELS), null);
    assert.equal(slotHold(at('09:55:00'), at('06:59:59'), CHANNELS), null);
  });

  it('holds a second release in the same slot, naming the slot and the next', () => {
    assert.equal(slotHold(at('09:55:00'), at('07:00:00'), CHANNELS), 'a preview release already merged in the 09:00 slot: the next starts at 12:00 Asia/Jerusalem');
    assert.equal(slotHold(at('22:00:00'), at('19:30:00'), CHANNELS), 'a preview release already merged in the 21:00 slot: the next starts at 09:00 Asia/Jerusalem');
  });
});

describe('quiet windows', () => {
  const NIGHTS = parseChannels(
    JSON.stringify({ ...JSON.parse(TEXT), quiet: [{ from: '00:00', to: '08:00' }, { zone: 'UTC', days: ['Tue'], from: '21:00', to: '01:00' }] }),
  );
  // 2026-12-01 is a Tuesday; Asia/Jerusalem is UTC+2 in winter.
  const utc = (iso: string): Date => new Date(`${iso}Z`);

  it('holds from the first minute of a daily window to the minute before its end, naming its end', () => {
    assert.equal(quietHold(utc('2026-11-21T21:59:00'), NIGHTS), null);
    assert.equal(quietHold(utc('2026-11-21T22:00:00'), NIGHTS), 'release merges wait out the quiet window 00:00-08:00 Asia/Jerusalem: it ends at 08:00 Asia/Jerusalem');
    assert.notEqual(quietHold(utc('2026-11-22T05:59:00'), NIGHTS), null);
    assert.equal(quietHold(utc('2026-11-22T06:00:00'), NIGHTS), null);
  });

  it('holds a window that crosses midnight only from its start day to its end, on the next day', () => {
    // The weekly window alone: from 22:00 UTC the daily one, in Asia/Jerusalem, would hold these times too.
    const WEEKLY = parseChannels(JSON.stringify({ ...JSON.parse(TEXT), quiet: [{ zone: 'UTC', days: ['Tue'], from: '21:00', to: '01:00' }] }));
    assert.equal(quietHold(utc('2026-12-01T20:59:00'), WEEKLY), null);
    assert.equal(quietHold(utc('2026-12-01T21:00:00'), WEEKLY), 'release merges wait out the quiet window 21:00-01:00 UTC starting Tue: it ends at 01:00 UTC');
    assert.notEqual(quietHold(utc('2026-12-02T00:59:00'), WEEKLY), null);
    assert.equal(quietHold(utc('2026-12-02T01:00:00'), WEEKLY), null);
    // Tuesday's first hour UTC belongs to a Monday start, and a Wednesday's 21:30 UTC to none.
    assert.equal(quietHold(utc('2026-12-01T00:30:00'), WEEKLY), null);
    assert.equal(quietHold(utc('2026-12-02T21:30:00'), WEEKLY), null);
    assert.equal(quietHold(utc('2026-12-02T21:30:00'), NIGHTS), null);
  });

  it('ends at the later end of two windows it is in at once', () => {
    // Tue 23:30 UTC = Wed 01:30 Asia/Jerusalem: in both; the daily one ends at 06:00 UTC.
    assert.deepEqual(quietEnd(utc('2026-12-01T23:30:40'), NIGHTS), utc('2026-12-02T06:00:00'));
    assert.deepEqual(quietEnd(utc('2026-12-01T21:10:00'), NIGHTS), utc('2026-12-02T01:00:00'));
    assert.equal(quietEnd(utc('2026-12-01T12:00:00'), NIGHTS), null);
  });

  it('counts a window on its own clock on a clock change day', () => {
    // Israel's clocks went forward at 02:00 on 2026-03-27: 08:00 that morning is 05:00 UTC.
    assert.notEqual(quietHold(utc('2026-03-27T04:59:00'), NIGHTS), null);
    assert.equal(quietHold(utc('2026-03-27T05:00:00'), NIGHTS), null);
  });

  it('holds slotHold inside a window even when no release merged in the slot', () => {
    assert.equal(slotHold(utc('2026-11-22T03:00:00'), null, NIGHTS), quietHold(utc('2026-11-22T03:00:00'), NIGHTS));
    assert.equal(slotHold(utc('2026-11-22T07:55:00'), null, NIGHTS), null);
  });

  it('names the day of the week on the zone clock', () => {
    assert.equal(weekdayIn(utc('2026-12-01T23:30:00'), 'UTC'), 'Tue');
    assert.equal(weekdayIn(utc('2026-12-01T23:30:00'), 'Asia/Jerusalem'), 'Wed');
  });
});

describe('slotHoldAt', () => {
  it('asks slotHold at the time it was made', () => {
    const hold = slotHoldAt(at('09:55:00'), CHANNELS);
    assert.equal(hold(null), null);
    assert.equal(hold(at('07:00:00')), slotHold(at('09:55:00'), at('07:00:00'), CHANNELS));
  });
});

describe('stableStart', () => {
  it("is today's stable time once it passed, else yesterday's", () => {
    assert.deepEqual(stableStart(at('18:00:00'), CHANNELS), at('18:00:00'));
    assert.deepEqual(stableStart(at('23:59:00'), CHANNELS), at('18:00:00'));
    assert.deepEqual(stableStart(at('17:59:00'), CHANNELS), new Date('2026-11-21T18:00:00Z'));
  });
});
