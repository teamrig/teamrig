import { liveEndOf, liveNameOf } from "./live.js";
import { byTime, endOf } from "./schedule.js";
/** The earliest scheduled meeting whose slot is running now: started at or before `now`, not over. */
export function slotMeetingOf(meetings, now) {
    return byTime(meetings).find((meeting) => meeting.status === 'scheduled' && meeting.at <= now && now < endOf(meeting));
}
/** Whether `viewer` changes a meeting with `session`: the lead or the session met, as `meeting move` and `--switch` allow. */
function changes(viewer, session) {
    return viewer.session === viewer.lead || viewer.session === session;
}
/** The clash of `meeting` with the meetings `live` in the tree, as `viewer` reads it; null when nothing else is on. */
export function clashOf(meeting, live, viewer) {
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
