import { liveEndOf, liveNameOf, type LiveMeeting } from './live.ts';
import { byTime, endOf, type ScheduledMeeting } from './schedule.ts';

/**
 * A booked meeting whose slot came while another meeting is on in the tree (T6141): the owner meets one at a time, so
 * its tab shows a band naming both, with the ways on its start refusal names (remind: `meeting move <id> --in <N>`;
 * switch: `meeting start <id> --switch`), offered only where the tab's session may take them.
 */
export interface MeetingClash {
  /** The booked meeting waiting for its start. */
  readonly id: string;
  readonly about: string;
  /** The live meetings, as the tab's team reads them (liveNameOf). */
  readonly onNow: readonly string[];
  /** The tab's session, which the band's lines name as their `--session`, so a press runs as typed (T6141). */
  readonly session: string;
  /** The tab's session may move the meeting: the lead or the session met, as `meeting move` allows. */
  readonly canMove: boolean;
  /** `meeting start <id> --switch` from this tab ends every live meeting: each a booked one of the team it may change. */
  readonly switchable: boolean;
  /** Who ends each live meeting a switch from this tab cannot, with its command (liveEndOf); null when switchable. */
  readonly held: string | null;
}

/** The tab a clash is read for: its team, its session and the team's lead. */
export interface ClashViewer {
  readonly team: string;
  readonly session: string;
  readonly lead: string | undefined;
}

/** The earliest scheduled meeting whose slot is running now: started at or before `now`, not over. */
export function slotMeetingOf(meetings: readonly ScheduledMeeting[], now: number): ScheduledMeeting | undefined {
  return byTime(meetings).find((meeting) => meeting.status === 'scheduled' && meeting.at <= now && now < endOf(meeting));
}

/** Whether `viewer` changes a meeting with `session`: the lead or the session met, as `meeting move` and `--switch` allow. */
function changes(viewer: ClashViewer, session: string): boolean {
  return viewer.session === viewer.lead || viewer.session === session;
}

/** The clash of `meeting` with the meetings `live` in the tree, as `viewer` reads it; null when nothing else is on. */
export function clashOf(meeting: ScheduledMeeting, live: readonly LiveMeeting[], viewer: ClashViewer): MeetingClash | null {
  const others = live.filter((each) => !(each.kind === 'booked' && each.team === viewer.team && each.meeting.id === meeting.id));
  if (others.length === 0) {
    return null;
  }
  const held = others.filter((each) => !(each.kind === 'booked' && each.team === viewer.team && changes(viewer, each.meeting.session)));
  return {
    id: meeting.id,
    about: meeting.about.trim().replace(/[.\s]+$/, ''),
    onNow: others.map((each) => liveNameOf(each, viewer.team)),
    session: viewer.session,
    canMove: changes(viewer, meeting.session),
    switchable: held.length === 0,
    held: held.length === 0 ? null : held.map((each) => `${liveNameOf(each, viewer.team)}: ${liveEndOf(each, viewer.team)}`).join('; '),
  };
}
