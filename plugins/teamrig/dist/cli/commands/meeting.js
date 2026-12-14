import { join } from 'node:path';
import { identityOf } from "../host.js";
import { resetSummaryLine } from "../../budget/resets.js";
import { terminalOf } from "../../config/launch.js";
import { deliveryPlaces } from "../../delivery/places.js";
import { formatAddress } from "../../core/address.js";
import { sessionTabTitles } from "../../open/focus.js";
import { KIT_NAME } from "../../core/home.js";
import { SecretScanner } from "../../core/secrets.js";
import { postLine } from "../../inbox/inbox.js";
import { agendaLines, agendaSince, askedDecisions } from "../../meeting/agenda.js";
import { answeredIds, answeredKeys, carriedKeys } from "../../meeting/carried.js";
import { mergeDigestLines } from "../../meeting/merges.js";
import { decisionsByOwner, endNotice } from "../../meeting/notices.js";
import { ownerInRefusal, ownerStillIn } from "../../meeting/owner-left.js";
import { MeetingSchedule } from "../../meeting/schedule.js";
import { SPOTLIGHT_LOG, spotlightHolderPath, spotlightLine, startSpotlight } from "../../meeting/spotlight.js";
import { MEETING_LAPSE_MS, MeetingStore, phaseOf, startingKindOf, stoppedAt } from "../../meeting/state.js";
import { MergeLog } from "../../merge/merge-log.js";
import { pendingSteps } from "../../steps/pending.js";
import { RulesChangeLog, rulesChangeLines } from "../../rules/changes.js";
import { goalScores } from "../../register/goal-board.js";
import { windowOpensAfter } from "../../register/snapshot.js";
import { currentWeekOf } from "../../register/week.js";
import { fitLines } from "../../register/fit.js";
import { noPositionals, UsageError } from "../args.js";
import { readRunFiles } from "../hand-step-file.js";
import { withCardTexts } from "../card-texts.js";
import { callerOf } from "../inputs.js";
import { openTeamKit, requireConfig, rosterOf, sessionIdOf, teamZone } from "../kit.js";
import { subtreeOf } from "../roll-up.js";
import { EXIT, RefusedError } from "../runtime.js";
import { KitTreeGoals } from "../tree-goals.js";
import { loadTree } from "../tree.js";
import { weekLineOf } from "./budget.js";
import { read } from "./inbox.js";
import { inboxDepsOf } from "../inbox-deps.js";
import { decidedByOf, decisionAgendaOf } from "./meeting-registers.js";
import { agendaMeetingLines, bookDailyRest, clearForDailyStart, meetingEndScheduled, meetingPostponeScheduled, meetingStartNow, meetingStartScheduled, ownMeetingIdOf, postponeTimeOf, postponeToOf } from "./meetings.js";
import { taskTreeOf, weekFitOf } from "./register.js";
import { foldStats, statsTopLines } from "./stats.js";
import { agendaCallLines } from "./overview.js";
import { readDecisions } from "./read-decisions.js";
import { DOCUMENT_CONNECTORS } from "../../composition/document-connectors.js";
async function teamOfMeeting(runtime, access) {
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, access);
    const roster = await rosterOf(runtime, kit, config);
    // A config that fails to load its lead still reads (an agenda), and names none on the roster.
    const holder = roster.holderOf('lead');
    return { kit, config, roster, lead: holder !== undefined && roster.ids.includes(holder) ? holder : undefined };
}
/** The meeting kit of a team whose lead is known: the meeting is the lead's with the owner, over its subtree. */
async function meetingKitOf(runtime, { kit, config, roster }, lead) {
    const kitTree = await loadTree(runtime);
    const store = new MeetingStore(runtime.files, kit.paths.meeting);
    return { kit, config, roster, lead, leadName: roster.nameOf(lead) ?? lead, store, now: runtime.clock.now(), zone: teamZone(config, runtime), kitTree };
}
/** The caller's team, refused unless the caller is its lead: the meeting is the lead's with the owner, over its subtree. */
async function meetingKit(args, runtime, access) {
    noPositionals(args);
    const team = await teamOfMeeting(runtime, access);
    const caller = sessionIdOf(team.roster, callerOf(args.flags, runtime.env));
    const { lead, roster } = team;
    if (lead === undefined || caller !== lead) {
        throw new RefusedError(`only the lead${lead === undefined ? '' : ` (${roster.nameOf(lead) ?? lead})`} runs the owner's daily meeting; ` +
            `a meeting of your own with the owner: ${KIT_NAME} meeting start --about "<what>"`);
    }
    return meetingKitOf(runtime, team, lead);
}
/** The registers of the lead's team and of every team under it, depth first, its own first (subtreeOf). */
async function meetingRegisters(runtime, mk) {
    return subtreeOf(runtime, { kit: mk.kit, config: mk.config, roster: mk.roster }, mk.kitTree);
}
/**
 * The registers the agenda prints from: `meetingRegisters`, each with the description of its cards on the owner, which
 * the agenda prints as `what and why:` and a snapshot's task line leaves out (withCardTexts).
 */
async function agendaRegisters(runtime, mk) {
    const { own, teams } = await meetingRegisters(runtime, mk);
    const read = await Promise.all(teams.map((rolled) => withCardTexts(rolled)));
    return { own: read.find((rolled) => rolled.team === own.team) ?? own, teams: read };
}
/** How the lead's end lines name a session of the register: by its id in the lead's own team, by `<team>/<id>` in another. */
function sessionLabel({ below }, session) {
    return below === undefined ? session : formatAddress({ team: below, id: session });
}
/**
 * One inbox line to each session on the register's roster with decisions recorded on its tasks, and none to the rest;
 * prints a line for each it could not post to, and returns how many it told. A team under the lead's gets them from
 * the lead's `<team>/<id>`, scanned with both teams' secret patterns, as a line to another team is.
 */
async function tellDecided(runtime, mk, decided) {
    const { rolled, below, byOwner } = decided;
    const { inboxes } = inboxDepsOf(runtime, rolled.paths);
    const patterns = below === undefined ? mk.config.register.secretPatterns : [...mk.config.register.secretPatterns, ...rolled.config.register.secretPatterns];
    const secrets = new SecretScanner(patterns);
    const from = below === undefined ? mk.lead : formatAddress({ team: mk.kit.paths.team, id: mk.lead });
    const facts = { leadName: mk.leadName, at: mk.now, zone: mk.zone };
    let told = 0;
    for (const session of rolled.roster.ids) {
        const decisions = byOwner.get(session);
        if (from === session || decisions === undefined) {
            continue;
        }
        const problem = await postLine(inboxes, secrets, { to: session, from, text: endNotice(facts, decisions), now: new Date(mk.now) });
        if (problem === undefined) {
            told += 1;
        }
        else {
            runtime.out.stdout(`NOT TOLD ${sessionLabel(decided, session)}: ${problem}`);
        }
    }
    return told;
}
/** When the meeting before the open one or the next one stopped, from which the agenda counts the finished work. */
function previousEnd(phase) {
    if (phase.kind !== 'open') {
        return stoppedAt(phase);
    }
    return phase.meeting.since === null ? undefined : Date.parse(phase.meeting.since);
}
function phaseLine(phase, mk) {
    switch (phase.kind) {
        case 'none':
            return `MEETING none held yet; the agenda for the first (${KIT_NAME} meeting start opens it)`;
        case 'open':
            return `MEETING open since ${mk.zone.weekdayMinute(new Date(phase.meeting.startedAt))}: messages to ${mk.leadName} are held but CRITICAL ones`;
        case 'lapsed':
            return `MEETING the one started ${mk.zone.weekdayMinute(new Date(phase.meeting.startedAt))} was never ended and holds no message since ${mk.zone.weekdayMinute(new Date(phase.until))}; ${KIT_NAME} meeting end tells each session the decisions on its tasks`;
        case 'closed':
            return `MEETING none open, the last ended ${mk.zone.weekdayMinute(new Date(phase.until))}; the agenda for the next (${KIT_NAME} meeting start opens it)`;
    }
}
/**
 * The self-merges digest's input, from the agenda's start: the lead's team's merges log, then each other log of a team
 * under it (T2457), each path read once, as teams sharing a `delivery.dir` share its log.
 */
async function mergeDigestOf(runtime, mk, since, { own, teams }) {
    const pathOf = (rolled) => deliveryPlaces(rolled.config.delivery, rolled.paths).merges;
    const readAt = async (path) => ({ log: await new MergeLog(runtime.files, path).read(), path });
    const ownPath = pathOf(own);
    const seen = new Set([ownPath]);
    const below = [];
    for (const rolled of teams) {
        const path = pathOf(rolled);
        if (!seen.has(path)) {
            seen.add(path);
            below.push(rolled);
        }
    }
    return {
        own: await readAt(ownPath),
        below: await Promise.all(below.map(async (rolled) => ({ team: rolled.team, ...(await readAt(pathOf(rolled))) }))),
        since,
        zone: mk.zone,
        gated: teams.some((rolled) => rolled.config.pushGuard.pushToProtected === 'gated'),
    };
}
/**
 * Each team's rules change log, the lead's team's first, then each team under it (T6077): a lead that rewrote its
 * team's rules.md with `rules write`, from a sandbox too, shows at the owner's meeting.
 */
async function rulesChangesOf(runtime, { own, teams }) {
    const readOf = async (rolled, team) => {
        const log = new RulesChangeLog(runtime.files, rolled.paths.rulesChanges);
        return { team, path: log.path, log: await log.read() };
    };
    const below = teams.filter((rolled) => rolled.team !== own.team);
    return Promise.all([readOf(own, undefined), ...below.map((rolled) => readOf(rolled, rolled.team))]);
}
/** The range of the stats the agenda opens with: the last week, as `stats` reads by default. */
export const AGENDA_STATS_RANGE = '7d';
/**
 * The scoreboard's rows for the root team's ranked goals, over every register of its tree. A team with no ranked goal
 * reads no history: the done counts need the whole of it, and a meeting opens on this read.
 */
async function goalBoard(runtime, mk, { own, teams }) {
    const goalsOf = async (rolled) => new KitTreeGoals(runtime, rolled.paths, rolled.config).all();
    const goals = await goalsOf(own);
    if (![...goals.values()].some((goal) => goal.rank !== null)) {
        return [];
    }
    const board = await Promise.all(teams.map(async (rolled) => ({
        team: rolled.team === own.team ? undefined : rolled.team,
        tasks: [...(await rolled.history()).state.tasks.values()],
        tree: taskTreeOf(rolled, runtime),
        goals: await goalsOf(rolled),
        ranking: rolled.ranking,
    })));
    return goalScores(goals, board, mk.now);
}
/**
 * The agenda: the register's part (the goal scoreboard, then decisions and incidents, with those of every team under
 * the lead's, then late and done), the leaders' calls since the meeting before (agendaCallLines), the stats' top lines over the lead's tree (Health, flow, the days at the usage limit;
 * statsTopLines, the fold `stats` and the pane's Stats tab print), today's scheduled meetings and the missed ones, the
 * self-merges since the meeting before, the lead's inbox marked read, then the week's use and, under it, the planned
 * week's fit (as `plan` gives it).
 */
async function printAgenda(args, runtime, mk, phase) {
    const rolled = await agendaRegisters(runtime, mk);
    const { own, teams } = rolled;
    const { snapshot } = own;
    const since = agendaSince(previousEnd(phase), mk.now);
    const lines = agendaLines({
        ...decisionAgendaOf(rolled, runtime, mk.now, phase.kind === 'none' ? [] : phase.meeting.carried),
        since,
        steps: pendingSteps({ config: mk.kit.load }),
        lead: mk.lead,
        command: KIT_NAME,
        board: await goalBoard(runtime, mk, rolled),
        runFiles: await readRunFiles(runtime, teams.flatMap((rolled) => [...rolled.snapshot.state.tasks.values()])),
    });
    lines.forEach((line) => runtime.out.stdout(line));
    // The same window as DONE, so a call heard in the meeting before is not heard again.
    const calls = await readDecisions({ runtime, kit: mk.kit, config: mk.config }, DOCUMENT_CONNECTORS, () => since);
    agendaCallLines(calls.body.calls, mk.zone, KIT_NAME).forEach((line) => runtime.out.stdout(line));
    calls.problems.forEach((problem) => runtime.out.stdout(`PROBLEM ${problem}`));
    statsTopLines(await foldStats(runtime, rolled, AGENDA_STATS_RANGE), own.team, teams.map((team) => team.team)).forEach((line) => runtime.out.stdout(line));
    runtime.out.stdout(`  each other section: ${KIT_NAME} stats --tree --session ${mk.lead} (new work, speed, delays, waits, bugs, people, goals, areas)`);
    const scheduled = await new MeetingSchedule(runtime.files, mk.kit.paths.meetings).read();
    agendaMeetingLines(scheduled.meetings, mk.zone, mk.now).forEach((line) => runtime.out.stdout(line));
    mergeDigestLines(await mergeDigestOf(runtime, mk, since, rolled)).forEach((line) => runtime.out.stdout(line));
    rulesChangeLines(await rulesChangesOf(runtime, rolled), since, mk.zone).forEach((line) => runtime.out.stdout(line));
    await read({ ...args, flags: new Map([['session', mk.lead]]) }, runtime);
    runtime.out.stdout(await weekLineOf(runtime, mk.kit, mk.config, mk.roster));
    const resets = resetSummaryLine(mk.config.budget.resets, mk.now, mk.zone, KIT_NAME);
    if (resets !== undefined) {
        runtime.out.stdout(resets);
    }
    const week = currentWeekOf(snapshot, new Date(mk.now), mk.zone);
    if (week !== null) {
        fitLines(await weekFitOf(runtime, { own, teams: [own] }, week, false)).forEach((line) => runtime.out.stdout(`  ${line}`));
    }
}
/**
 * `meeting start`: opens the meeting and prints the agenda; it posts no line, as the hook tells each sender it
 * holds. A meeting already open stays as it is: its agenda prints. With an id, `meeting start M3` starts a scheduled
 * meeting instead (meetings.ts), and with `--about` any session's meeting with the owner on the spot (T2985).
 */
export async function meetingStart(args, runtime) {
    if (args.positionals.length > 0) {
        return meetingStartScheduled(args, runtime);
    }
    if (args.flags.has('about')) {
        return meetingStartNow(args, runtime);
    }
    const mk = await meetingKit(args, runtime, 'write');
    const phase = phaseOf(await mk.store.read(), mk.now);
    if (phase.kind === 'open') {
        runtime.out.stdout(`MEETING already open since ${mk.zone.weekdayMinute(new Date(phase.meeting.startedAt))}: messages to ${mk.leadName} are held but CRITICAL ones`);
        await printAgenda(args, runtime, mk, phase);
        return EXIT.ok;
    }
    await clearForDailyStart(args, runtime);
    const before = stoppedAt(phase);
    const meeting = {
        startedAt: new Date(mk.now).toISOString(),
        by: mk.lead,
        endedAt: null,
        since: before === undefined ? null : new Date(before).toISOString(),
        carried: phase.kind === 'none' ? [] : phase.meeting.carried,
        kind: startingKindOf(phase, mk.now, mk.zone),
    };
    await mk.store.write(meeting);
    const extra = meeting.kind === 'extra' ? ", an extra meeting after the day's daily one" : '';
    runtime.out.stdout(`MEETING started ${mk.zone.weekdayMinute(new Date(mk.now))}${extra}: messages to ${mk.leadName} are held but CRITICAL ones (the hook tells each sender)`);
    const spotlit = {
        titles: sessionTabTitles(mk.kit.paths.team, mk.leadName),
        meetingFile: mk.kit.paths.meeting,
        startedAt: meeting.startedAt,
        until: Date.parse(meeting.startedAt) + MEETING_LAPSE_MS,
        breakthroughFile: mk.kit.paths.meetingBreakthrough,
        log: join(mk.kit.paths.logs, SPOTLIGHT_LOG),
        holderFile: spotlightHolderPath(mk.kit.paths.kitHome),
    };
    const { spotlight } = mk.config.meeting;
    const line = spotlightLine(await startSpotlight(runtime, spotlight, terminalOf(mk.config, mk.lead), spotlit, runtime.cwd), spotlit, spotlight.dim);
    if (line !== undefined) {
        runtime.out.stdout(line);
    }
    await printAgenda(args, runtime, mk, { kind: 'open', meeting });
    runtime.out.stdout(`END ${KIT_NAME} meeting end --session ${mk.lead}: tells each session the decisions recorded on its tasks`);
    return EXIT.ok;
}
/** `meeting agenda`: the agenda now, during a meeting or to prepare the next one. */
export async function meetingAgenda(args, runtime) {
    const mk = await meetingKit(args, runtime, 'read');
    const phase = phaseOf(await mk.store.read(), mk.now);
    runtime.out.stdout(phaseLine(phase, mk));
    await printAgenda(args, runtime, mk, phase);
    return EXIT.ok;
}
/**
 * The team's register holding every event since `since`: its working set, or its whole history when the snapshot's
 * event window opens later (T4076), as a meeting that lapsed unended may hold decisions only the history keeps.
 */
async function withEventsSince(rolled, since) {
    return windowOpensAfter(rolled.snapshot, since) ? { ...rolled, snapshot: await rolled.history() } : rolled;
}
/**
 * Refuses to end the open daily meeting while the owner is still in it (#921): the lead's turn was started by a prompt
 * teamrig submitted and the owner prompted in the lead's tab under `meeting.ownerLeftMinutes` ago
 * (src/meeting/owner-left.ts).
 */
async function refuseWhileOwnerIn(runtime, mk, meeting, anyway) {
    const tab = { team: mk.kit.paths.team, session: mk.lead, callerIsMet: true };
    const minutes = await ownerStillIn(runtime.files, mk.kit.paths.kitHome, identityOf(runtime).sessionId, tab, mk.now, mk.config.meeting.ownerLeftMinutes);
    if (minutes !== undefined) {
        const endsAt = mk.zone.weekdayMinute(new Date(Date.parse(meeting.startedAt) + MEETING_LAPSE_MS));
        throw new RefusedError(ownerInRefusal({ what: 'the daily meeting', where: 'this tab', minutes, endsAt, anyway }));
    }
}
/**
 * `meeting end`: closes the open meeting, or one that lapsed unended, and tells each session whose tasks the lead
 * updated during the meeting those updates (the decisions recorded) by one inbox line, in a team under the lead's
 * too (T1018); a session with none gets no line. Every card the agenda asked that got no answer (a Decided or a Later)
 * carries over (carried.ts): recorded on the meeting, the next agenda asks it first (T2775). `meeting end <id>` ends a
 * scheduled meeting instead (meetings.ts), and with no id, the meeting on in the caller's tab, the lead's daily one
 * first (T2985). While the owner is still in the open meeting, a turn teamrig started is refused, `--owner-left` ending
 * it anyway (#921).
 */
export async function meetingEnd(args, runtime) {
    if (args.positionals.length > 0) {
        return meetingEndScheduled(args, runtime);
    }
    const inTab = await ownMeetingIdOf(args, runtime);
    if (inTab !== undefined) {
        return meetingEndScheduled({ ...args, positionals: [inTab] }, runtime);
    }
    if (args.flags.has('note')) {
        throw new UsageError('--note goes with meeting end <id>, a booked or on-the-spot meeting; the daily meeting records its decisions on the tasks');
    }
    await endDaily(runtime, await meetingKit(args, runtime, 'write'), args.switches.has('owner-left') ? undefined : `${KIT_NAME} meeting end --owner-left`);
    return EXIT.ok;
}
/**
 * Ends the open or lapsed daily meeting (meetingEnd), printing its lines; refused with none. An open one is refused while
 * the owner is still in it (#921), naming `anyway`, the command that ends it anyway; undefined, its run with
 * `--owner-left`, checks nothing.
 */
async function endDaily(runtime, mk, anyway) {
    const phase = phaseOf(await mk.store.read(), mk.now);
    if (phase.kind !== 'open' && phase.kind !== 'lapsed') {
        throw new RefusedError(`no meeting is open; ${KIT_NAME} meeting start opens one`);
    }
    const { meeting } = phase;
    if (phase.kind === 'open' && anyway !== undefined) {
        await refuseWhileOwnerIn(runtime, mk, meeting, anyway);
    }
    return closeDaily(runtime, mk, meeting, await cardsOf(runtime, mk, meeting));
}
async function cardsOf(runtime, mk, meeting) {
    const rollUp = await meetingRegisters(runtime, mk);
    const startedAt = Date.parse(meeting.startedAt);
    const own = await withEventsSince(rollUp.own, startedAt);
    const teams = await Promise.all(rollUp.teams.map((rolled) => (rolled === rollUp.own ? own : withEventsSince(rolled, startedAt))));
    const asked = askedDecisions(decisionAgendaOf(rollUp, runtime, mk.now, meeting.carried));
    const answered = answeredKeys(teams.map((rolled) => ({ events: rolled.snapshot.read.events, decidedBy: decidedByOf(rolled, own, mk.lead), team: rolled.team === own.team ? undefined : rolled.team })), startedAt);
    const anyAnswer = teams.some((rolled) => answeredIds(rolled.snapshot.read.events, startedAt, undefined).size > 0);
    return { startedAt, own, teams, carried: carriedKeys([...asked.daily, ...asked.batch], answered), anyAnswer };
}
/**
 * Ends the open daily meeting by itself once every card it asked has an answer (T6995): the lead recorded the owner's
 * last one (`update --decided` or `--later`), or the owner gave it (`owner decide` or `owner later`). Run after such a
 * write by `by`, the lead of the caller's team or its owner; it ends nothing for anyone else, outside an open meeting
 * (a lapsed one waits for `meeting end`), while a card is still open, or before any card got an answer in it, as a
 * meeting with no card goes on over the rest of its agenda. The owner just answered, so it ends without the owner-left
 * check (#921). A refusal while ending is named on stderr, never thrown: the write it follows stands.
 */
export async function endDailyIfAnswered(runtime, by) {
    const team = await teamOfMeeting(runtime, 'write');
    const { lead } = team;
    if (lead === undefined || (by.kind === 'session' && sessionIdOf(team.roster, by.caller) !== lead)) {
        return;
    }
    const mk = await meetingKitOf(runtime, team, lead);
    const phase = phaseOf(await mk.store.read(), mk.now);
    if (phase.kind !== 'open') {
        return;
    }
    const cards = await cardsOf(runtime, mk, phase.meeting);
    if (cards.carried.length > 0 || !cards.anyAnswer) {
        return;
    }
    runtime.out.stdout('MEETING every card asked has an answer, so it ends by itself');
    try {
        await closeDaily(runtime, mk, phase.meeting, cards);
    }
    catch (error) {
        if (!(error instanceof RefusedError)) {
            throw error;
        }
        runtime.out.stderr(`WARN the daily meeting did not end by itself (${KIT_NAME} meeting end ends it): ${error.message}`);
    }
}
/** Writes the meeting's end, tells each session the decisions on its tasks and prints the end's lines (endDaily). */
async function closeDaily(runtime, mk, meeting, { startedAt, teams, own, carried }) {
    await mk.store.write({ ...meeting, endedAt: new Date(mk.now).toISOString(), carried });
    const decided = teams.map((rolled) => {
        const below = rolled.team === own.team ? undefined : rolled.team;
        const { events } = rolled.snapshot.read;
        return { rolled, below, byOwner: decisionsByOwner(events, rolled.snapshot.state.tasks, decidedByOf(rolled, own, mk.lead), startedAt) };
    });
    let told = 0;
    for (const register of decided) {
        told += await tellDecided(runtime, mk, register);
    }
    const minutes = Math.round((mk.now - startedAt) / 60_000);
    runtime.out.stdout(`MEETING ended ${mk.zone.weekdayMinute(new Date(mk.now))} after ${minutes} min: messages to ${mk.leadName} go again; told ${told} session(s) the decisions on their tasks`);
    const recorded = decided.flatMap((register) => [...register.byOwner].flatMap(([owner, lines]) => lines.map((line) => `  ${sessionLabel(register, owner)} ${line}`)));
    runtime.out.stdout(recorded.length === 0
        ? `RECORDED nothing on another session's task during it: a decision the register lacks reaches no one (${KIT_NAME} update <id> --decided --note "..." --session ${mk.lead})`
        : `RECORDED ${recorded.length} decision(s), each told to its task's owner`);
    recorded.forEach((line) => runtime.out.stdout(line));
    if (carried.length > 0) {
        runtime.out.stdout(`CARRIED ${carried.length} card(s) with no answer to the next meeting, asked there first: ${carried.join(', ')}`);
    }
    return { startedAt, carried };
}
/**
 * `meeting postpone --in|--at|--tomorrow` (T2775): the owner stops the daily meeting before its cards are done. It ends
 * as `meeting end` does, so the answers recorded go to their owners and the open cards carry to the next daily
 * meeting, asked there first; `--tomorrow` leaves them for it. A time books the rest as a meeting with the lead
 * (M<n>), on the open cards of the lead's own team; none is booked when every card got an answer. While the owner is
 * still in the meeting, a turn teamrig started is refused as `meeting end` refuses it (#921). `meeting postpone <id>`
 * postpones a booked meeting instead (meetings.ts).
 */
export async function meetingPostpone(args, runtime) {
    if (args.positionals.length > 0) {
        return meetingPostponeScheduled(args, runtime);
    }
    if (args.flags.has('note')) {
        throw new UsageError('--note goes with meeting postpone <id>, a booked meeting; the daily meeting records its decisions on the tasks');
    }
    const mk = await meetingKit(args, runtime, 'write');
    // The time is read before the end, so a wrong one ends nothing.
    const to = postponeToOf(args, mk.now, mk.zone, true);
    const { startedAt, carried } = await endDaily(runtime, mk, args.switches.has('owner-left') ? undefined : `${KIT_NAME} meeting postpone ${postponeTimeOf(args)} --owner-left`);
    if (to.kind === 'next-daily') {
        runtime.out.stdout(`POSTPONED to the next daily meeting: it asks the ${carried.length} open card(s) first`);
    }
    else if (carried.length === 0) {
        runtime.out.stdout('POSTPONED nothing: every card asked got an answer, so no meeting is booked');
    }
    else {
        const about = `the rest of the daily meeting of ${mk.zone.weekdayMinute(new Date(startedAt))}: ${carried.length} open card(s)`;
        await bookDailyRest(args, runtime, { at: to.at, tasks: carried.filter((key) => !key.includes('/')), about });
    }
    return EXIT.ok;
}
