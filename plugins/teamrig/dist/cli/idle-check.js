import { dirname } from 'node:path';
import { LeadTree } from "../config/lead-tree.js";
import { liveRunsOf } from "../delivery/detached-runs.js";
import { detachedDirOf } from "../delivery/places.js";
import { KIT_NAME } from "../core/home.js";
import { resumeVerdict } from "../hiring/rehire.js";
import { bookedMeetingOf, MeetingSchedule } from "../meeting/schedule.js";
import { workCutOffBy } from "../open/end-tab.js";
import { readRunningWork } from "../refresh/running.js";
import { RefreshStore } from "../refresh/store.js";
import { parkRulesOf } from "../register/park.js";
import { waitSpelling } from "../register/waits.js";
import { lastTurnAtOf, soonTimeWaitOf, tabActivityOf, TIME_WAIT_GUARD_MINUTES } from "../sessions/idle.js";
import { leaderHoldOf, leadNeverCloses } from "../sessions/leader-hold.js";
import { runningPlaces } from "../sessions/measure.js";
import { lastReopenOf, SessionLog } from "../sessions/log.js";
import { sessionPlacesOf } from "./session-places.js";
import { REPLY_TAIL_BYTES } from "../turn-log/reply.js";
import { seenLinesOf, unseenLinesOf } from "../inbox/inbox.js";
import { asksNowOf, urgentLinesText, WakeAsks } from "../wake/asks.js";
import { startableTasks } from "../wake/day-start.js";
import { startableUnderGate } from "../wake/start-gate.js";
import { queuedTasksOf } from "../wake/rush-poke.js";
import { inboxDepsOf } from "./inbox-deps.js";
import { readStartGate } from "./start-gate.js";
import { readIdlePassState } from "./idle-pass-check.js";
import { measureTranscript } from "./commands/rehire.js";
import { hostProgramsOf, recordHostNameOf, sessionProcessCheckOf, sessionTranscriptsIfKnown, transcriptsIfKept } from "./host.js";
import { teamZone } from "./kit.js";
import { RefusedError } from "./runtime.js";
import { teamRegister } from "./team-register.js";
const MINUTE_MS = 60_000;
/** `quiet <n> min, its AI CLI holds <MB> MB[, <MB> MB committed][; its resume ... ran no turn ...]`, as close and the idle pass print it. */
export function closableText(closable) {
    const committed = closable.committedMb === undefined ? '' : `, ${closable.committedMb} MB committed`;
    const stalled = closable.resumeStalled ? `; its resume of ${closable.record.hostSession} ran no turn since its reopen, so it reopens fresh` : '';
    return `quiet ${closable.idleMinutes} min, its AI CLI holds ${closable.heldMb} MB${committed}${stalled}`;
}
/** Why a tab's last turn keeps it open (or refuses the owner's wake), by where it stands. */
export const TAB_ACTIVITY_CLAUSES = {
    turn: 'is in a turn',
    call: 'is at a tool call (running, or waiting on a permission or an answer)',
    question: 'put a decision to the person and waits for the answer',
};
/** The facts for every session of the roster; refuses when the host's processes cannot be listed. */
export async function idleFactsOf(runtime, kit, config, roster) {
    const now = runtime.clock.now();
    const found = await sessionPlacesOf(runtime, kit.paths, roster.ids);
    if (found === undefined) {
        throw new RefusedError(`${KIT_NAME} could not list the host's processes, so it cannot tell which sessions run`);
    }
    const { snapshot, elsewhere } = await teamRegister(runtime, kit.paths, config).snapshotWithElsewhere();
    const store = new WakeAsks(runtime.files, kit.paths.wakeAsks);
    const asks = new Map();
    for (const id of roster.ids) {
        // A timed ask counts from its time, and only while its line is unseen.
        asks.set(id, (await asksNowOf(await store.read(id), now, () => unseenLinesOf(inboxDepsOf(runtime, kit.paths), id), (notShownBy) => seenLinesOf(inboxDepsOf(runtime, kit.paths), id, notShownBy))).asks);
    }
    const { meetings } = await new MeetingSchedule(runtime.files, kit.paths.meetings).read();
    const refresh = new RefreshStore(runtime.files, kit.paths);
    const readyHandovers = new Set();
    for (const id of roster.ids) {
        if ((await refresh.readyHandover(id)) !== undefined) {
            readyHandovers.add(id);
        }
    }
    const runs = await liveRunsOf({ files: runtime.files, alive: (pid) => runtime.sessionProcesses.alive(pid) }, detachedDirOf(config.delivery, kit.paths), kit.paths.team);
    const queued = new Map(roster.ids.map((id) => [id, queuedTasksOf(runs, id)]));
    const woken = (await readIdlePassState(runtime.files, kit.paths))?.woken ?? {};
    const { records: logged } = await new SessionLog(runtime.files, kit.paths.sessionLog).read();
    const reopens = new Map(roster.ids.flatMap((id) => {
        const reopen = lastReopenOf(logged, id);
        return reopen === undefined ? [] : [[id, reopen]];
    }));
    const startGate = await readStartGate(runtime, kit.paths, config, snapshot.state.tasks, now);
    return { records: found.records, places: found.places, tasks: snapshot.state.tasks, elsewhere, asks, meetings, readyHandovers, queued, woken, reopens, startGate, now, zone: teamZone(config, runtime) };
}
/**
 * The transcript of `record`'s host session, measured: the one its start recorded while a file is there, else
 * the one of its session id in any project folder (T1357: a running session's transcript can leave the folder its
 * start recorded; seen 10-28, two sessions re-filed under the project folder of the worktree they moved to).
 * Undefined when it has none.
 */
async function measuredTranscriptOf(runtime, record, sessions, project) {
    if (record.transcript !== undefined) {
        const recorded = measuredOf(await measureTranscript(runtime, record.transcript));
        if (recorded !== undefined) {
            return recorded;
        }
    }
    const found = await sessions?.fileOf(record.hostSession, project);
    return found === undefined ? undefined : measuredOf(await measureTranscript(runtime, found));
}
/** The last REPLY_TAIL_BYTES of `transcript`, and whether that cut off its start. */
async function transcriptTailOf(runtime, transcript) {
    const tail = (await runtime.files.readTail(transcript, REPLY_TAIL_BYTES)) ?? '';
    return { tail, cut: Buffer.byteLength(tail, 'utf8') >= REPLY_TAIL_BYTES };
}
/**
 * Where `record`'s tab stands now, read from its transcript's last turn as the idle check reads it: undefined when no
 * transcript of its host session is found, or on a host whose transcript teamrig cannot read. `owner wake` then posts
 * its line: with the tab's state unknown, the wake waits for the tab's next prompt as any inbox line does.
 */
export async function tabActivityNow(runtime, record, project) {
    const reader = transcriptsIfKept(runtime);
    if (reader === undefined) {
        return undefined;
    }
    const last = await measuredTranscriptOf(runtime, record, sessionTranscriptsIfKnown(runtime), project);
    if (last === undefined) {
        return undefined;
    }
    const { tail, cut } = await transcriptTailOf(runtime, last.transcript);
    return tabActivityOf(reader, tail, cut);
}
/**
 * Why `id` stays open as a leader (the lead or a sub-lead) that would otherwise close: a task waiting on its answer,
 * or a session it leads that runs (`leaderHoldOf`); undefined for a session that leads no one, or a leader neither
 * holds.
 */
function leaderHoldOfSession(config, roster, facts, id) {
    const tree = new LeadTree(config);
    if (!tree.isLeader(id)) {
        return undefined;
    }
    const running = new Set(runningPlaces(facts.places).map((place) => place.id));
    const ownerMarker = id === tree.lead ? config.register.ownerSource : undefined;
    const hold = leaderHoldOf({ leader: id, tasks: facts.tasks, ownerMarker, led: tree.groupOf(id), running });
    if (hold === undefined) {
        return undefined;
    }
    if (hold.kind === 'leads') {
        return `leads ${roster.nameOf(hold.session) ?? hold.session} (session ${hold.session}), which is running`;
    }
    return `has ${hold.task.id} waiting on it (${waitSpelling(hold.reason)})`;
}
/**
 * The pass's wake that still answers for `ids`: one that named every one of them, with the session's quiet spell
 * begun under `closeIdleMs` after it, as when it answered that wake and went quiet again. A session that worked on
 * past that has a new quiet spell, and is woken again before it closes.
 */
function wokenFor(mark, ids, lastTurnAt, closeIdleMs) {
    return mark !== undefined && ids.every((id) => mark.ids.includes(id)) && lastTurnAt < mark.at + closeIdleMs ? mark : undefined;
}
function measuredOf(last) {
    const { changedAt } = last;
    return changedAt === undefined ? undefined : { ...last, changedAt };
}
/**
 * Why `id` is never closed, whatever it runs, as the clause after its name: the delivery owner's role or a lead's
 * that open.idle.leaders keeps, open.idle.keepOpen, or a started booked owner meeting it is in. Undefined: none holds.
 */
export function neverClosedWhy(config, roster, facts, id) {
    // A child team's lead is judged like any session unless open.idle.leaders is all: only the root's lead is kept (T3387).
    const kept = roster.rolesOf(id).filter((role) => role === 'deliveryOwner' || (role === 'lead' && leadNeverCloses(config.open.idle, config.team)));
    if (kept.length > 0) {
        return `holds the ${kept.join(' and ')} role: ${KIT_NAME} never closes it`;
    }
    if (config.open.idle.keepOpen.includes(id)) {
        return `is in open.idle.keepOpen: ${KIT_NAME} never closes it`;
    }
    // The owner talks to the tab, not to the session's transcript, so a meeting's idle minutes say nothing (T2542).
    const meeting = bookedMeetingOf(facts.meetings, id, facts.now);
    return meeting === undefined ? undefined : `is in the owner's open meeting ${meeting.id}: ${KIT_NAME} keeps it open until the meeting ends`;
}
/**
 * The work `id` can start within `maxPriority` and its rest's exemption, most urgent first (`startableTasks`), less the
 * work the WIP rule would refuse at its start (`startableUnderGate`, T6534).
 */
export function startableOf(config, facts, id, cap) {
    const { tasks, elsewhere, now, zone, startGate } = facts;
    return startableUnderGate(startableTasks(tasks, elsewhere, id, now, zone, parkRulesOf(config), cap.maxPriority, cap.exemption, cap.awake === true), tasks, elsewhere, now, zone, startGate);
}
/**
 * Whether `id` closes, with the checks in the order they cost: the delivery owner's role or a lead's that
 * open.idle.leaders keeps, open.idle.keepOpen or a started booked owner meeting it is in that keeps it, not running in
 * the host's process list, an urgent line waiting to wake it (closed, it would
 * reopen at the next pass for it), as a leader a task waiting on its answer or a session it leads that runs (T3387), a
 * time wait of its own ending soon, quiet too briefly since the latest of its last own transcript entry, its tab's
 * start (its record's time) and teamrig's newest reopen of it in the session log (T6922), a
 * transcript in a project folder no folder `open` could resume it in has (`resumeFolderOf`: the project, or a folder
 * it ran in, which its close records), a turn not ended (under way, at a tool call, or a decision put to the person),
 * work running in the background, work it can start within `maxPriority`, a last session too big or old to resume
 * unless its refresh is ready (its reopen then starts fresh on its handover, T1248), its
 * process no longer a Claude Code, or shells
 * an end would cut off. The first that holds keeps it open. The last two look at the host's processes one by one
 * (about a second each on Windows), so only a session every other check would close pays for them.
 *
 * The lead's restart of a session whose refresh is ready (`readyClosesAtOnce`) skips the urgent lines, the quiet
 * minutes and the work it can start (T6535, T6550): its fresh start takes the lines and the work.
 *
 * Work it can start never keeps a quiet session for good (T1247, #1354): a task with a run of its own in the
 * host queue does not count, as the run's end wakes it; for the rest the pass wakes it first (`wake`), keeps it while
 * that wake is under `open.headroom.closeIdleMinutes` old, and then lets the checks after it close it, so one
 * unanswered wake closes it. It reopens as any closed session does, for work handed to it or a line that wakes it.
 */
export async function idleVerdictOf(runtime, config, roster, facts, id, options) {
    const label = `${roster.nameOf(id) ?? id} (session ${id})`;
    const keep = (why) => ({ kind: 'keep', why: `${label} ${why}` });
    const notRunning = 'is not running: nothing to close';
    const never = neverClosedWhy(config, roster, facts, id);
    if (never !== undefined) {
        return keep(never);
    }
    const record = facts.records.get(id);
    const place = facts.places.find((each) => each.id === id);
    if (place?.state !== 'running') {
        return keep(notRunning);
    }
    // Found by its launcher alone, the tab's record (if any) names another run's conversation, so nothing here tells
    // how long this one has been quiet or where it would resume (T7746).
    if (record === undefined || place.found === 'launcher') {
        return keep('runs in a tab its start hook recorded nothing of, so its idle time is unknown');
    }
    const { now, zone, tasks } = facts;
    const restart = options.readyClosesAtOnce === true && facts.readyHandovers.has(id);
    const asks = facts.asks.get(id) ?? [];
    if (asks.length > 0 && !restart) {
        return keep(`has ${urgentLinesText(asks)} waiting to wake it`);
    }
    const hold = leaderHoldOfSession(config, roster, facts, id);
    if (hold !== undefined) {
        return keep(hold);
    }
    const soon = soonTimeWaitOf(tasks, id, options.maxPriority, now, zone, options.awake === true);
    if (soon !== undefined) {
        return keep(`waits until ${zone.clock(new Date(soon.at))} on ${soon.task.id}, under ${TIME_WAIT_GUARD_MINUTES} min away`);
    }
    const sessions = sessionTranscriptsIfKnown(runtime);
    const last = await measuredTranscriptOf(runtime, record, sessions, options.project);
    if (last === undefined) {
        return keep(`has no transcript of Claude Code session ${record.hostSession} in any project folder, so its idle time is unknown`);
    }
    // Unread, a transcript shows no work running: a close then could cut some off.
    const reader = transcriptsIfKept(runtime);
    if (reader === undefined) {
        return keep('runs on a host whose transcript teamrig cannot read, so what it still runs is unknown');
    }
    const { tail, cut } = await transcriptTailOf(runtime, last.transcript);
    // A tail with no timed own entry falls back to the file's last change, which is never earlier. `now` is read before
    // the transcript, so an entry the tab wrote meanwhile (or a clock ahead of this host's) is stamped after it: quiet 0 min.
    const lastTurnAt = lastTurnAtOf(reader, tail, cut) ?? last.changedAt;
    // A tab started or reopened since its last turn is quiet only from then (T6922): a resumed tab may write nothing for
    // minutes, and read from its old transcript alone it was closed at the next pass, reopened, closed again, 50 times.
    // An unparsable instant counts as no start or reopen, so it can never make the quiet time NaN.
    const reopen = facts.reopens.get(id);
    const reopenAt = reopen === undefined ? Number.NaN : Date.parse(reopen.at);
    const quietSince = Math.max(...[lastTurnAt, Date.parse(record.at), reopenAt].filter(Number.isFinite));
    // A reopen that resumed this very host session and was followed by no turn is a resume the host never ran (T6974).
    const resumeStalled = reopen?.resumed === record.hostSession && Number.isFinite(reopenAt) && lastTurnAt < reopenAt;
    const idleMinutes = Math.max(0, Math.floor((now - quietSince) / MINUTE_MS));
    const needed = config.open.headroom.closeIdleMinutes;
    if (idleMinutes < needed && !restart) {
        return keep(`has been quiet ${idleMinutes} min; it closes after ${needed} (open.headroom.closeIdleMinutes)`);
    }
    if (sessions === undefined) {
        return keep('runs on a host whose transcripts folder teamrig does not know, so the folder it would be resumed in is unknown');
    }
    const folder = sessions.resumeFolderOf(last.transcript, tail, options.project);
    if (folder === undefined) {
        return keep(`could not be resumed once closed (its transcript is in ${dirname(last.transcript)}, the project folder of neither ${options.project} nor a folder it ran in)`);
    }
    const activity = tabActivityOf(reader, tail, cut);
    if (activity !== 'idle') {
        return keep(TAB_ACTIVITY_CLAUSES[activity]);
    }
    if ((await readRunningWork(reader, runtime.files, last.transcript, now)) > 0) {
        return keep('still runs background work its transcript shows');
    }
    const queued = facts.queued.get(id);
    // A team past its tab cap may close a session with work (`heldByCap`): its lowest-ranked sessions go first.
    const startable = startableOf(config, facts, id, options).filter((task) => queued?.has(task.id) !== true);
    if (startable.length > 0 && options.heldByCap === undefined && !restart) {
        const ids = startable.map((task) => task.id);
        const work = `has work it can start (${ids.join(', ')})`;
        const woken = wokenFor(facts.woken[id], ids, lastTurnAt, needed * MINUTE_MS);
        if (woken === undefined) {
            return { kind: 'wake', ids, why: `${label} ${work} and has been quiet ${idleMinutes} min: the idle pass wakes it for that work, and closes it if it stays quiet ${needed} min after (open.headroom.closeIdleMinutes)` };
        }
        const closesAt = woken.at + needed * MINUTE_MS;
        if (now < closesAt) {
            return keep(`${work}, woken for it at ${zone.clock(new Date(woken.at))}: it closes at ${zone.clock(new Date(closesAt))} if still quiet`);
        }
        // A wake whose line never went out (one marked in dry-run, or a failed post) closes nobody: it is tried again, once
        // per closeIdleMinutes.
        if (!woken.posted && config.open.idle.mode === 'on') {
            return { kind: 'wake', ids, why: `${label} ${work}; its wake at ${zone.clock(new Date(woken.at))} posted no line, so the idle pass wakes it again rather than close it` };
        }
    }
    const resume = resumeVerdict({ host: recordHostNameOf(runtime, record), hostSession: record.hostSession, changedAt: last.changedAt, tokens: last.tokens }, config.hiring, now);
    // A ready refresh reopens fresh on its handover (open.ts, T2354), so the size of the old context no longer matters.
    if (resume.kind === 'fresh' && !facts.readyHandovers.has(id)) {
        return keep(`could not be resumed once closed (${resume.detail}); retire it with its handover instead`);
    }
    const claude = await runtime.sessionProcesses.describe(record.claudePid);
    if (claude === undefined || !sessionProcessCheckOf(runtime)(claude)) {
        return keep(notRunning);
    }
    const cutOff = await workCutOffBy(lookEnderOf(runtime), claude);
    if (cutOff !== undefined) {
        return { kind: 'keep', why: `${label}: ${cutOff}` };
    }
    return { kind: 'close', closable: { record, claude, heldMb: place.treeMb, committedMb: place.committedMb, idleMinutes, folder, resumeStalled } };
}
/** What ends a session's tab and checks what that would cut off, from the runtime. */
export function enderOf(runtime) {
    return { processes: runtime.sessionProcesses, clock: runtime.clock, sleep: runtime.sleep, platform: runtime.platform, hostPrograms: hostProgramsOf(runtime) };
}
/**
 * The time a hook's idle verdicts leave before the hook's lock deadline: a second look at a session's shells that
 * would end later is not taken, so the pass still records and the hook still answers its own tab (#2901).
 */
export const LOOK_MARGIN_MS = 10_000;
/** {@link enderOf} for an idle verdict: inside a hook, its second looks end `LOOK_MARGIN_MS` before the lock deadline. */
function lookEnderOf(runtime) {
    const ender = enderOf(runtime);
    return runtime.lockDeadline === undefined ? ender : { ...ender, lookDeadline: runtime.lockDeadline - LOOK_MARGIN_MS };
}
