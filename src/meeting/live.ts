import { KIT_NAME } from '../core/home.ts';
import { meetingsOnOf, type ScheduledMeeting } from './schedule.ts';
import { phaseOf, type Meeting } from './state.ts';

/**
 * The meetings live in a tree of teams now (T4299): the owner meets one at a time, so a start is refused while another
 * is on anywhere in the tree, naming both and the two ways on: remind (move the new one N minutes out) or switch (end
 * the live one and start the new one).
 */

/** What one team holds: its booked meetings and its latest daily meeting with the lead. */
export interface TeamMeetings {
  readonly team: string;
  readonly booked: readonly ScheduledMeeting[];
  readonly daily: Meeting | undefined;
}

/** A meeting on now: a booked one started and not lapsed, or a team's daily meeting still open. */
export type LiveMeeting =
  | { readonly kind: 'booked'; readonly team: string; readonly meeting: ScheduledMeeting }
  | { readonly kind: 'daily'; readonly team: string };

/** Every meeting live now in `teams`, team by team, the daily one before the booked ones. */
export function liveMeetingsOf(teams: readonly TeamMeetings[], now: number): LiveMeeting[] {
  return teams.flatMap(({ team, booked, daily }): LiveMeeting[] => [
    ...(phaseOf(daily, now).kind === 'open' ? [{ kind: 'daily', team } as const] : []),
    ...meetingsOnOf(booked, now).map((meeting) => ({ kind: 'booked', team, meeting }) as const),
  ]);
}

/** A live meeting as `team`'s caller reads it: `M3 (the pane)`, `web/M3 (the pane)` on another team, or the daily one's team. */
export function liveNameOf(live: LiveMeeting, team: string): string {
  if (live.kind === 'daily') {
    return `the daily meeting of team ${live.team}`;
  }
  const about = live.meeting.about.trim().replace(/[.\s]+$/, '');
  return `${live.team === team ? '' : `${live.team}/`}${live.meeting.id} (${about})`;
}

/**
 * Who ends a live meeting a switch cannot, as `team`'s caller reads it: a daily meeting its team's lead, another
 * team's booked one that team, one of `team` the lead or the session met.
 */
export function liveEndOf(live: LiveMeeting, team: string): string {
  if (live.kind === 'daily') {
    return `team ${live.team}'s lead ends it: ${KIT_NAME} meeting end`;
  }
  const who = live.team === team ? `the lead or ${live.meeting.session}` : `team ${live.team}`;
  return `${who} ends it: ${KIT_NAME} meeting end ${live.meeting.id}`;
}

/** What the refused start offers: the remind command, and the switch command when every live meeting can be switched. */
export interface LiveWays {
  /** The new meeting, as the refusal names it: `M4 (the plan)`, or `a meeting with alpha` on the spot. */
  readonly starting: string;
  readonly remind: string;
  readonly switchTo: string;
}

/**
 * The refusal of a start over `live`, read by `team`'s caller. `switchable` says which live meetings a switch ends:
 * those it cannot are named with their own end command instead of the switch.
 */
export function liveRefusal(live: readonly LiveMeeting[], team: string, ways: LiveWays, switchable: (each: LiveMeeting) => boolean): string {
  const names = live.map((each) => liveNameOf(each, team)).join(' and ');
  const held = live.filter((each) => !switchable(each));
  const switchWay =
    held.length === 0
      ? `switch: ${ways.switchTo} ends ${names} and starts it`
      : `switch: end ${held.map((each) => `${liveNameOf(each, team)} first (${liveEndOf(each, team)})`).join(', and ')}`;
  return `${ways.starting} would start over ${names}, still on: the owner meets one at a time. Remind: ${ways.remind}; ${switchWay}`;
}
