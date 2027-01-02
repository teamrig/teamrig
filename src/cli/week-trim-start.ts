import { join } from 'node:path';
import type { WeekTrimMode } from '../config/types.ts';
import { ENV } from '../core/home.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';
import { TRIM_CARD_HOURS } from '../register/week-trim-card.ts';
import { dayStartAt } from '../wake/day-start.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The week trim's day-start run (T7480 design §3): the wake check of every tab comes here, as it does for the daily
 * rollup, and one atomic marker per team day and stage picks the tab that starts `trim day` hidden. Two stages a day:
 * the day start, which trims or asks, and the card's deadline, which lands an unanswered card's default.
 */

/** The team day `now` falls in: its start, epoch ms, and its date on the team's clock (never UTC, lead's change 1). */
export interface TrimDay {
  readonly start: number;
  readonly day: string;
}

/** The team day of `now` by `wake.dayStartUtc`; with none, the calendar day on the team's clock, from `now`. */
export function trimDayOf(zone: TimeZone, dayStartUtc: string | undefined, now: number): TrimDay {
  const start = (dayStartUtc === undefined ? undefined : dayStartAt(dayStartUtc, now)) ?? now;
  return { start, day: zone.day(new Date(start)) };
}

/** When a day's card defaults: the day start plus {@link TRIM_CARD_HOURS}, epoch ms. */
export function trimDeadlineOf(day: TrimDay): number {
  return day.start + TRIM_CARD_HOURS * 60 * MS_PER_MINUTE;
}

/** Where each started run that failed to start is told, since a hidden program's output goes nowhere. */
export function trimRunLogOf(kit: Pick<Kit, 'paths'>): string {
  return join(kit.paths.weekTrims, 'runs.log');
}

/**
 * Starts `trim day` once for the stage of the team day `now` falls in, unless `budget.weekTrim` is off. The marker
 * takes another extension than a day's record, so the record readers skip it. A failed start is logged, not retried:
 * the next stage's run settles what this one left.
 */
export async function startWeekTrim(
  runtime: Pick<CliRuntime, 'files' | 'processes' | 'self' | 'cwd' | 'env'>,
  kit: Pick<Kit, 'paths'>,
  team: { readonly session: string; readonly mode: WeekTrimMode; readonly zone: TimeZone; readonly dayStartUtc: string },
  now: number,
): Promise<void> {
  if (team.mode === 'off') {
    return;
  }
  const start = dayStartAt(team.dayStartUtc, now);
  if (start === undefined) {
    return;
  }
  const day: TrimDay = { start, day: team.zone.day(new Date(start)) };
  const stage = now >= trimDeadlineOf(day) ? 'deadline' : 'day';
  const marker = join(kit.paths.weekTrims, `${day.day}.${stage}.started`);
  // Read first: every wake check of every tab comes here, and a create writes a file each time, even when it loses.
  if ((await runtime.files.read(marker)) !== undefined || !(await runtime.files.createExclusive(marker, `${team.session}\n`))) {
    return;
  }
  const { node, script } = runtime.self;
  const started = await runtime.processes.startHidden('week-trim', {
    command: node,
    args: [script, 'trim', 'day', '--session', team.session],
    cwd: runtime.cwd,
    env: { ...runtime.env, [ENV.team]: kit.paths.team },
  });
  if (started.kind !== 'started') {
    const why = started.kind === 'missing' ? 'node was not found' : started.error;
    await runtime.files.append(trimRunLogOf(kit), `${new Date(now).toISOString()} ${day.day} ${stage}: FAILED to start: ${why}\n`);
  }
}
