import { readFileSync } from 'node:fs';
import { isRecord } from '../lib/guards.ts';

/**
 * The two release channels' clock (T5133), read from channels.json beside this file. Preview gets at most one release
 * per slot: each of `previewSlots` starts a slot that lasts to the next, and the first release head that is green after
 * a slot starts merges, even late, so a slow ci run or a late GitHub cron never skips a slot. A slot with nothing new
 * cuts nothing (release-please opens no pull request). Stable moves once a day at `stableAt` to a preview release
 * `soakHours` old. Times are wall-clock times in `zone`, read here rather than written as cron lines, because GitHub's
 * cron runs in UTC and never follows a zone's clock change; the workflows run hourly and ask these functions.
 * `quiet` windows hold every preview merge while they last, such as a team's night or its weekly no-roll hours (T6268):
 * a release that turns green inside one waits, and the first run after the window's end merges it.
 */

/** The days a quiet window may start on, as `Intl` names them in English. */
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A span of each day, or of the named days, in which no preview release merges. */
export interface QuietWindow {
  /** The IANA zone its times are read in: its own, else the channels' zone. */
  readonly zone: string;
  /** The days it starts on, or null for every day; a window past midnight ends on the next day. */
  readonly days: readonly Weekday[] | null;
  /** Its start and end, in minutes after midnight in `zone`; an end before the start crosses midnight. */
  readonly from: number;
  readonly to: number;
}

export interface Channels {
  /** An IANA time zone, such as `Asia/Jerusalem`. */
  readonly zone: string;
  /** Each preview slot's start, in minutes after midnight in `zone`, ascending. */
  readonly previewSlots: readonly number[];
  /** When stable moves, in minutes after midnight in `zone`. */
  readonly stableAt: number;
  /** How long a preview release runs before stable may take it, in hours. */
  readonly soakHours: number;
  /** The windows that hold every preview merge; none when channels.json names none. */
  readonly quiet: readonly QuietWindow[];
}

export const CHANNELS_PATH = new URL('./channels.json', import.meta.url);

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = 24 * 60;
const MINUTE_MS = 60_000;

function clockMinutes(text: unknown, what: string): number {
  const match = typeof text === 'string' ? CLOCK.exec(text) : null;
  if (match === null) throw new Error(`channels.json: ${what} is not an HH:MM time`);
  return Number(match[1]) * 60 + Number(match[2]);
}

function zoneOf(value: unknown): string {
  if (typeof value !== 'string' || value === '') throw new Error('channels.json: zone is not a time zone name');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
  } catch {
    throw new Error(`channels.json: zone ${value} is not a time zone this Node knows`);
  }
  return value;
}

function isWeekday(value: unknown): value is Weekday {
  return WEEKDAYS.some((day) => day === value);
}

function quietWindowOf(value: unknown, index: number, zone: string): QuietWindow {
  const what = `quiet[${index}]`;
  if (!isRecord(value)) throw new Error(`channels.json: ${what} is not { "from", "to" } with an optional "zone" and "days"`);
  const from = clockMinutes(value['from'], `${what}.from`);
  const to = clockMinutes(value['to'], `${what}.to`);
  if (from === to) throw new Error(`channels.json: ${what} starts and ends at the same time`);
  const days = value['days'];
  if (days !== undefined && (!Array.isArray(days) || days.length === 0 || !days.every(isWeekday))) {
    throw new Error(`channels.json: ${what}.days is not a list of ${WEEKDAYS.join(', ')}`);
  }
  return { zone: value['zone'] === undefined ? zone : zoneOf(value['zone']), days: days === undefined ? null : days.filter(isWeekday), from, to };
}

function quietOf(value: unknown, zone: string): QuietWindow[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('channels.json: quiet is not a list of windows');
  return value.map((window, index) => quietWindowOf(window, index, zone));
}

/** The channels' clock from channels.json's text; throws on any value of another shape, so a workflow fails closed. */
export function parseChannels(text: string): Channels {
  const body: unknown = JSON.parse(text);
  if (!isRecord(body)) throw new Error('channels.json: expected { "zone", "previewSlots", "stableAt", "soakHours" }');
  const slots = body['previewSlots'];
  if (!Array.isArray(slots) || slots.length === 0) throw new Error('channels.json: previewSlots is not a list of HH:MM times');
  const previewSlots = slots.map((slot, index) => clockMinutes(slot, `previewSlots[${index}]`));
  if (previewSlots.some((slot, index) => index > 0 && slot <= (previewSlots[index - 1] ?? -1))) {
    throw new Error('channels.json: previewSlots are not in ascending order');
  }
  const soakHours = body['soakHours'];
  if (typeof soakHours !== 'number' || !Number.isInteger(soakHours) || soakHours < 1 || soakHours > 24 * 7) {
    throw new Error(`channels.json: soakHours is not a whole number from 1 to ${24 * 7}`);
  }
  const zone = zoneOf(body['zone']);
  return { zone, previewSlots, stableAt: clockMinutes(body['stableAt'], 'stableAt'), soakHours, quiet: quietOf(body['quiet'], zone) };
}

export function readChannels(path: URL = CHANNELS_PATH): Channels {
  return parseChannels(readFileSync(path, 'utf8'));
}

/** Minutes after midnight that `now` shows on a clock in `zone`. */
export function minutesIn(now: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const part = (type: 'hour' | 'minute'): number => Number(parts.find((one) => one.type === type)?.value);
  return part('hour') * 60 + part('minute');
}

/** `HH:MM` of minutes after midnight. */
export function clockText(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** The slot `now` falls in: the last slot start at or before `now` on the zone's clock, wrapping past midnight. */
export function currentSlot(now: Date, channels: Channels): number {
  const minutes = minutesIn(now, channels.zone);
  const started = channels.previewSlots.filter((slot) => slot <= minutes);
  return started[started.length - 1] ?? channels.previewSlots[channels.previewSlots.length - 1] ?? 0;
}

/** The slot after the one `now` falls in. */
export function nextSlot(now: Date, channels: Channels): number {
  const minutes = minutesIn(now, channels.zone);
  return channels.previewSlots.find((slot) => slot > minutes) ?? channels.previewSlots[0] ?? 0;
}

/**
 * The instant the slot `now` falls in started. Counted back on the zone's clock, then corrected once by what the clock
 * reads there, so a clock change inside the slot moves the start by its hour rather than leaving it an hour off.
 */
export function slotStart(now: Date, channels: Channels): Date {
  const slot = currentSlot(now, channels);
  const back = (minutesIn(now, channels.zone) - slot + DAY) % DAY;
  const minuteFloor = now.getTime() - (now.getTime() % MINUTE_MS);
  const guess = minuteFloor - back * MINUTE_MS;
  const off = ((minutesIn(new Date(guess), channels.zone) - slot + DAY + DAY / 2) % DAY) - DAY / 2;
  return new Date(guess - off * MINUTE_MS);
}

/** The day of the week `now` falls on in `zone`. */
export function weekdayIn(now: Date, zone: string): Weekday {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(now);
  const day = WEEKDAYS.find((one) => one === name);
  if (day === undefined) throw new Error(`Intl named the weekday ${name}, none of ${WEEKDAYS.join(', ')}`);
  return day;
}

/** A quiet window `now` falls in, and how many whole minutes of it are left on its zone's clock. */
interface QuietNow {
  readonly window: QuietWindow;
  readonly minutesLeft: number;
}

function quietIn(now: Date, window: QuietWindow): QuietNow | null {
  const minutes = minutesIn(now, window.zone);
  const today = weekdayIn(now, window.zone);
  const yesterday = WEEKDAYS[(WEEKDAYS.indexOf(today) + WEEKDAYS.length - 1) % WEEKDAYS.length] ?? today;
  const startsOn = (day: Weekday): boolean => window.days === null || window.days.includes(day);
  const inside =
    window.from < window.to
      ? minutes >= window.from && minutes < window.to && startsOn(today)
      : (minutes >= window.from && startsOn(today)) || (minutes < window.to && startsOn(yesterday));
  return inside ? { window, minutesLeft: (window.to - minutes + DAY) % DAY } : null;
}

/** The quiet window `now` falls in that ends last, or null when `now` is in none. */
function quietNow(now: Date, channels: Channels): QuietNow | null {
  return channels.quiet
    .map((window) => quietIn(now, window))
    .reduce<QuietNow | null>((last, one) => (one !== null && (last === null || one.minutesLeft > last.minutesLeft) ? one : last), null);
}

/**
 * When the quiet window `now` falls in ends, to the minute, or null when `now` is in none. Counted on its zone's
 * clock: a clock change inside the window moves the true end by its hour, and a run waiting for it reads the clock
 * again when it wakes and waits the rest.
 */
export function quietEnd(now: Date, channels: Channels): Date | null {
  const quiet = quietNow(now, channels);
  if (quiet === null) return null;
  return new Date(now.getTime() - (now.getTime() % MINUTE_MS) + quiet.minutesLeft * MINUTE_MS);
}

/** Why no preview release merges at `now` for a quiet window, or null when `now` is in none. */
export function quietHold(now: Date, channels: Channels): string | null {
  const quiet = quietNow(now, channels);
  if (quiet === null) return null;
  const { window } = quiet;
  const days = window.days === null ? '' : ` starting ${window.days.join(', ')}`;
  return `release merges wait out the quiet window ${clockText(window.from)}-${clockText(window.to)} ${window.zone}${days}: it ends at ${clockText(window.to)} ${window.zone}`;
}

/**
 * Why a preview release may not merge at `now`, or null when it may: held inside a quiet window, and when a release
 * already merged in the slot `now` falls in. `lastMerge` is when the last release pull request merged, or null when
 * none ever did.
 */
export function slotHold(now: Date, lastMerge: Date | null, channels: Channels): string | null {
  const quiet = quietHold(now, channels);
  if (quiet !== null) return quiet;
  const start = slotStart(now, channels);
  if (lastMerge === null || lastMerge.getTime() < start.getTime()) return null;
  return `a preview release already merged in the ${clockText(currentSlot(now, channels))} slot: the next starts at ${clockText(nextSlot(now, channels))} ${channels.zone}`;
}

/** `slotHold` at a fixed `now`, as the release merge gate asks it with the last merge it read from GitHub. */
export function slotHoldAt(now: Date, channels: Channels): (lastMerge: Date | null) => string | null {
  return (lastMerge) => slotHold(now, lastMerge, channels);
}

/**
 * The instant stable last moved at or before `now`: today's `stableAt` on the zone's clock once it passed, else
 * yesterday's. The promote job measures the soak back from it, so every run from one `stableAt` to the next picks the
 * same release, and a late or repeated run changes nothing.
 */
export function stableStart(now: Date, channels: Channels): Date {
  return slotStart(now, { ...channels, previewSlots: [channels.stableAt] });
}
