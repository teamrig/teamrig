import { dirname } from 'node:path';
import { isEffortLevel, type EffortLevel } from '../config/types.ts';
import { KIT_NAME } from '../core/home.ts';
import type { PathProbe } from '../core/path-probe.ts';
import { PROMPT_MAX } from '../open/prompt.ts';
import type { EntryKind, SessionLauncher, SessionPlace, TranscriptReader } from '../ports/host/index.ts';
import { carryOf } from '../refresh/carry.ts';
import { runningWorkOf } from '../refresh/running.ts';
import { INTENTIONAL_END_REASONS, type RestoreEntry } from './entry.ts';
import { holdsLimitStop } from './limit-resume.ts';
import type { ShutdownWindow } from './shutdowns.ts';
import type { TranscriptKind } from './transcript-kind.ts';

/**
 * Which recorded sessions the last shutdown killed, and how each comes back. A session is restored when it was
 * alive at the shutdown: no end recorded at all (power loss, a hard kill), or an end of no reason of its own within
 * the last clean shutdown's span, from SHUTDOWN_GRACE_MS before it began to the moment the event log stopped (the
 * system closing its terminal). A tab closed at another time with no reason of its own is restored when it closed
 * mid-turn or on an API error; else it is `closed`: kept CLOSED_KEEP_MS and offered apart, never reopened unasked
 * and never lost (11-01, T1747). The verdict reads only the entry and that span, so a reboot after the restore
 * never turns a kept entry into a discarded one (T1737). An entry is kept when it still runs, was active since this
 * logon, or was reopened moments ago and has not started yet, so a second run never opens it twice, unless it is `hung`
 * (still running mid-turn, its transcript unwritten for HUNG_AFTER_MS): then it is offered apart. Every other
 * entry is discarded: an end the person chose, a session that is no tab (`claude -p`, background), no transcript
 * left to resume, one its transcript shows running as a background job or continued in another session, a closed
 * tab past CLOSED_KEEP_MS, an entry older than MAX_ENTRY_AGE_MS, or one that failed MAX_RESTORE_ATTEMPTS restores.
 * Nothing here reads a file or the system: the restore command gathers the facts.
 */

/** How long before the clean shutdown began an end of no reason still counts as the shutdown closing the tab. */
export const SHUTDOWN_GRACE_MS = 2 * 60_000;
export const MAX_ENTRY_AGE_MS = 14 * 24 * 60 * 60_000;
export const MAX_RESTORE_ATTEMPTS = 2;
/** A reopened tab starts Claude Code within a minute; one still not started after this counts as a failed reopen. */
export const RESTORE_IN_FLIGHT_MS = 10 * 60_000;
/** How long a tab closed outside a shutdown, with no reason of its own, stays on offer before it is discarded. */
export const CLOSED_KEEP_MS = 48 * 60 * 60_000;
/**
 * How long a live session mid-turn may leave its transcript unwritten before it counts as hung (T1744). A foreground
 * command stops at 10 minutes, but a helper writes its own transcript and may run longer, so the span is wide and a
 * hung tab is only offered, never ended unasked.
 */
export const HUNG_AFTER_MS = 3 * 60 * 60_000;

/**
 * `closed`: a tab closed outside a shutdown, kept and offered apart, reopened only when the person asks. `hung`: a tab
 * whose Claude Code still runs mid-turn with its transcript unwritten for HUNG_AFTER_MS, offered apart and ended then
 * reopened only when the person asks, as a live process may still be working.
 */
export type Verdict = 'restore' | 'closed' | 'hung' | 'keep' | 'discard';

export interface Judgement {
  readonly verdict: Verdict;
  readonly reason: string;
}

export interface Judged extends Judgement {
  readonly entry: RestoreEntry;
}

export interface RestorePlan {
  readonly restore: readonly Judged[];
  readonly closed: readonly Judged[];
  readonly hung: readonly Judged[];
  readonly keep: readonly Judged[];
  readonly discard: readonly Judged[];
}

/** What the restore knows of the machine when it judges the entries. */
export interface JudgeFacts {
  readonly now: number;
  /** When this logon began: an entry updated since belongs to a session that started after it. */
  readonly since: number;
  /** When the last clean shutdown ran; undefined when unknown or the machine lost power. */
  readonly shutdown: ShutdownWindow | undefined;
  /** The Claude Code sessions whose recorded process still runs Claude Code. */
  readonly running: ReadonlySet<string>;
  /** The running sessions whose transcript shows a turn still open and was last written HUNG_AFTER_MS ago or more. */
  readonly stalled: ReadonlySet<string>;
  /** Each session's transcript where it is found now; a session missing here has none left to resume. */
  readonly transcripts: ReadonlyMap<string, string>;
  /** What each session's transcript says of where it runs now; a session missing here reads as a tab. */
  readonly kinds: ReadonlyMap<string, TranscriptKind>;
  /**
   * Where a session ran, read by the launcher of the host it ran in from the words its entry kept; one its host says
   * nothing of, or a host teamrig cannot read, reads as a tab.
   */
  placeOf(entry: RestoreEntry): SessionPlace | undefined;
  /**
   * The sessions of a host whose transcripts teamrig cannot read yet, each with why: what a restore would judge them
   * by is unknown, so they are kept, never reopened blind nor lost, until they grow stale.
   */
  readonly unread: ReadonlyMap<string, string>;
  /** The host sessions teamrig closed and has not reopened since (`RestoreTeam.closed`), of every team. */
  readonly closedByTeamrig: ReadonlySet<string>;
  /**
   * Each host session of a team that moved to another machine (`RestoreTeam.moved`), with the machine it moved to: it
   * runs there now, so it is never reopened here (T6844).
   */
  readonly movedTo: ReadonlyMap<string, string>;
  /**
   * The host sessions `launch` ran whose place is an outside terminal host (`RestoreTeam.hosted`), which a restore
   * opens no pane in yet: one it would reopen is kept, and one that hung is not ended.
   */
  readonly hosted: ReadonlyMap<string, HostedPlace>;
}

/** Where a session a restore keeps has its place, and its address in an open. */
export interface HostedPlace {
  /** The terminal host as a line names it. */
  readonly place: string;
  /** `<team>/<id>`. */
  readonly address: string;
}

/** Reads an entry's place through one host's launcher, from the words the entry kept. */
export function placeByEntry(sessionPlaceOf: SessionLauncher['sessionPlaceOf']): (entry: RestoreEntry) => SessionPlace | undefined {
  return (entry) => sessionPlaceOf({ startedAs: entry.entrypoint, sessionKind: entry.sessionKind });
}

export function judgeEntry(entry: RestoreEntry, facts: JudgeFacts): Judgement {
  const session = entry.hostSession;
  const place = facts.placeOf(entry);
  if (place === 'elsewhere') {
    return { verdict: 'discard', reason: entry.entrypoint === undefined ? 'not a terminal session' : `not a terminal session (${entry.entrypoint})` };
  }
  if (place === 'background') {
    return { verdict: 'discard', reason: 'background session' };
  }
  const movedTo = facts.movedTo.get(session);
  if (movedTo !== undefined) {
    return { verdict: 'discard', reason: `its team moved to ${movedTo}` };
  }
  if (entry.restoredAt !== undefined && entry.restoredAt >= entry.updatedAt && facts.now - entry.restoredAt < RESTORE_IN_FLIGHT_MS) {
    return { verdict: 'keep', reason: 'reopened, not started yet' };
  }
  if (entry.restoreAttempts >= MAX_RESTORE_ATTEMPTS) {
    return { verdict: 'discard', reason: 'restore failed repeatedly' };
  }
  if (facts.now - entry.updatedAt > MAX_ENTRY_AGE_MS) {
    return { verdict: 'discard', reason: 'stale' };
  }
  const unread = facts.unread.get(session);
  if (unread !== undefined) {
    return { verdict: 'keep', reason: `its host's transcripts are not read: ${unread}` };
  }
  // Before `active since logon`: a tab that hung after this logon began is still hung (10-31, T1744).
  if (facts.running.has(session) && facts.stalled.has(session)) {
    return { verdict: 'hung', reason: `hung: mid-turn, its transcript unwritten for ${HUNG_AFTER_MS / 3_600_000} h` };
  }
  if (entry.updatedAt >= facts.since) {
    return { verdict: 'keep', reason: 'active since logon' };
  }
  if (facts.running.has(session)) {
    return { verdict: 'keep', reason: 'still running' };
  }
  // `claude --resume` needs the transcript; a session that never got a first prompt has none.
  if (!facts.transcripts.has(session)) {
    return { verdict: 'discard', reason: 'no transcript' };
  }
  // A job's hooks may not see its session kind, and a tab sent to a job never records an end: its transcript tells.
  const kind = facts.kinds.get(session);
  if (kind?.background === true) {
    return { verdict: 'discard', reason: 'background session' };
  }
  if (kind?.continuedIn !== undefined) {
    return { verdict: 'discard', reason: `continued in ${kind.continuedIn.slice(0, 8)}` };
  }
  // Ended on purpose, whatever end its SessionEnd hook recorded after the close: work or an answer reopens it, with a
  // reopen record that takes it off this set (#767).
  if (facts.closedByTeamrig.has(session)) {
    return { verdict: 'discard', reason: 'closed by teamrig' };
  }
  if (entry.endedAt === undefined) {
    return { verdict: 'restore', reason: 'killed without exiting' };
  }
  if (entry.endReason !== undefined && INTENTIONAL_END_REASONS.has(entry.endReason)) {
    return { verdict: 'discard', reason: `exited (${entry.endReason})` };
  }
  const { shutdown } = facts;
  if (endedInShutdown(entry.endedAt, shutdown)) {
    return { verdict: 'restore', reason: 'closed by the shutdown' };
  }
  if (facts.now - entry.endedAt > CLOSED_KEEP_MS) {
    return { verdict: 'discard', reason: `closed more than ${CLOSED_KEEP_MS / 3_600_000} h ago` };
  }
  if (entry.state === 'working') {
    return { verdict: 'restore', reason: 'closed mid-turn' };
  }
  if (entry.state === 'error') {
    return { verdict: 'restore', reason: 'closed on an API error' };
  }
  return { verdict: 'closed', reason: shutdown === undefined ? 'closed, no shutdown on record' : 'closed outside a shutdown' };
}

/** The verdicts that would open a tab, now or on the person's ask. */
const REOPENING: ReadonlySet<Verdict> = new Set<Verdict>(['restore', 'closed', 'hung']);

/** A team session's key (`<team>/<session>`); undefined for an entry outside a team, which has no other conversation to yield to. */
function teamSessionKey(entry: RestoreEntry): string | undefined {
  return entry.team === undefined || entry.session === undefined ? undefined : `${entry.team}/${entry.session}`;
}

/** The newest entry of each team session, by its last event. */
function newestOfTeamSessions(entries: readonly RestoreEntry[]): ReadonlyMap<string, RestoreEntry> {
  const newest = new Map<string, RestoreEntry>();
  for (const entry of entries) {
    const key = teamSessionKey(entry);
    const current = key === undefined ? undefined : newest.get(key);
    if (key !== undefined && (current === undefined || entry.updatedAt > current.updatedAt)) {
      newest.set(key, entry);
    }
  }
  return newest;
}

/** Why a session a restore would reopen stays as it is, its place being a terminal host, and what reopens it. */
function hostedReason({ verdict, reason }: Judgement, { place, address }: HostedPlace): string {
  const first = verdict === 'hung' ? 'end it in its pane, then ' : '';
  return `${reason}; its place is ${place}, where a restore opens no pane yet: ${first}${KIT_NAME} open ${address} --resume reopens it`;
}

/**
 * An entry's judgement among the others. A team session runs as one tab, and each new conversation of it (a `/clear`,
 * a fresh `teamrig open`) is a new host session with its own entry, which the old one's end does not always remove:
 * only its newest entry may reopen, and an older one that would is discarded, superseded. Else every one reopened, each
 * a tab `teamrig open` refused as the session already ran, left open (12-12 reboot: 46 tabs, T6992). An older entry
 * kept or discarded on its own keeps its verdict.
 */
function judgeAmong(entry: RestoreEntry, facts: JudgeFacts, newest: ReadonlyMap<string, RestoreEntry>): Judgement {
  const judgement = judgeEntry(entry, facts);
  const key = teamSessionKey(entry);
  const latest = key === undefined ? undefined : newest.get(key);
  if (!REOPENING.has(judgement.verdict)) {
    return judgement;
  }
  if (latest === undefined || latest.hostSession === entry.hostSession) {
    const hosted = facts.hosted.get(entry.hostSession);
    return hosted === undefined ? judgement : { verdict: 'keep', reason: hostedReason(judgement, hosted) };
  }
  return { verdict: 'discard', reason: `superseded by ${latest.hostSession.slice(0, 8)}, the same team session's newer conversation` };
}

/**
 * Every entry judged, oldest session first, so tabs reopen in the order they were first opened; of a team session's
 * entries only the newest may reopen (`judgeAmong`).
 */
export function selectRestorePlan(entries: readonly RestoreEntry[], facts: JudgeFacts): RestorePlan {
  const restore: Judged[] = [];
  const closed: Judged[] = [];
  const hung: Judged[] = [];
  const keep: Judged[] = [];
  const discard: Judged[] = [];
  const lists: Record<Verdict, Judged[]> = { restore, closed, hung, keep, discard };
  const newest = newestOfTeamSessions(entries);
  for (const entry of [...entries].sort((a, b) => a.createdAt - b.createdAt)) {
    const judgement = judgeAmong(entry, facts, newest);
    lists[judgement.verdict].push({ entry, ...judgement });
  }
  return { restore, closed, hung, keep, discard };
}

/** When the session's Claude Code died: its own end, else the shutdown's start, else its last event. */
export function diedAt(entry: RestoreEntry, shutdownStart: number | undefined): number {
  return entry.endedAt ?? shutdownStart ?? entry.updatedAt;
}

/** The work a session had running or scheduled when it died, which the restart took with it. */
export interface LostWork {
  /** Background commands, async helpers, monitors and workflows started and not ended. */
  readonly background: number;
  readonly crons: number;
  readonly wake: boolean;
}

/** The work the transcript shows still live at `at`; `cut` when the text is the tail of a longer file. */
export function lostWorkOf(reader: TranscriptReader, text: string, cut: boolean, at: number): LostWork {
  const carry = carryOf(reader, text, at, []);
  return { background: runningWorkOf(reader, text, cut, at),crons: carry.crons.length, wake: carry.wake !== undefined };
}

function counted(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

function listed(parts: readonly string[]): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The lost work in words (`2 background jobs, 1 cron job and a wake-up`); undefined when there is none. */
export function describeLostWork(lost: LostWork): string | undefined {
  const parts = [
    ...(lost.background > 0 ? [counted(lost.background, 'background job')] : []),
    ...(lost.crons > 0 ? [counted(lost.crons, 'cron job')] : []),
    ...(lost.wake ? ['a wake-up'] : []),
  ];
  return parts.length === 0 ? undefined : listed(parts);
}

/** Why a session waiting on the usage limit comes back idle. */
export const LIMIT_HELD = 'usage limit, resumed at its reset';

/** `continue` resumes the session with the continue prompt; `idle` reopens it with no prompt. */
export type RestoreMode = 'continue' | 'idle';

export interface ModeChoice {
  readonly mode: RestoreMode;
  readonly why: string;
}

/**
 * How a restored session comes back: prompted to continue when it has something to resume (mid-turn, an API
 * error, work live at the shutdown) or is the lead, who hears how every other session came back; else idle. A session
 * whose last turn waits on the usage limit comes back idle whatever else holds: a prompt now fails on the same limit,
 * so its entry keeps the stop and the wake check sends the turn on at the reset (T6924).
 */
export function chooseMode(entry: RestoreEntry, lost: LostWork, isLead: boolean): ModeChoice {
  if (holdsLimitStop(entry)) {
    return { mode: 'idle', why: LIMIT_HELD };
  }
  const lostWords = describeLostWork(lost);
  const why = [
    ...(entry.state === 'working' ? ['mid-turn'] : []),
    ...(entry.state === 'error' ? ['api error'] : []),
    ...(lostWords === undefined ? [] : [lostWords]),
  ];
  if (why.length > 0) {
    return { mode: 'continue', why: why.join(' and ') };
  }
  return isLead ? { mode: 'continue', why: 'lead' } : { mode: 'idle', why: 'nothing live' };
}

export interface RestoredSession {
  readonly label: string;
  readonly mode: RestoreMode;
  readonly why: string;
}

/** The lead's view of a restore: `shop-web continue (mid-turn), shop-api continue (1 cron job), shop-docs idle`. */
export function summarizeRestore(sessions: readonly RestoredSession[]): string {
  return sessions.map(({ label, mode, why }) => `${label} ${mode === 'continue' ? `continue (${why})` : 'idle'}`).join(', ');
}

/**
 * Why a restored session's Claude Code ended: the machine's shutdown, an end with none recorded (a power loss, a
 * crash, a forced close), or its tab closed at another time. The continue prompt names it, since a session told the
 * computer restarted when only its tab closed re-checks services that never stopped (T1745).
 */
export type EndCause = 'shutdown' | 'killed' | 'closed';

/**
 * The cause, from the same facts the verdict read: an end inside the shutdown's span, else any other end. A session
 * with no end recorded and seen last before a clean shutdown ended was alive when it ran: a restart ends Claude Code
 * before its end hook writes, so it names the shutdown (11-20 reboot: 6 tabs were told they crashed, T1745). With
 * no shutdown on record, or one seen after it, it names a kill.
 */
export function endCauseOf(entry: RestoreEntry, shutdown: ShutdownWindow | undefined): EndCause {
  if (entry.endedAt === undefined) {
    return shutdown !== undefined && entry.updatedAt <= shutdown.end ? 'shutdown' : 'killed';
  }
  return endedInShutdown(entry.endedAt, shutdown) ? 'shutdown' : 'closed';
}

/** Whether an end falls in the shutdown's span, from SHUTDOWN_GRACE_MS before it began to when the event log stopped. */
function endedInShutdown(endedAt: number, shutdown: ShutdownWindow | undefined): boolean {
  return shutdown !== undefined && endedAt >= shutdown.start - SHUTDOWN_GRACE_MS && endedAt <= shutdown.end;
}

const CAUSE_WORDS: Readonly<Record<EndCause, string>> = {
  shutdown: 'The computer restarted (an update or a shutdown) and this session was restored automatically.',
  killed: "This session's AI CLI ended without exiting (a power loss, a crash or a forced close of its window) and was reopened by teamrig restore.",
  closed: "This session's tab was closed while it still had work and was reopened by teamrig restore.",
};

/** The error code Claude Code names for an expired or missing login (src/restore/turn-error.ts). */
export const LOGIN_ERROR = 'authentication_failed';

/** What the continue prompt says of the session's end: its cause, and the API error its last turn ended on, if any. */
export interface EndFacts {
  readonly cause: EndCause;
  /** The API error code its last turn ended on; `unknown` when none was named; undefined when its last turn ended well. */
  readonly apiError: string | undefined;
}

/** The end facts of an entry: its cause, and its API error while its last turn ended on one. */
export function endFactsOf(entry: RestoreEntry, shutdown: ShutdownWindow | undefined): EndFacts {
  return { cause: endCauseOf(entry, shutdown), apiError: entry.state === 'error' ? (entry.apiError?.code ?? 'unknown') : undefined };
}

function apiErrorWords(code: string | undefined): string | undefined {
  if (code === undefined) {
    return undefined;
  }
  return code === LOGIN_ERROR
    ? 'Your last turn ended on a login error: if a command still answers "Please run /login", stop and say so in one line, as only the person can log in again.'
    : `Your last turn ended on an API error (${code}): run it again once.`;
}

const CONTINUE_RULES =
  'If your last task was already finished, or you were told to pause or stay idle, just reply in one line and wait. ' +
  'If you were waiting for my decision or permission, ask again instead of proceeding. ' +
  'Otherwise, before doing anything, re-check the current state: services, containers, port-forwards and builds ' +
  'may still be starting, the last step you ran may or may not have completed, and background jobs, monitors, ' +
  'loops and scheduled wake-ups from before it ended are gone. ' +
  'Then continue the task you were working on from where you left off, restarting any background work it still needs.';

/** The prompt's fixed part for an end: its cause, its API error when there was one, then what to do. */
export function continueBase(end: EndFacts): string {
  return [CAUSE_WORDS[end.cause], apiErrorWords(end.apiError), CONTINUE_RULES].filter((part) => part !== undefined).join(' ');
}

const ELLIPSIS = '...';

/**
 * The first prompt of a session restored to continue: why it ended, the work it lost, and for the lead how every
 * other session came back, cut so the whole stays within PROMPT_MAX.
 */
export function continuePrompt(end: EndFacts, lost: LostWork, othersSummary: string | undefined): string {
  const lostWords = describeLostWork(lost);
  const fixed = continueBase(end);
  const base = lostWords === undefined ? fixed : `${fixed} When it ended you had ${lostWords} live.`;
  if (othersSummary === undefined || othersSummary === '') {
    return base;
  }
  const lead = `${base} Other sessions restored: `;
  const room = PROMPT_MAX - lead.length - 1;
  const summary = othersSummary.length <= room ? othersSummary : `${othersSummary.slice(0, Math.max(0, room - ELLIPSIS.length))}${ELLIPSIS}`;
  return `${lead}${summary}.`;
}

/**
 * The folder to reopen a session in: its own, or its nearest existing parent when that is gone (a removed git
 * worktree, most often). A terminal fails the whole tab on a missing folder, and Claude Code resumes a session
 * whose folder is gone in the current one, so the closest surviving parent is the best stand-in.
 */
export async function nearestExistingFolder(folder: string, probe: PathProbe): Promise<string | undefined> {
  for (let current = folder; ; current = dirname(current)) {
    if ((await probe.kind(current)) === 'folder') {
      return current;
    }
    if (dirname(current) === current) {
      return undefined;
    }
  }
}

/** The one kind of transcript entry that records an effort. */
const EFFORT_KINDS: readonly EntryKind[] = ['reply'];

/**
 * The effort the session last ran at: the newest real reply that records one. A plain resume reopens at the
 * configured default and drops an effort set inside the session (`/effort`). The model is not carried: the
 * transcript records it without its context-window suffix, so passing it would reopen on a smaller window.
 * Undefined when no reply records a known level.
 */
export function lastRecordedEffort(reader: TranscriptReader, text: string): EffortLevel | undefined {
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    // Most lines are not replies; a torn first line of a tail is unread and skipped, as is a reply the host made up.
    const entry = reader.entry(lines[index] ?? '', EFFORT_KINDS);
    if (entry?.kind === 'reply' && !entry.synthetic && isEffortLevel(entry.effort)) {
      return entry.effort;
    }
  }
  return undefined;
}
