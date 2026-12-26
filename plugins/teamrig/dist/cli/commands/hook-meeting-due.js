import { LockBusyError } from "../../core/lock.js";
import { SecretScanner } from "../../core/secrets.js";
import { postLine } from "../../inbox/inbox.js";
import { dueStage, nextStageAt } from "../../meeting/notice-stage.js";
import { noticeOf, showNotice } from "../../meeting/notify.js";
import { MeetingSchedule } from "../../meeting/schedule.js";
import { clashOf, slotMeetingOf } from "../../meeting/clash.js";
import { liveMeetingsOf, liveNameOf } from "../../meeting/live.js";
import { MeetingStore } from "../../meeting/state.js";
import { otherTeamsMeetingsOf, otherTeamsMeetingsRead } from "../tree-meetings.js";
import { noPositionals } from "../args.js";
import { raiseChatNotice } from "../chat-raise.js";
import { teamZone } from "../kit.js";
import { EXIT } from "../runtime.js";
import { readHookInput } from "./hook-input.js";
import { inboxDepsOf } from "../inbox-deps.js";
import { wakeScopeOf } from "./hook-wake-scope.js";
import { fileLockOf } from "../file-locks.js";
/**
 * How soon the tab asks again while a clash is up: a booked meeting on lapses by time, with no file changing, and the
 * band should go with it.
 */
export const CLASH_RECHECK_MS = 60_000;
function answer(runtime, value) {
    runtime.out.stdout(JSON.stringify(value));
    return EXIT.ok;
}
function dueOf(meetings, now, config) {
    return meetings.flatMap((meeting) => {
        const stage = dueStage(meeting, now, config.meetingNotices);
        return stage === undefined ? [] : [{ meeting, stage }];
    });
}
/** Marks each meeting with a stage due now as notified, under the lock held; those meetings, and the next stage's time. */
async function markDue(schedule, now, config) {
    const { meetings } = await schedule.read();
    const due = dueOf(meetings, now, config);
    const marked = new Set(due.map(({ meeting }) => meeting.id));
    for (const { meeting } of due) {
        await schedule.write({ ...meeting, notifiedAt: now }, now);
    }
    const after = meetings.map((meeting) => (marked.has(meeting.id) ? { ...meeting, notifiedAt: now } : meeting));
    return { due, recheckAt: nextStageAt(after, now, config.meetingNotices) };
}
/** The lead's inbox line of a missed meeting; a refusal (a secret pattern in its words) goes to stderr, never stops the notices. */
async function tellLead(runtime, kit, config, from, notice, now) {
    const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), {
        to: config.roles.lead,
        from,
        text: `${notice.title}: ${notice.text}`,
        now: new Date(now),
    });
    if (problem !== undefined) {
        runtime.out.stderr(`meeting ${notice.id}: the inbox line to ${config.roles.lead} was not posted: ${problem}`);
    }
}
/**
 * The meetings live now in the tree but `meeting` itself, as its team reads them (T4299): its notice names them, since the
 * owner meets one at a time.
 */
async function onNowOf(runtime, kit, meeting, now) {
    const team = kit.paths.team;
    const booked = (await new MeetingSchedule(runtime.files, kit.paths.meetings).read()).meetings;
    const daily = await new MeetingStore(runtime.files, kit.paths.meeting).read();
    const live = liveMeetingsOf([{ team, booked, daily }, ...(await otherTeamsMeetingsOf(runtime, team))], now);
    return live.filter((each) => !(each.kind === 'booked' && each.team === team && each.meeting.id === meeting.id)).map((each) => liveNameOf(each, team));
}
/**
 * The clash of the team's meeting at its slot with the meetings on in the tree, as the tab's session reads it (T6141).
 * Only a meeting at its slot reads the tree, so a tab with none reads the team's meetings file alone; one at its slot
 * watches the team's daily meeting and every other team's meetings as well, since a start or end there changes it.
 */
async function clashRead(runtime, scope, meetings, now) {
    const meeting = slotMeetingOf(meetings, now);
    if (meeting === undefined || !scope.config.meetingNotices.enabled) {
        return { clash: null, watch: [] };
    }
    const { kit, roster, id } = scope;
    const team = kit.paths.team;
    const daily = await new MeetingStore(runtime.files, kit.paths.meeting).read();
    const others = await otherTeamsMeetingsRead(runtime, team);
    const live = liveMeetingsOf([{ team, booked: meetings, daily }, ...others.teams], now);
    return { clash: clashOf(meeting, live, { team, session: id, lead: roster.holderOf('lead') }), watch: [kit.paths.meeting, ...others.files] };
}
/** An answer with the notices sent, the clash, and when to ask again: within CLASH_RECHECK_MS while a clash is up. */
function dueAnswer(watch, notices, read, recheckAt, now) {
    const soon = read.clash === null ? recheckAt : Math.min(recheckAt ?? Infinity, now + CLASH_RECHECK_MS);
    return { kind: 'due', notices, clash: read.clash, watch: [...watch, ...read.watch], recheckAt: soon };
}
/**
 * `hook meeting-due`, run by the mod's MeetingHand in every open tab of the team once a file it watches changed or
 * the time it was told came (T1358, T2405). Each scheduled meeting with a notice stage due (`meetingNotices`: before
 * its slot, at it, missed after it) is marked notified under the meetings lock, so only one tab sends it: the OS
 * notification starts hidden (`osToast`), the tab shows it (`tabToast`), and a missed one goes to the lead's inbox
 * (`leadInbox`). While other meetings are on in the tree, the notice names them and offers remind or switch, and every
 * tab answers the clash for its band (T6141). A busy lock is asked again at the mod's next look.
 */
export async function meetingDue(args, runtime) {
    noPositionals(args);
    const scope = await wakeScopeOf(runtime, (await readHookInput(runtime)).event, false);
    if (scope.kind === 'off') {
        return answer(runtime, scope);
    }
    const { kit, config } = scope;
    const { files, clock } = runtime;
    const schedule = new MeetingSchedule(files, kit.paths.meetings);
    const watch = [kit.paths.meetings];
    const now = clock.now();
    const { meetings } = await schedule.read();
    const clash = await clashRead(runtime, scope, meetings, now);
    if (dueOf(meetings, now, config).length === 0) {
        return answer(runtime, dueAnswer(watch, [], clash, nextStageAt(meetings, now, config.meetingNotices), now));
    }
    let marked;
    try {
        marked = await fileLockOf(runtime, kit.paths.meetingsLock, config.lock).run(() => markDue(schedule, now, config));
    }
    catch (error) {
        if (error instanceof LockBusyError) {
            return answer(runtime, dueAnswer(watch, [], clash, now, now));
        }
        throw error;
    }
    const settings = config.meetingNotices;
    const notices = [];
    for (const { meeting, stage } of marked.due) {
        notices.push(noticeOf(meeting, stage, now, await onNowOf(runtime, kit, meeting, now)));
    }
    const zone = teamZone(config, runtime);
    for (const [index, notice] of notices.entries()) {
        const meeting = marked.due[index]?.meeting;
        if (meeting !== undefined) {
            // Beside the OS notice (#2806), from the host's alert job: the stage, the slot and the cards, never the about line.
            await raiseChatNotice(runtime, { paths: kit.paths, config, roster: scope.roster }, { kind: 'meeting', fields: { stage: notice.stage, slot: zone.clock(new Date(meeting.at)).slice(0, 5), cards: meeting.tasks.length } });
        }
        if (settings.osToast) {
            await showNotice(runtime.processes, runtime.platform, notice, runtime.env, runtime.cwd);
        }
        if (notice.stage === 'missed' && settings.leadInbox) {
            await tellLead(runtime, kit, config, scope.id, notice, now);
        }
    }
    return answer(runtime, dueAnswer(watch, settings.tabToast ? notices : [], clash, marked.recheckAt, now));
}
