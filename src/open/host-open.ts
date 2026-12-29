import { errorMessage } from '../core/guards.ts';
import type { Clock } from '../core/lock.ts';
import { plainLine } from '../core/printable.ts';
import type { PaneAnswer, PaneOpen, TerminalPort } from '../plugin-api/index.ts';
import { NO_HOST_SESSION, type HostAttempt, type HostPane, type HostPanes, type HostPanesChange, type HostSession } from './host-panes.ts';
import type { HostTokens, HostTokensChange } from './host-tokens.ts';
import { launcherCensus } from './launcher-census.ts';
import { mintWakeToken } from './open-tab.ts';
import type { ListedProcess } from './session-processes.ts';

/**
 * The one way a session's pane opens in an outside terminal host, whoever opens it. A host is a program of its own that
 * may answer late or never, so the open is noted in the team's record before it is sent, and no other open of the
 * session is sent while that one may still have opened a pane. No host is asked anything, and no process listed, while
 * the record's lock is held: a slow answer would let another opener take the lock over.
 */

/**
 * How long a session with a pane or an attempt in the record, and no launcher running, still counts as opening: as long
 * as a restored tab has to start (`RESTORE_IN_FLIGHT_MS`, src/restore/plan.ts).
 */
export const HOST_OPEN_WAIT_MS = 10 * 60_000;

/** A pane id teamrig keeps: up to 200 characters, none of them a control, format or line break one. */
const PANE_ID = /^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]{1,200}$/u;

/** A host the team pins now: the path its pin names (a bundle's: its manifest's) and the port that runs it. */
export interface ReachedHost {
  readonly path: string;
  readonly port: TerminalPort;
}

export interface HostOpenDeps {
  readonly panes: HostPanes;
  readonly tokens: HostTokens;
  readonly clock: Clock;
  newId(): string;
  /** The processes of this computer, or undefined when they cannot be listed. */
  listProcesses(): Promise<readonly ListedProcess[] | undefined>;
  /** The host the team pins under `name` now; undefined when it pins none. */
  hostOf(name: string): Promise<ReachedHost | undefined>;
  /** An instant as a line names it, on the team's clock. */
  timeText(at: number): string;
}

/** The session a pane is for. */
export interface HostedSession {
  readonly team: string;
  readonly session: string;
}

/**
 * How an open through a host ended. `refused`: nothing was sent. `failed`: the host was asked and opened nothing.
 * `unanswered`: it was asked, and whether a pane opened is not known, so the session is opened nowhere else and no
 * command is shown to run by hand; `again` is when the next open may be sent. `notes` say what beside an opened pane did not go as it should.
 */
export type HostOpening =
  | { readonly kind: 'opened'; readonly pane: string; readonly focusLost?: true; readonly notes: readonly string[] }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'failed'; readonly why: string }
  | { readonly kind: 'unanswered'; readonly why: string; readonly again: string };

/** Whether the record lets a session open: it holds nothing, holds what has `ended`, or `refused` with why. */
export type HostStanding =
  | { readonly kind: 'none' }
  | { readonly kind: 'ended'; readonly session: HostSession }
  | { readonly kind: 'refused'; readonly why: string };

/** A recorded pane as a line names it. */
export function shownPane(pane: Pick<HostPane, 'host' | 'pane'>): string {
  return `pane ${plainLine(pane.pane)} of the terminal host ${plainLine(pane.host)}`;
}

/** Why a session whose launcher runs gets no second pane, or whose processes cannot be listed; undefined when none runs. */
async function runningWhy(deps: HostOpenDeps, who: HostedSession, held: HostSession): Promise<string | undefined> {
  const listed = await deps.listProcesses();
  if (listed === undefined) {
    return "this computer's processes could not be listed, so whether it runs already is not known";
  }
  // A launcher that names no team counts as this team's, as launchedRunsOf takes it.
  const launcher = launcherCensus(listed).launchers.find(({ session, team }) => session === who.session && (team === undefined || team === who.team));
  if (launcher === undefined) {
    return undefined;
  }
  const running = `it runs already, started by process ${launcher.pid}`;
  if (held.attempt !== undefined) {
    return `${running}, and which pane of the terminal host ${plainLine(held.attempt.host)} it runs in is not known, as an open of it at ${deps.timeText(held.attempt.at)} got no answer`;
  }
  return held.pane === undefined ? running : `${running}, in ${shownPane(held.pane)}`;
}

/** Why a session with no launcher counts as opening still at `now`; undefined once what the record holds has ended. */
function openingWhy(deps: HostOpenDeps, held: HostSession, now: number): string | undefined {
  // A time ahead of the clock, as after the clock was set back, is no less far from it: it must not hold a session for good.
  const recent = (at: number): boolean => Math.abs(now - at) < HOST_OPEN_WAIT_MS;
  const again = (at: number): string => `it can be opened again after ${deps.timeText(at + HOST_OPEN_WAIT_MS)}`;
  const { attempt, pane } = held;
  if (attempt !== undefined && recent(attempt.at)) {
    return `an open of it in the terminal host ${plainLine(attempt.host)} has run since ${deps.timeText(attempt.at)}, with no answer yet; ${again(attempt.at)}`;
  }
  if (pane !== undefined && recent(pane.at)) {
    return `${shownPane(pane)} opened for it at ${deps.timeText(pane.at)}, and it has not started there yet; ${again(pane.at)}`;
  }
  return undefined;
}

/** `HostPanes.change`, a lock that stayed busy and a write that failed told as a record that could not be used. */
async function changed(deps: HostOpenDeps, session: string, next: (now: HostSession) => HostSession): Promise<HostPanesChange> {
  try {
    return await deps.panes.change(session, async (now) => next(now));
  } catch (error) {
    return { kind: 'unreadable', why: errorMessage(error) };
  }
}

async function heldOf(deps: HostOpenDeps, session: string): Promise<{ readonly kind: 'read'; readonly held: HostSession } | { readonly kind: 'unreadable'; readonly why: string }> {
  const read = await deps.panes.read();
  return read.kind === 'read' ? { kind: 'read', held: read.sessions.get(session) ?? NO_HOST_SESSION } : read;
}

/**
 * What the record says of a session about to open somewhere else than in a host: with nothing in it, no process is
 * listed, so a team that uses no host opens as it always did.
 */
export async function hostStandingOf(deps: HostOpenDeps, who: HostedSession): Promise<HostStanding> {
  const read = await heldOf(deps, who.session);
  if (read.kind === 'unreadable') {
    return { kind: 'refused', why: read.why };
  }
  const { held } = read;
  if (held.pane === undefined && held.attempt === undefined) {
    return { kind: 'none' };
  }
  const why = (await runningWhy(deps, who, held)) ?? openingWhy(deps, held, deps.clock.now());
  return why === undefined ? { kind: 'ended', session: held } : { kind: 'refused', why };
}

/** The host a recorded pane is in, or why nothing is sent for it: its host is no longer pinned, or pinned at another path. */
export async function recordedHost(deps: Pick<HostOpenDeps, 'hostOf'>, pane: HostPane): Promise<{ readonly kind: 'reached'; readonly port: TerminalPort } | { readonly kind: 'unreached'; readonly why: string }> {
  const host = await deps.hostOf(pane.host);
  if (host === undefined) {
    return { kind: 'unreached', why: `terminalHosts no longer pins ${plainLine(pane.host)}` };
  }
  return host.path === pane.path
    ? { kind: 'reached', port: host.port }
    : { kind: 'unreached', why: `terminalHosts now pins ${plainLine(pane.host)} at another path than the one the pane was opened through` };
}

/** Closes a recorded pane through its host; why it was not closed, or undefined once it is gone. */
async function closePane(deps: HostOpenDeps, pane: HostPane): Promise<string | undefined> {
  let answer: PaneAnswer;
  try {
    const host = await recordedHost(deps, pane);
    if (host.kind === 'unreached') {
      return host.why;
    }
    answer = await host.port.close(pane.pane);
  } catch (error) {
    // The session's new tab or pane is open by now, so an error here is said beside it, never an open that failed.
    return errorMessage(error);
  }
  switch (answer.kind) {
    case 'done':
    case 'gone':
      return undefined;
    case 'failed':
      return answer.why;
    case 'unserved':
    case 'selected':
      return 'the host closes no pane';
  }
}

async function tokenChange(change: Promise<HostTokensChange>): Promise<string | undefined> {
  try {
    const done = await change;
    return done.kind === 'done' ? undefined : done.why;
  } catch (error) {
    return errorMessage(error);
  }
}

/** Closes what an ended entry left in its host, and says what may still stand there. */
async function clearEnded(deps: HostOpenDeps, ended: HostSession): Promise<readonly string[]> {
  const notes: string[] = [];
  if (ended.attempt !== undefined) {
    notes.push(`an open of it in the terminal host ${plainLine(ended.attempt.host)} at ${deps.timeText(ended.attempt.at)} got no answer, so a pane of it may still stand there`);
  }
  const why = ended.pane === undefined ? undefined : await closePane(deps, ended.pane);
  if (ended.pane !== undefined && why !== undefined) {
    notes.push(`its earlier ${shownPane(ended.pane)} was not closed and may still stand there: ${why}`);
  }
  return notes;
}

/**
 * Ends what the record holds of a session that runs in its host no more: the entry goes first, then the pane's wake
 * token, then the pane itself. An entry another open wrote meanwhile stays. The entry goes whatever the rest does, as
 * the session has ended; what did not go is said.
 */
export async function endHosted(deps: HostOpenDeps, who: HostedSession, ended: HostSession): Promise<readonly string[]> {
  const notes: string[] = [];
  const same = (now: HostSession): HostSession => ({
    pane: now.pane?.pane === ended.pane?.pane && now.pane?.host === ended.pane?.host ? undefined : now.pane,
    attempt: now.attempt?.id === ended.attempt?.id ? undefined : now.attempt,
  });
  const change = await changed(deps, who.session, same);
  if (change.kind === 'unreadable') {
    notes.push(`its entry in the record of host panes was not removed: ${change.why}`);
  }
  if (ended.pane !== undefined) {
    const why = await tokenChange(deps.tokens.drop({ ...who, host: ended.pane.host, pane: ended.pane.pane }));
    if (why !== undefined) {
      notes.push(`its wake token was not removed: ${why}`);
    }
  }
  return [...notes, ...(await clearEnded(deps, ended))];
}

/**
 * Ends what the record holds of a session teamrig closed, its process gone. An open that may still answer keeps its
 * note, so no other open is sent before its wait is over; what still stands is said.
 */
export async function closeHosted(deps: HostOpenDeps, who: HostedSession, held: HostSession): Promise<readonly string[]> {
  const { attempt } = held;
  if (attempt === undefined || Math.abs(deps.clock.now() - attempt.at) >= HOST_OPEN_WAIT_MS) {
    return endHosted(deps, who, held);
  }
  const notes = await endHosted(deps, who, { ...held, attempt: undefined });
  const why = `an open of it in the terminal host ${plainLine(attempt.host)} at ${deps.timeText(attempt.at)} got no answer, so a pane of it may still stand there; it can be opened again after ${deps.timeText(attempt.at + HOST_OPEN_WAIT_MS)}`;
  return [...notes, why];
}

/** Records the pane that opened in place of the attempt, and keeps its token; what of it was not kept. */
async function keepOpened(deps: HostOpenDeps, who: HostedSession, attempt: HostAttempt, pane: string, token: string): Promise<readonly string[]> {
  const { id, host, path } = attempt;
  const opened: HostPane = { host, path, pane, at: deps.clock.now() };
  const recorded = await changed(deps, who.session, (now) => ({ pane: opened, attempt: now.attempt?.id === id ? undefined : now.attempt }));
  if (recorded.kind === 'unreadable') {
    return [`${shownPane(opened)} was not recorded, so teamrig can neither focus nor close it: ${recorded.why}`];
  }
  const why = await tokenChange(deps.tokens.put({ ...who, host, pane, token }));
  return why === undefined ? [] : [`its wake token was not kept: ${why}`];
}

/** Takes the attempt back after an open that opened nothing, so the next one need not wait for it. */
async function dropAttempt(deps: HostOpenDeps, who: HostedSession, attempt: HostAttempt): Promise<string> {
  const dropped = await changed(deps, who.session, (now) => (now.attempt?.id === attempt.id ? { ...now, attempt: undefined } : now));
  return dropped.kind === 'changed' ? '' : `; its note in the record of host panes was not removed, so the next open waits until ${deps.timeText(attempt.at + HOST_OPEN_WAIT_MS)}: ${dropped.why}`;
}

/**
 * Opens the session's pane in the host pinned as `name`. Refused while the session runs, while an earlier open of it
 * may still answer, and when the record or the processes cannot be read: what is not known never opens a second pane.
 * A record of a pane or an attempt that ended, as after the computer restarted, is replaced once the new pane is open,
 * and only then is the old pane closed.
 */
export async function openInHost(deps: HostOpenDeps, who: HostedSession, name: string, pane: Omit<PaneOpen, 'identity' | 'wakeToken'>): Promise<HostOpening> {
  const host = await deps.hostOf(name);
  if (host === undefined) {
    return { kind: 'refused', why: `terminalHosts pins no host named ${name}` };
  }
  const read = await heldOf(deps, who.session);
  if (read.kind === 'unreadable') {
    return { kind: 'refused', why: read.why };
  }
  const running = await runningWhy(deps, who, read.held);
  if (running !== undefined) {
    return { kind: 'refused', why: running };
  }
  const at = deps.clock.now();
  const attempt: HostAttempt = { id: deps.newId(), host: name, path: host.path, at };
  const noted = await changed(deps, who.session, (now) => (openingWhy(deps, now, at) === undefined ? { ...now, attempt } : now));
  if (noted.kind === 'unreadable') {
    return { kind: 'refused', why: noted.why };
  }
  const { before } = noted;
  const opening = openingWhy(deps, before, at);
  if (opening !== undefined) {
    return { kind: 'refused', why: opening };
  }
  const again = deps.timeText(at + HOST_OPEN_WAIT_MS);
  const wakeToken = mintWakeToken();
  const answer = await host.port.open({ ...pane, identity: {}, wakeToken });
  switch (answer.kind) {
    case 'unserved':
      return { kind: 'failed', why: `it does not serve open${await dropAttempt(deps, who, attempt)}` };
    case 'failed':
      return { kind: 'failed', why: `${answer.why}${await dropAttempt(deps, who, attempt)}` };
    case 'unanswered':
      return { kind: 'unanswered', why: answer.why, again };
    case 'opened': {
      // The record and every line that names the pane show its id, so one that holds the token would show that too.
      if (!PANE_ID.test(answer.pane) || answer.pane.includes(wakeToken)) {
        return { kind: 'unanswered', why: 'it answered a pane id teamrig does not keep: one is up to 200 characters, with no control character and without the wake token', again };
      }
      const kept = await keepOpened(deps, who, attempt, answer.pane, wakeToken);
      // A host that gives an old id to the new pane would have the new one closed.
      const old = before.pane?.pane === answer.pane && before.pane.host === name ? { ...before, pane: undefined } : before;
      const cleared = await clearEnded(deps, old);
      return { kind: 'opened', pane: answer.pane, notes: [...kept, ...cleared], ...(answer.focusLost === true ? { focusLost: true } : {}) };
    }
  }
}
