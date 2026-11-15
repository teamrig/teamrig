import { quietSpanOf } from '../budget/warn.ts';
import type { QuietHours } from '../config/types.ts';
import { MS_PER_HOUR } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';

/**
 * The agenda pane's Later today choices for postponing a running meeting (T2776, design T2773 A): the whole hours of
 * the team's clock still to come today, past the hour In 1 h already offers, outside the budget's quiet hours, the
 * first LATER_SLOTS_MAX of them. Any other time the owner says in the chat.
 */

/** How many Later today slots the pane offers: one row of buttons. */
export const LATER_SLOTS_MAX = 4;

/** One slot: its time on the team's clock, as the button shows it, and the instant it books. */
export interface LaterSlot {
  readonly label: string;
  /** ISO instant, as `meeting postpone --at` takes it. */
  readonly at: string;
}

export function laterSlots(now: number, zone: TimeZone, quiet: QuietHours | undefined): LaterSlot[] {
  const today = zone.wall(new Date(now));
  const day = zone.day(new Date(now));
  const slots: LaterSlot[] = [];
  for (let hour = today.hour + 1; hour < 24 && slots.length < LATER_SLOTS_MAX; hour += 1) {
    const at = zone.instant({ ...today, hour, minute: 0 }).getTime();
    // A clock skipping an hour as summer time starts gives a later instant, which may be tomorrow's.
    if (at > now + MS_PER_HOUR && zone.day(new Date(at)) === day && quietSpanOf(quiet, at) === undefined) {
      slots.push({ label: `${String(hour).padStart(2, '0')}:00`, at: new Date(at).toISOString() });
    }
  }
  return slots;
}
