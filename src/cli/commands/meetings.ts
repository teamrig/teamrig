import { join } from 'node:path';
import { sessionTerminalOf, terminalOf } from '../../config/launch.ts';
import { identityOf } from '../host.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { KIT_NAME } from '../../core/home.ts';
import { sessionDisplay } from '../../core/ids.ts';
import { hasUnprintable } from '../../core/printable.ts';
import { MS_PER_MINUTE } from '../../core/time.ts';
import type { FileLock } from '../../core/lock.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { TimeZone } from '../../core/zone.ts';
import { inboxLineOf, postLines } from '../../inbox/inbox.ts';
import { lineHash } from '../../inbox/line-hash.ts';
import {
  ABOUT_MAX,
  byTime,
  DEFAULT_MEETING_MINUTES,
  endedAtOf,
  isMeetingId,
  isMissed,
  isOpenMeeting,
  meetingInTabOf,
  meetingsOnOf,
  MeetingSchedule,
  nextMeetingId,
  type MeetingsRead,
  type MeetingStatus,
  type ScheduledMeeting,
} from '../../meeting/schedule.ts';
import { answeredIds } from '../../meeting/carried.ts';
import { liveMeetingsOf, liveRefusal, type LiveMeeting, type LiveWays, type TeamMeetings } from '../../meeting/live.ts';
import { inMinutes, minutesIn, partHeldNote, POSTPONE_IN_MAX_MINUTES, restOf, type PostponeTo } from '../../meeting/postpone.ts';
import { meetingRows } from '../../meeting/rows.ts';
import { SPOTLIGHT_LOG, spotlightHolderPath, spotlightLine, startSpotlight, type SpotlightPlace } from '../../meeting/spotlight.ts';
import { SpotlitStore, spotlitUntil } from '../../meeting/spotlit.ts';
import { ownerInRefusal, ownerStillIn } from '../../meeting/owner-left.ts';
import { MEETING_LAPSE_MS, MeetingStore, phaseOf } from '../../meeting/state.ts';
import { WAKE_TICK_MS } from '../../mod/wake-hand.ts';
import { sessionTabTitles } from '../../open/focus.ts';
import { shellCommand } from '../../open/quote.ts';
import { WakeAsks, type WakeAsk } from '../../wake/asks.ts';
import { noPositionals, onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf, instantOf, listOf, taskIdOf } from '../inputs.ts';
import { findTeam, openKit, requireConfig, rosterOf, sessionIdOf, teamZone, type Access, type Kit } from '../kit.ts';
import { liveRunOf } from '../live-run.ts';
import { runBy } from '../agent-run.ts';
import { teamSessionOf } from './hook-input.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { focusLine, openSession } from './open.ts';
import { ownRegister } from './register.ts';
import { sessionProjectOf } from './setup.ts';
import { fileLockOf } from '../file-locks.ts';
import { focusSession } from '../focus-session.ts';
import { loadTree } from '../tree.ts';
import { otherTeamsMeetingsOf } from '../tree-meetings.ts';

/**
 * `meeting schedule|list|move|start <id>|start --about|end <id>|drop` (T1358): the owner's meetings with one session,
 * any session, a worker's as well as a lead's, at a set time or on the spot (T2985), apart from the daily meeting with
 * the lead (meeting.ts). The lead or the session met books, moves, ends and drops one; the session met and those
 * joining get one inbox line when it is booked, moved, started or dropped. Any session starts one, as the owner does
 * from whichever tab they are in: its opening prompt reaches the session met as an urgent line its idle tab wakes on,
 * or opens its tab when none runs. While it is on, that tab is in meeting mode: messages to its session are held
 * (hook-meeting.ts), the picker guard asks in plain text and its status line leads with the meeting's title. Every
 * change is made under the team's meetings lock, so two sessions never book one id.
 */

/** The longest meeting a schedule takes, in minutes: a working day. */
export const MEETING_MINUTES_MAX = 480;

const SECOND_MS = 1000;

interface MeetingsKit {
  readonly kit: Kit;
  /** The team whose schedule this is. */
  readonly team: string;
  /** The caller leads a team above this one, and booked through `--meets <team>/<id>` (#834). */
  readonly leadAbove: boolean;
  /** The pointer file or `$TEAMRIG_TEAM` the team was found by, which names the team's project folder. */
  readonly from: string;
  readonly config: KitConfig;
  readonly roster: Roster;
  readonly caller: string;
  readonly schedule: MeetingSchedule;
  readonly lock: FileLock;
  readonly now: number;
  readonly zone: TimeZone;
}

async function meetingsKit(args: ParsedArgs, runtime: CliRuntime, access: Access): Promise<MeetingsKit> {
  const found = await findTeam(runtime);
  const kit = await openKit(runtime, found.team);
  const config = requireConfig(kit, runtime, access);
  const roster = await rosterOf(runtime, kit, config);
  const { files, clock } = runtime;
  return {
    kit,
    team: found.team,
    leadAbove: false,
    from: found.from,
    config,
    roster,
    caller: sessionIdOf(roster, callerOf(args.flags, runtime.env)),
    schedule: new MeetingSchedule(files, kit.paths.meetings),
    lock: fileLockOf(runtime, kit.paths.meetingsLock, config.lock),
    now: clock.now(),
    zone: teamZone(config, runtime),
  };
}

/**
 * The kit and session `--meets` names: a bare id or name on the caller's own team, or `<team>/<id>` on a team below it
 * (#834), booked in that team's schedule so its tab, status line and held messages see the meeting as one of its
 * own. Only the caller's own lead books for another team, and that team's lines name it `<team>/<id>`.
 */
async function meetsOf(runtime: CliRuntime, mk: MeetingsKit, access: Access, meets: string): Promise<{ readonly mk: MeetingsKit; readonly session: string }> {
  const slash = meets.indexOf('/');
  const team = slash < 0 ? undefined : meets.slice(0, slash);
  if (team === undefined || team === mk.team) {
    return { mk, session: sessionIdOf(mk.roster, slash < 0 ? meets : meets.slice(slash + 1)) };
  }
  const { tree } = await loadTree(runtime);
  // Below only, as audit, exec and budget: the booking acts as a lead above the team met (leadAbove).
  if (!tree.ancestorsOf(team).includes(mk.team)) {
    throw new RefusedError(`team ${team} is not below team ${mk.team}: --meets <team>/<id> names a session of a team below yours`);
  }
  const lead = mk.roster.holderOf('lead');
  if (mk.caller !== lead) {
    throw new RefusedError(`only the lead${lead === undefined ? '' : ` (${mk.roster.nameOf(lead) ?? lead})`} books a meeting for a session of team ${team}`);
  }
  const kit = await openKit(runtime, team);
  const config = requireConfig(kit, runtime, access);
  const roster = await rosterOf(runtime, kit, config);
  const other: MeetingsKit = {
    ...mk,
    kit,
    team,
    leadAbove: true,
    config,
    roster,
    caller: `${mk.team}/${mk.caller}`,
    schedule: new MeetingSchedule(runtime.files, kit.paths.meetings),
    lock: fileLockOf(runtime, kit.paths.meetingsLock, config.lock),
    zone: teamZone(config, runtime),
  };
  return { mk: other, session: sessionIdOf(roster, meets.slice(slash + 1)) };
}

/**
 * One meeting as a list line: its id, status (a scheduled one past its slot reads missed), time, length, sessions,
 * tasks and what it is about. A started meeting's time is when it was held, its booked slot after it, since the owner
 * may start one hours off its slot.
 */
export function meetingLine(meeting: ScheduledMeeting, zone: TimeZone, now: number): string {
  const joining = meeting.with.length === 0 ? '' : ` with ${meeting.with.join(', ')}`;
  const tasks = meeting.tasks.length === 0 ? '' : `, tasks ${meeting.tasks.join(' ')}`;
  return `${meeting.id} ${statusAndWhen(meeting, zone, now)}, ${meeting.minutes} min, ${meeting.session}${joining}${tasks} | ${meeting.about}`;
}

/**
 * `<status>, <booked slot>` for a meeting never started; `started <at> (booked <slot>)` for one on; `<status>, held
 * <start> to <end> (booked <slot>)` for one ended or dropped after its start.
 */
function statusAndWhen(meeting: ScheduledMeeting, zone: TimeZone, now: number): string {
  const booked = zone.weekdayMinute(new Date(meeting.at));
  if (meeting.startedAt === null) {
    return `${isMissed(meeting, now) ? 'missed' : meeting.status}, ${booked}`;
  }
  const start = new Date(meeting.startedAt);
  const endedAt = endedAtOf(meeting);
  if (endedAt === null) {
    return `started ${zone.weekdayMinute(start)} (booked ${booked})`;
  }
  const end = new Date(endedAt);
  const held = zone.day(start) === zone.day(end) ? `${zone.weekday(start)} ${zone.day(start).slice(5)} ${zone.clockSpan(start, end)}` : `${zone.weekdayMinute(start)} to ${zone.weekdayMinute(end)}`;
  return `${meeting.status}, held ${held} (booked ${booked})`;
}

/** The open meetings to hold by the end of today on the team's clock, by time: today's, and any missed before. */
export function meetingsToday(meetings: readonly ScheduledMeeting[], zone: TimeZone, now: number): ScheduledMeeting[] {
  const today = zone.day(new Date(now));
  return byTime(meetings.filter((meeting) => isOpenMeeting(meeting) && zone.day(new Date(meeting.at)) <= today));
}

/** The daily agenda's MEETINGS section: today's scheduled meetings and the missed ones, each as `meeting list` shows it. */
export function agendaMeetingLines(meetings: readonly ScheduledMeeting[], zone: TimeZone, now: number): string[] {
  const today = meetingsToday(meetings, zone, now);
  if (today.length === 0) {
    return ['MEETINGS 0 today'];
  }
  return [
    `MEETINGS ${today.length} today or missed`,
    ...today.map((meeting) => `  ${meetingLine(meeting, zone, now)}`),
    `  The owner starts one with ${KIT_NAME} meeting start <id>; a missed one is moved (${KIT_NAME} meeting move <id> --at <time>) or dropped.`,
  ];
}

/** A meeting's clock on `start`'s line: when it was started, else its booked slot. */
function startClockOf(meeting: ScheduledMeeting, zone: TimeZone): string {
  return meeting.status === 'started' && meeting.startedAt !== null ? `started ${zone.clock(new Date(meeting.startedAt))}` : zone.clock(new Date(meeting.at));
}

/**
 * `start`'s MEETINGS line: today's and the missed meetings `session` is met in or joins, every one for the lead;
 * undefined when there are none.
 */
export function startMeetingLine(meetings: readonly ScheduledMeeting[], zone: TimeZone, now: number, session: string, lead: boolean): string | undefined {
  const shown = meetingsToday(meetings, zone, now).filter((meeting) => lead || meeting.session === session || meeting.with.includes(session));
  if (shown.length === 0) {
    return undefined;
  }
  const entries = shown.map((meeting) => {
    const when = isMissed(meeting, now) ? `missed (${zone.weekdayMinute(new Date(meeting.at))})` : startClockOf(meeting, zone);
    const joining = meeting.with.length === 0 ? '' : ` with ${meeting.with.join(', ')}`;
    const tasks = meeting.tasks.length === 0 ? '' : ` on ${meeting.tasks.join(' ')}`;
    return `${meeting.id} ${when} ${meeting.session}${joining}${tasks}`;
  });
  return `MEETINGS today: ${entries.join('; ')}`;
}

function detailLines(meeting: ScheduledMeeting): string[] {
  return [...(meeting.brief === null ? [] : [`    brief: ${meeting.brief}`]), ...(meeting.note === null ? [] : [`    note: ${meeting.note}`])];
}

/** A text flag that is one line of plain text (no control or format character), at most ABOUT_MAX characters, no secret. */
function lineOf(flag: string, text: string, secrets: SecretScanner): string {
  const line = text.trim();
  if (line === '' || /[\r\n]/.test(line)) {
    throw new UsageError(`${flag} is one non-empty line`);
  }
  // It is printed in every tab of the meeting, the status line too, where a control or bidi mark would act and a
  // zero-width character would hide text (T3016).
  if (hasUnprintable(line)) {
    throw new UsageError(`${flag} holds a control character or invisible format character: type it as plain text`);
  }
  const length = [...line].length;
  if (length > ABOUT_MAX) {
    throw new UsageError(`${flag} holds ${length} characters: at most ${ABOUT_MAX}; the brief holds the rest`);
  }
  const refusal = secrets.refusal(flag, line);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
  return line;
}

function noteOf(text: string | undefined, secrets: SecretScanner): string | null {
  return text === undefined ? null : lineOf('--note', text, secrets);
}

/** A whole number of minutes from 1 to MEETING_MINUTES_MAX, as `flag` is typed. */
function wholeMinutesOf(flag: string, text: string): number {
  const minutes = Number(text);
  if (!/^\d+$/.test(text.trim()) || minutes < 1 || minutes > MEETING_MINUTES_MAX) {
    throw new UsageError(`${flag} "${text}" is not a whole number of minutes from 1 to ${MEETING_MINUTES_MAX}`);
  }
  return minutes;
}

function minutesOf(text: string | undefined): number {
  return text === undefined ? DEFAULT_MEETING_MINUTES : wholeMinutesOf('--minutes', text);
}

/**
 * The new time `meeting move` takes: `--at <time>`, or `--in <minutes>` from now, the owner's "remind me in N minutes"
 * for a meeting held back by a live one (T4299); exactly one of the two.
 */
function movedAt(args: ParsedArgs, mk: MeetingsKit): number {
  const at = args.flags.get('at');
  const within = args.flags.get('in');
  if ((at === undefined) === (within === undefined)) {
    throw new UsageError('meeting move takes --at <time> or --in <minutes>, one of the two');
  }
  return at === undefined ? mk.now + wholeMinutesOf('--in', within ?? '') * MS_PER_MINUTE : futureAt(at, mk);
}

/** A start time ahead of now, on the team's clock unless marked. */
function futureAt(text: string, mk: MeetingsKit): number {
  const at = instantOf('--at', text, { nowMs: mk.now, zone: mk.zone });
  if (at <= mk.now) {
    throw new RefusedError(`--at ${mk.zone.weekdayMinute(new Date(at))} is past: a meeting is booked ahead`);
  }
  return at;
}

/** The linked tasks, each a task of the team. */
async function tasksOf(runtime: CliRuntime, text: string | undefined): Promise<string[]> {
  if (text === undefined) {
    return [];
  }
  const ids = [...new Set(listOf('--tasks', text).map((each) => taskIdOf(each)))];
  const { tasks } = (await ownRegister(runtime)).own.snapshot.state;
  const unknown = ids.find((id) => !tasks.has(id));
  if (unknown !== undefined) {
    throw new RefusedError(`${unknown} is not a task of the team`);
  }
  return ids;
}

/** Whether the caller may change a meeting with `session`: the lead, the session met, or a lead above who booked it. */
function canChange(mk: MeetingsKit, session: string): boolean {
  return mk.caller === mk.roster.holderOf('lead') || mk.caller === session || mk.leadAbove;
}

/** The lead and the session met change a meeting; anyone else is refused, told who may `what`. */
function mayChange(mk: MeetingsKit, session: string, what: string): void {
  const lead = mk.roster.holderOf('lead');
  if (!canChange(mk, session)) {
    throw new RefusedError(`only the lead${lead === undefined ? '' : ` (${mk.roster.nameOf(lead) ?? lead})`} or ${session}, the session met, may ${what}`);
  }
}

function meetingOf(read: MeetingsRead, id: string): ScheduledMeeting {
  if (!isMeetingId(id)) {
    throw new UsageError(`"${id}" is not a meeting id like M3`);
  }
  const found = read.meetings.find((meeting) => meeting.id === id);
  if (found === undefined) {
    throw new RefusedError(`${id} is not a meeting of the team: ${KIT_NAME} meeting list --all lists them`);
  }
  return found;
}

/**
 * Tells the session met and those joining, but the caller, by one inbox line each; prints who was told, or why a
 * line could not go.
 */
async function tell(runtime: CliRuntime, mk: MeetingsKit, meeting: ScheduledMeeting, text: string): Promise<void> {
  const receivers = [meeting.session, ...meeting.with].filter((session) => session !== mk.caller);
  if (receivers.length === 0) {
    return;
  }
  const { inboxes } = inboxDepsOf(runtime, mk.kit.paths);
  const problem = await postLines(
    receivers.map((to) => ({ inboxes, to, from: mk.caller })),
    new SecretScanner(mk.config.register.secretPatterns),
    { text, now: new Date(mk.now) },
  );
  runtime.out.stdout(problem === undefined ? `TOLD ${receivers.join(', ')}` : `NOT TOLD ${receivers.join(', ')}: ${problem}`);
}

function bookedText(meeting: ScheduledMeeting, zone: TimeZone): string {
  const tasks = meeting.tasks.length === 0 ? '' : `; tasks ${meeting.tasks.join(' ')}`;
  const brief = meeting.brief === null ? '' : `; brief ${meeting.brief}`;
  return `${zone.weekdayMinute(new Date(meeting.at))} (${meeting.minutes} min) with ${meeting.session}: ${meeting.about}${tasks}${brief}`;
}

/** What a booking with `session` at `at` takes from its flags: those joining, its length, what it is about, its tasks and brief. */
async function bookingOf(args: ParsedArgs, runtime: CliRuntime, mk: MeetingsKit, session: string, at: number): Promise<Pick<ScheduledMeeting, 'with' | 'at' | 'minutes' | 'about' | 'tasks' | 'brief'>> {
  const secrets = new SecretScanner(mk.config.register.secretPatterns);
  const withText = args.flags.get('with');
  const brief = args.flags.get('brief')?.trim();
  // The ids are the caller's register's, but the team met reads them against its own, where they name other tasks.
  if (mk.leadAbove && args.flags.get('tasks') !== undefined) {
    throw new RefusedError(`--tasks links tasks of your own team; a meeting booked in team ${mk.team}'s schedule takes none`);
  }
  return {
    with: withText === undefined ? [] : [...new Set(listOf('--with', withText).map((each) => sessionIdOf(mk.roster, each)))].filter((each) => each !== session),
    at,
    minutes: minutesOf(args.flags.get('minutes')),
    about: lineOf('--about', requiredFlag(args.flags, 'about'), secrets),
    tasks: await tasksOf(runtime, args.flags.get('tasks')),
    brief: brief === undefined || brief === '' ? null : brief,
  };
}

/** `meeting schedule`: books a meeting and tells the session met and those joining. */
export async function meetingSchedule(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { mk, session } = await meetsOf(runtime, await meetingsKit(args, runtime, 'write'), 'write', requiredFlag(args.flags, 'meets'));
  mayChange(mk, session, `book a meeting with ${session}`);
  const fields = await bookingOf(args, runtime, mk, session, futureAt(requiredFlag(args.flags, 'at'), mk));
  const meeting = await mk.lock.run(async () => {
    const booked: ScheduledMeeting = { id: nextMeetingId(await mk.schedule.read()), session, ...fields, status: 'scheduled', startedAt: null, notifiedAt: null, by: mk.caller, changedAt: mk.now, note: null };
    await mk.schedule.write(booked, mk.now);
    return booked;
  });
  runtime.out.stdout(`SCHEDULED ${meetingLine(meeting, mk.zone, mk.now)}`);
  await tell(runtime, mk, meeting, `Meeting ${meeting.id} with the owner booked: ${bookedText(meeting, mk.zone)}. At its time the owner starts it in ${meeting.session}'s tab (${KIT_NAME} meeting start ${meeting.id})`);
  return EXIT.ok;
}

/** `meeting list`: the scheduled and started meetings by time; `--all` adds those done or dropped in the last week; `--json` for the pane. */
export async function meetingList(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const mk = await meetingsKit(args, runtime, 'read');
  const { meetings } = await mk.schedule.read();
  const all = args.switches.has('all');
  if (args.switches.has('json')) {
    const rows = meetingRows({ meetings, all, now: mk.now, atText: (at) => mk.zone.weekdayMinute(at) });
    runtime.out.stdout(JSON.stringify({ meetings: rows }));
    return EXIT.ok;
  }
  const shown = byTime(all ? meetings : meetings.filter(isOpenMeeting));
  runtime.out.stdout(`MEETINGS ${shown.length} ${all ? 'of the last week and ahead' : 'scheduled or started'}`);
  for (const meeting of shown) {
    runtime.out.stdout(`  ${meetingLine(meeting, mk.zone, mk.now)}`);
    detailLines(meeting).forEach((line) => runtime.out.stdout(line));
  }
  return EXIT.ok;
}

/**
 * Changes one meeting under the lock (`meeting <verb> <id>`): refused unless the caller may change it and its status
 * is one of `from`; returns the meeting as written.
 */
async function change(args: ParsedArgs, mk: MeetingsKit, verb: string, from: readonly MeetingStatus[], next: (meeting: ScheduledMeeting) => ScheduledMeeting): Promise<ScheduledMeeting> {
  return (await changeFrom(args, mk, verb, from, next)).changed;
}

/** change, returning the meeting as it was before too. */
async function changeFrom(
  args: ParsedArgs,
  mk: MeetingsKit,
  verb: string,
  from: readonly MeetingStatus[],
  next: (meeting: ScheduledMeeting) => ScheduledMeeting,
): Promise<{ readonly before: ScheduledMeeting; readonly changed: ScheduledMeeting }> {
  const id = onePositional(args, 'meeting id');
  return mk.lock.run(async () => {
    const before = meetingOf(await mk.schedule.read(), id);
    mayChange(mk, before.session, `${verb} ${id}`);
    if (!from.includes(before.status)) {
      throw new RefusedError(`${id} is ${before.status}: meeting ${verb} takes a ${from.join(' or ')} meeting`);
    }
    const changed = { ...next(before), by: mk.caller, changedAt: mk.now };
    await mk.schedule.write(changed, mk.now);
    return { before, changed };
  });
}

/** `meeting move <id> --at|--in`: a new time for a scheduled meeting, whose notification fires again at it. */
export async function meetingMove(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const mk = await meetingsKit(args, runtime, 'write');
  const at = movedAt(args, mk);
  const note = noteOf(args.flags.get('note'), new SecretScanner(mk.config.register.secretPatterns));
  const moved = await change(args, mk, 'move', ['scheduled'], (meeting) => ({ ...meeting, at, notifiedAt: null, note: note ?? meeting.note }));
  runtime.out.stdout(`MOVED ${meetingLine(moved, mk.zone, mk.now)}`);
  await tell(runtime, mk, moved, `Meeting ${moved.id} with the owner moved: ${bookedText(moved, mk.zone)}${note === null ? '' : ` (${note})`}`);
  return EXIT.ok;
}

/**
 * The opening prompt the session met gets at a start: the meeting, its tasks, those joining and its brief, what to
 * do now and how to end it.
 */
export function openingPrompt(meeting: ScheduledMeeting): string {
  const tasks = meeting.tasks.length === 0 ? '' : ` Tasks: ${meeting.tasks.join(' ')}.`;
  const joining = meeting.with.length === 0 ? '' : ` Joining: ${meeting.with.join(', ')}.`;
  const brief = meeting.brief === null ? ' Meet the owner here now.' : ` Brief: ${meeting.brief}. Read the brief, then meet the owner here.`;
  const about = meeting.about.replace(/[.\s]+$/, '');
  return `The owner starts meeting ${meeting.id} now (${meeting.minutes} min): ${about}.${tasks}${joining}${brief} When it is over: ${KIT_NAME} meeting end ${meeting.id} --note "<what came of it>".`;
}

/**
 * The urgent line that brings the opening prompt to the session met's tab. Bound to its posted inbox line, it is a
 * timed ask due now: its idle tab wakes on it at the next wake check, not after the `wake.batchSeconds` a plain ask
 * waits, and not once the session has seen the line. Unposted, it is a plain ask.
 */
function openingAsk(mk: MeetingsKit, text: string, posted: boolean): WakeAsk {
  const ask = { from: mk.caller, text, at: mk.now };
  return posted ? { ...ask, by: { at: mk.now, line: lineHash(inboxLineOf(new Date(mk.now), mk.caller, text)) } } : ask;
}

function nameOf(mk: MeetingsKit, session: string): string {
  return mk.roster.nameOf(session) ?? session;
}

/** The title of `session`'s tab, which a start brings to the front and the spotlight frames. */
function tabTitleOf(mk: MeetingsKit, session: string): string {
  return sessionDisplay(mk.kit.paths.team, nameOf(mk, session));
}

/**
 * Dims every screen but the window of the session met's tab while `meeting` is on (T2662), as the daily meeting does
 * for the lead's: until it is ended or dropped, another one starts, or its minutes and SPOTLIT_GRACE_MS pass. A tab
 * that opens only now is framed once its window shows. Returns what that prints, nothing when it cannot run here.
 */
async function spotlightMeeting(runtime: CliRuntime, mk: MeetingsKit, meeting: ScheduledMeeting): Promise<string | undefined> {
  const startedAt = new Date(mk.now).toISOString();
  await new SpotlitStore(runtime.files, mk.kit.paths.meetingSpotlit).start(meeting.id, startedAt);
  const place: SpotlightPlace = {
    titles: sessionTabTitles(mk.kit.paths.team, nameOf(mk, meeting.session)),
    meetingFile: mk.kit.paths.meetingSpotlit,
    startedAt,
    until: spotlitUntil(meeting, mk.now),
    // A break-through lifts only the daily meeting's spotlight: the file names that meeting's start, never this one.
    breakthroughFile: mk.kit.paths.meetingBreakthrough,
    log: join(mk.kit.paths.logs, SPOTLIGHT_LOG),
    holderFile: spotlightHolderPath(mk.kit.paths.kitHome),
  };
  const { spotlight } = mk.config.meeting;
  return spotlightLine(await startSpotlight(runtime, spotlight, terminalOf(mk.config, meeting.session), place, runtime.cwd), place, spotlight.dim);
}

/**
 * Brings the opening prompt to the session met and returns what that prints. While its tab runs, the tab is brought
 * to the front, and gets an urgent line it wakes on once idle, a running turn ending first; with `wake.enabled`
 * false, nothing beyond its inbox line. With no tab, a new one opens, in front, with the prompt ahead of its own first
 * prompt, as the idle pass reopens a closed session; when none can open (no terminal, no room, or the system cannot
 * tell whether its tab still runs, or its project folder is gone, as open refuses then), the ask waits for its next
 * tab: the meeting has started and its line is posted by then, so a tab that cannot open never refuses the start.
 */
async function deliver(runtime: CliRuntime, mk: MeetingsKit, meeting: ScheduledMeeting, posted: boolean): Promise<string[]> {
  const id = meeting.session;
  const name = nameOf(mk, id);
  const ask = openingAsk(mk, openingPrompt(meeting), posted);
  const asks = new WakeAsks(runtime.files, mk.kit.paths.wakeAsks);
  if ((await liveRunOf(runtime, mk.kit.paths, mk.roster.ids, id)).kind === 'running') {
    const title = tabTitleOf(mk, id);
    const focused = focusLine(await focusSession(runtime, mk.kit, mk.config, { id, name, terminal: terminalOf(mk.config, id) }), name, title);
    if (!mk.config.wake.enabled) {
      return [focused, `NOT WOKEN ${name}: wake.enabled is false on the team, so the meeting waits in its inbox for its next prompt`];
    }
    await asks.post(id, ask);
    const within = posted ? `within about ${Math.ceil(WAKE_TICK_MS / SECOND_MS)} s` : `within about ${mk.config.wake.batchSeconds + Math.ceil(WAKE_TICK_MS / SECOND_MS)} s`;
    return [focused, `WAKES ${name} with the meeting's opening prompt once its tab is idle, ${within} (a running turn ends first)`];
  }
  try {
    const project = await sessionProjectOf(runtime, mk.config, id, undefined, mk.from);
    // The meeting's own tab takes the focus, as focusSession gives it to a running one above.
    const opened = await openSession(runtime, mk.kit, mk.config, mk.roster, { team: mk.kit.paths.team, id, project, ...sessionTerminalOf(mk.config, id), asked: false, focus: 'take', urgent: [ask] });
    if (opened.kind === 'opened') {
      return [`${opened.line}; its first prompt opens the meeting`];
    }
    await asks.post(id, ask);
    if (opened.kind === 'unanswered') {
      return [`${opened.line}; the meeting waits as an urgent line too`];
    }
    const shell = runtime.platform === 'win32' ? ' in PowerShell' : '';
    return [`MANUAL no terminal opened (${opened.reasons.join('; ')}); the meeting waits as an urgent line: open a new terminal and run this${shell}:`, shellCommand(runtime.platform, opened.folder, opened.argv)];
  } catch (error) {
    if (!(error instanceof RefusedError)) {
      throw error;
    }
    await asks.post(id, ask);
    return [`NOT OPENED ${name}: ${error.message}; the meeting waits as an urgent line for its next tab`];
  }
}

/**
 * `meeting start <id>`: the owner starts a scheduled meeting, a missed one too. It is started, the session met gets
 * its opening prompt as an inbox line and in its tab (deliver), and those joining one line saying where it is held.
 */
export async function meetingStartScheduled(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const mk = await meetingsKit(args, runtime, 'write');
  const id = onePositional(args, 'meeting id');
  const others = await otherTeamsMeetingsOf(runtime, mk.team);
  const { started, ended } = await mk.lock.run(async () => {
    const read = await mk.schedule.read();
    const meeting = meetingOf(read, id);
    if (meeting.status !== 'scheduled') {
      throw new RefusedError(`${id} is ${meeting.status}: meeting start takes a scheduled meeting`);
    }
    const ways: LiveWays = {
      starting: `${id} (${meeting.about.trim().replace(/[.\s]+$/, '')})`,
      remind: `${KIT_NAME} meeting move ${id} --in <minutes>`,
      switchTo: `${KIT_NAME} meeting start ${id} --switch`,
    };
    const cleared = await clearToStart(args, runtime, mk, { read, others, ways, startingName: id });
    const changed: ScheduledMeeting = { ...meeting, status: 'started', startedAt: mk.now, by: mk.caller, changedAt: mk.now };
    await mk.schedule.write(changed, mk.now);
    return { started: changed, ended: cleared };
  });
  await endedForStart(runtime, mk, ended);
  await announce(runtime, mk, started);
  return EXIT.ok;
}

/**
 * `meeting start --about`: a meeting with the owner now, on the spot, in the tab of the session met: the caller's own,
 * else `--meets`'s, a worker's as well as a lead's (T2985). It is booked and started at once, so it lists, holds
 * messages, marks the status line and ends as a booked one does. Refused while any meeting is on in the tree, as a
 * scheduled start is (clearToStart).
 */
export async function meetingStartNow(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const own = await meetingsKit(args, runtime, 'write');
  const meets = args.flags.get('meets');
  const { mk, session } = meets === undefined ? { mk: own, session: own.caller } : await meetsOf(runtime, own, 'write', meets);
  mayChange(mk, session, `start a meeting with ${session}`);
  const fields = await bookingOf(args, runtime, mk, session, mk.now);
  const others = await otherTeamsMeetingsOf(runtime, mk.team);
  const { started, ended } = await mk.lock.run(async () => {
    const read = await mk.schedule.read();
    const id = nextMeetingId(read);
    const ways: LiveWays = {
      starting: `a meeting with ${session} (${fields.about.replace(/[.\s]+$/, '')})`,
      remind: `book it for later, ${KIT_NAME} meeting schedule --meets ${meets ?? session} --at <time> --about "<what>"`,
      switchTo: `${KIT_NAME} meeting start --about "<what>"${meets === undefined ? '' : ` --meets ${meets}`} --switch`,
    };
    const cleared = await clearToStart(args, runtime, mk, { read, others, ways, startingName: id });
    const meeting: ScheduledMeeting = { id, session, ...fields, status: 'started', startedAt: mk.now, notifiedAt: null, by: mk.caller, changedAt: mk.now, note: null };
    await mk.schedule.write(meeting, mk.now);
    return { started: meeting, ended: cleared };
  });
  await endedForStart(runtime, mk, ended);
  await announce(runtime, mk, started);
  return EXIT.ok;
}

/** What clearToStart reads: the team's schedule under its lock, the other teams' meetings, the refusal's ways and what is starting. */
interface StartClearing {
  readonly read: MeetingsRead;
  readonly others: readonly TeamMeetings[];
  readonly ways: LiveWays;
  /** The meeting starting, as the note of each one a switch ends names it: `M4`, or the daily meeting. */
  readonly startingName: string;
}

/**
 * Clears the way for meeting `id` to start, under the meetings lock (T4299): with no meeting live in the tree, nothing
 * to do. Else refused, naming both and the two ways on, unless `--switch` asks to end the live ones and each is a
 * booked meeting of this team the caller may change: those are done, noted as ended for this start, and returned.
 * The daily meeting and another team's are ended by their own team, so a switch over one is refused too.
 */
async function clearToStart(args: ParsedArgs, runtime: CliRuntime, mk: MeetingsKit, clearing: StartClearing): Promise<ScheduledMeeting[]> {
  const daily = await new MeetingStore(runtime.files, mk.kit.paths.meeting).read();
  const live = liveMeetingsOf([{ team: mk.team, booked: clearing.read.meetings, daily }, ...clearing.others], mk.now);
  if (live.length === 0) {
    return [];
  }
  const switchable = (each: LiveMeeting): boolean => each.kind === 'booked' && each.team === mk.team && canChange(mk, each.meeting.session);
  if (!args.switches.has('switch') || !live.every(switchable)) {
    throw new RefusedError(liveRefusal(live, mk.team, clearing.ways, switchable));
  }
  const ended: ScheduledMeeting[] = [];
  for (const each of live) {
    if (each.kind === 'booked') {
      const done: ScheduledMeeting = { ...each.meeting, status: 'done', note: `ended to start ${clearing.startingName}`, by: mk.caller, changedAt: mk.now };
      await mk.schedule.write(done, mk.now);
      ended.push(done);
    }
  }
  return ended;
}

/**
 * Clears the way for the lead's daily meeting to start (T4299), as a booked start is cleared: refused while a booked
 * meeting, or another team's daily one, is on in the tree; `--switch` ends the team's live booked ones first. The
 * team's own daily meeting open already is the caller's to report (meeting start prints it again).
 */
export async function clearForDailyStart(args: ParsedArgs, runtime: CliRuntime): Promise<void> {
  const mk = await meetingsKit(args, runtime, 'write');
  const others = await otherTeamsMeetingsOf(runtime, mk.team);
  const ways: LiveWays = {
    starting: 'the daily meeting',
    remind: `start it once that one ends, ${KIT_NAME} meeting start`,
    switchTo: `${KIT_NAME} meeting start --switch`,
  };
  const ended = await mk.lock.run(async () => clearToStart(args, runtime, mk, { read: await mk.schedule.read(), others, ways, startingName: 'the daily meeting' }));
  await endedForStart(runtime, mk, ended);
}

/** The meetings a `--switch` ended: each spotlight lifted, printed, and those it met told, as `meeting end` does. */
async function endedForStart(runtime: CliRuntime, mk: MeetingsKit, ended: readonly ScheduledMeeting[]): Promise<void> {
  for (const meeting of ended) {
    await liftSpotlight(runtime, mk, meeting.id);
    runtime.out.stdout(`ENDED ${meetingLine(meeting, mk.zone, mk.now)}`);
    await tell(runtime, mk, meeting, `Meeting ${meeting.id} with the owner (${mk.zone.weekdayMinute(new Date(meeting.at))}) ended: ${meeting.note ?? ''}`);
  }
}

/**
 * Whether this run is a tool run of `session`'s own agent, the one place a printed opening prompt reaches it: an
 * agent's mark is set (runBy) and the tab the run comes from, by `$TEAMRIG_SESSION` or its host session's inbox mark,
 * is that session. The caller alone proves nothing: a terminal, the pane, a `!` line in another tab or the phone
 * resolve the same caller with no agent of that session reading what is printed (T7553).
 */
async function inOwnTab(runtime: CliRuntime, mk: MeetingsKit, session: string): Promise<boolean> {
  if (runBy(runtime).kind !== 'agent') {
    return false;
  }
  return (await teamSessionOf(runtime, mk.kit, mk.roster, identityOf(runtime).sessionId ?? null)) === session;
}

/**
 * The meeting just started: printed, and its opening prompt brought to the session met. Started by that session's own
 * agent in its tab (inOwnTab), the prompt prints there, as no line or wake reaches a tab that is mid-turn already;
 * from anywhere else it goes as an inbox line and to its tab (deliver). Those joining get one line saying where it is
 * held; the spotlight frames the tab.
 */
async function announce(runtime: CliRuntime, mk: MeetingsKit, started: ScheduledMeeting): Promise<void> {
  runtime.out.stdout(`STARTED ${meetingLine(started, mk.zone, mk.now)}`);
  const { inboxes } = inboxDepsOf(runtime, mk.kit.paths);
  const secrets = new SecretScanner(mk.config.register.secretPatterns);
  let delivered: string[] = [];
  if (await inOwnTab(runtime, mk, started.session)) {
    runtime.out.stdout(`MEETING in this tab: messages to ${nameOf(mk, started.session)} are held but CRITICAL ones. ${openingPrompt(started)}`);
  } else {
    const met = await postLines([{ inboxes, to: started.session, from: mk.caller }], secrets, { text: openingPrompt(started), now: new Date(mk.now) });
    runtime.out.stdout(met === undefined ? `TOLD ${started.session}` : `NOT TOLD ${started.session}: ${met}`);
    delivered = await deliver(runtime, mk, started, met === undefined);
  }
  const joining = started.with.filter((session) => session !== mk.caller);
  if (joining.length > 0) {
    const text = `Meeting ${started.id} with the owner started in ${started.session}'s tab: ${started.about}`;
    const problem = await postLines(joining.map((to) => ({ inboxes, to, from: mk.caller })), secrets, { text, now: new Date(mk.now) });
    runtime.out.stdout(problem === undefined ? `TOLD ${joining.join(', ')}` : `NOT TOLD ${joining.join(', ')}: ${problem}`);
  }
  delivered.forEach((line) => runtime.out.stdout(line));
  const spotlit = await spotlightMeeting(runtime, mk, started);
  if (spotlit !== undefined) {
    runtime.out.stdout(spotlit);
  }
}

/**
 * The id of the meeting held in the caller's tab now, which `meeting end` with no id ends (T2985); undefined when it
 * holds none, or for the lead while its daily meeting is still to end, which that `meeting end` ends first.
 */
export async function ownMeetingIdOf(args: ParsedArgs, runtime: CliRuntime): Promise<string | undefined> {
  const mk = await meetingsKit(args, runtime, 'read');
  const on = meetingInTabOf((await mk.schedule.read()).meetings, mk.caller, mk.now);
  if (on === undefined) {
    return undefined;
  }
  if (mk.caller === mk.roster.holderOf('lead')) {
    const daily = phaseOf(await new MeetingStore(runtime.files, mk.kit.paths.meeting).read(), mk.now);
    if (daily.kind === 'open' || daily.kind === 'lapsed') {
      return undefined;
    }
  }
  return on.id;
}

/** Lifts the spotlight of meeting `id` once it is ended or dropped; one over another meeting stays. */
async function liftSpotlight(runtime: CliRuntime, mk: MeetingsKit, id: string): Promise<void> {
  await new SpotlitStore(runtime.files, mk.kit.paths.meetingSpotlit).end(id, new Date(mk.now).toISOString());
}

/**
 * Refuses to end or postpone meeting `id` (`verb`) while it is on and the owner is still in it (#921): the caller's turn
 * was started by a prompt teamrig submitted and the owner prompted in the tab of the session met under
 * `meeting.ownerLeftMinutes` ago (src/meeting/owner-left.ts). `--owner-left` does it anyway, the run `anyway` names.
 */
async function refuseWhileOwnerIn(args: ParsedArgs, runtime: CliRuntime, mk: MeetingsKit, id: string, verb: 'end' | 'postpone', anyway: string): Promise<void> {
  if (args.switches.has('owner-left')) {
    return;
  }
  const meeting = meetingsOnOf((await mk.schedule.read()).meetings, mk.now).find((on) => on.id === id);
  if (meeting === undefined) {
    return;
  }
  mayChange(mk, meeting.session, `${verb} ${id}`);
  const callerIsMet = meeting.session === mk.caller;
  const tab = { team: mk.kit.paths.team, session: meeting.session, callerIsMet };
  const minutes = await ownerStillIn(runtime.files, mk.kit.paths.kitHome, identityOf(runtime).sessionId, tab, mk.now, mk.config.meeting.ownerLeftMinutes);
  if (minutes === undefined) {
    return;
  }
  throw new RefusedError(
    ownerInRefusal({
      what: `meeting ${id}`,
      where: callerIsMet ? 'this tab' : `${nameOf(mk, meeting.session)}'s tab`,
      minutes,
      endsAt: mk.zone.weekdayMinute(new Date(meeting.changedAt + MEETING_LAPSE_MS)),
      anyway,
    }),
  );
}

/**
 * `meeting end <id>`: the meeting was held; scheduled or started, it is done. Those it met are told, with what came of
 * it, as a move or a drop tells them (T2775). While the owner is still in it, a turn teamrig started is refused
 * (refuseWhileOwnerIn).
 */
export async function meetingEndScheduled(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const mk = await meetingsKit(args, runtime, 'write');
  const id = onePositional(args, 'meeting id');
  await refuseWhileOwnerIn(args, runtime, mk, id, 'end', `${KIT_NAME} meeting end ${id} --owner-left`);
  const note = noteOf(args.flags.get('note'), new SecretScanner(mk.config.register.secretPatterns));
  const ended = await change(args, mk, 'end', ['scheduled', 'started'], (meeting) => ({ ...meeting, status: 'done', note: note ?? meeting.note }));
  await liftSpotlight(runtime, mk, ended.id);
  runtime.out.stdout(`ENDED ${meetingLine(ended, mk.zone, mk.now)}`);
  const cameOf = note === null ? '' : `: ${note}`;
  await tell(runtime, mk, ended, `Meeting ${ended.id} with the owner (${mk.zone.weekdayMinute(new Date(ended.at))}) ended${cameOf}`);
  return EXIT.ok;
}

/**
 * Where `meeting postpone` moves a meeting, of exactly one of `--in <n>m|<n>h`, `--at <time>` (ahead of now) and, for
 * the daily meeting only, `--tomorrow`.
 */
export function postponeToOf(args: ParsedArgs, now: number, zone: TimeZone, daily: boolean): PostponeTo {
  const inText = args.flags.get('in');
  const atText = args.flags.get('at');
  const tomorrow = args.switches.has('tomorrow');
  const choices = daily ? '--in <n>m|<n>h, --at <time> or --tomorrow' : '--in <n>m|<n>h or --at <time>';
  if ([inText !== undefined, atText !== undefined, tomorrow].filter(Boolean).length !== 1) {
    throw new UsageError(`meeting postpone takes one of ${choices}`);
  }
  if (tomorrow) {
    if (!daily) {
      throw new UsageError('--tomorrow goes with the daily meeting, whose next one asks the open cards first; a booked meeting takes --in or --at');
    }
    return { kind: 'next-daily' };
  }
  if (inText !== undefined) {
    const minutes = minutesIn(inText);
    if (minutes === undefined) {
      throw new UsageError(`--in "${inText}" is not a delay like 45m or 2h, of at most ${POSTPONE_IN_MAX_MINUTES / 60}h`);
    }
    return { kind: 'at', at: inMinutes(now, minutes) };
  }
  const at = instantOf('--at', atText ?? '', { nowMs: now, zone });
  if (at <= now) {
    throw new RefusedError(`--at ${zone.weekdayMinute(new Date(at))} is past: a meeting is postponed ahead`);
  }
  return { kind: 'at', at };
}

/** The time flag a postpone was given, as it is typed again. */
export function postponeTimeOf(args: ParsedArgs): string {
  const inFlag = args.flags.get('in');
  const at = args.flags.get('at');
  return inFlag !== undefined ? `--in ${inFlag}` : at !== undefined ? `--at "${at}"` : '--tomorrow';
}

/** The time a booked meeting's postpone names: never the next daily meeting. */
function postponedAt(args: ParsedArgs, mk: MeetingsKit): number {
  const to = postponeToOf(args, mk.now, mk.zone, false);
  if (to.kind !== 'at') {
    throw new UsageError('a booked meeting is postponed to a time: --in or --at');
  }
  return to.at;
}

/**
 * `meeting postpone <id> --in|--at [--note]`: a scheduled meeting moves, as `meeting move` does. A started one goes back
 * to scheduled at the new time with only the tasks that got no owner's answer since its start (a Decided or a Later,
 * by anyone: the session met records its own), and a note of the part held, so one meeting keeps one thread; its
 * spotlight lifts. Those it meets are told. While the owner is still in a started one, a turn teamrig started is refused
 * (refuseWhileOwnerIn).
 */
export async function meetingPostponeScheduled(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const mk = await meetingsKit(args, runtime, 'write');
  const at = postponedAt(args, mk);
  const note = noteOf(args.flags.get('note'), new SecretScanner(mk.config.register.secretPatterns));
  const id = onePositional(args, 'meeting id');
  await refuseWhileOwnerIn(args, runtime, mk, id, 'postpone', `${KIT_NAME} meeting postpone ${id} ${postponeTimeOf(args)} --owner-left`);
  const { events } = (await ownRegister(runtime)).own.snapshot.read;
  const { before, changed: postponed } = await changeFrom(args, mk, 'postpone', ['scheduled', 'started'], (meeting) => {
    if (meeting.status === 'scheduled') {
      return { ...meeting, at, notifiedAt: null, note: note ?? meeting.note };
    }
    const startedAt = meeting.startedAt ?? meeting.changedAt;
    const rest = restOf(meeting, answeredIds(events, startedAt, undefined));
    const heldAt = mk.zone.weekdayMinute(new Date(startedAt));
    return { ...meeting, status: 'scheduled', at, startedAt: null, notifiedAt: null, tasks: rest.tasks, note: partHeldNote(heldAt, rest, note) };
  });
  if (before.status === 'started') {
    await liftSpotlight(runtime, mk, postponed.id);
  }
  runtime.out.stdout(`POSTPONED ${meetingLine(postponed, mk.zone, mk.now)}`);
  const why = postponed.note === null ? '' : ` (${postponed.note})`;
  await tell(runtime, mk, postponed, `Meeting ${postponed.id} with the owner postponed: ${bookedText(postponed, mk.zone)}${why}`);
  return EXIT.ok;
}

/**
 * Books the rest of a daily meeting the lead postponed to a time (meeting.ts): a meeting with the lead itself, on the
 * open cards of the lead's own team, so it tells no one. Prints its line.
 */
export async function bookDailyRest(args: ParsedArgs, runtime: CliRuntime, rest: { readonly at: number; readonly tasks: readonly string[]; readonly about: string }): Promise<void> {
  const mk = await meetingsKit(args, runtime, 'write');
  const meeting = await mk.lock.run(async () => {
    const booked: ScheduledMeeting = {
      id: nextMeetingId(await mk.schedule.read()),
      at: rest.at,
      minutes: DEFAULT_MEETING_MINUTES,
      session: mk.caller,
      with: [],
      tasks: rest.tasks,
      about: rest.about,
      brief: null,
      status: 'scheduled',
      startedAt: null,
      notifiedAt: null,
      by: mk.caller,
      changedAt: mk.now,
      note: null,
    };
    await mk.schedule.write(booked, mk.now);
    return booked;
  });
  runtime.out.stdout(`POSTPONED the rest to ${meetingLine(meeting, mk.zone, mk.now)}`);
}

/** `meeting drop <id> --note`: the meeting will not be held; those it would meet are told why. */
export async function meetingDrop(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const mk = await meetingsKit(args, runtime, 'write');
  const note = lineOf('--note', requiredFlag(args.flags, 'note'), new SecretScanner(mk.config.register.secretPatterns));
  const dropped = await change(args, mk, 'drop', ['scheduled', 'started'], (meeting) => ({ ...meeting, status: 'dropped', note }));
  await liftSpotlight(runtime, mk, dropped.id);
  runtime.out.stdout(`DROPPED ${meetingLine(dropped, mk.zone, mk.now)}`);
  await tell(runtime, mk, dropped, `Meeting ${dropped.id} with the owner (${mk.zone.weekdayMinute(new Date(dropped.at))}) is dropped: ${note}`);
  return EXIT.ok;
}
