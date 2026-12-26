import { tmpdir } from 'node:os';
import { launchOf } from '../../config/launch.ts';
import { autoRestartOf } from '../../config/refresh.ts';
import { LeadTree } from '../../config/lead-tree.ts';
import { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { recordConfigDir } from '../../budget/config-dir.ts';
import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import type { TimeZone } from '../../core/zone.ts';
import { clipEnd } from '../../core/clip.ts';
import { lineOnClock, readSinceOf } from '../../inbox/inbox.ts';
import { routeReminderOf } from '../../inbox/route.ts';
import { compactedShownMark } from '../../inbox/shown.ts';
import { boundElsewhereNote, boundPromptNote, boundStartNote, tabTitleFor } from '../../hooks/bind.ts';
import { modelCheckLine } from '../../hooks/model-check.ts';
import { ModelNoticeStore } from '../../hooks/model-notices.ts';
import { sentMessageOf } from '../../hooks/cold-send.ts';
import { failedSendLine, failedSendOf } from '../../hooks/failed-send.ts';
import { deliveredSendOf } from '../../hooks/route-reminder.ts';
import { firstHint, JsonlHintLog } from '../../hooks/hint-log.ts';
import { SessionLog } from '../../sessions/log.ts';
import { SessionRecordStore } from '../../sessions/record.ts';
import { missedStartOf } from '../hookless-reopen.ts';
import { showsLiveTasks } from '../../hooks/live-tasks.ts';
import { requirementsNoteOnce } from '../../hooks/requirements-note.ts';
import { helperOf } from '../../hooks/helper-start.ts';
import { opensSession, sessionStartContext, sessionStartReply, type CuttableNote, type SessionStartInput } from '../../hooks/session-start.ts';
import { treeNoteOf } from '../../hooks/tree-note.ts';
import { worktreeNoteOf } from '../../hooks/worktree-note.ts';
import { autoModeStartNote } from '../automode-install-check.ts';
import { stopModelNotices } from '../../hooks/stop-model.ts';
import { leadStopLine, leadTallyOf } from '../../hooks/lead-boundary.ts';
import { turnToolsOf } from '../../hooks/loop-nudge.ts';
import { blockReply, stopReply } from '../../hooks/stop.ts';
import { adoptTitle, promptNote, sessionStartNote, type TitleOutcome } from '../../names/detect.ts';
import { JsonlRenameLog } from '../../names/log.ts';
import { TRANSCRIPT_TAIL_BYTES } from '../../names/title.ts';
import {
  decideStart,
  decideStop,
  reaskGrowth,
  thousands,
  type StopContext,
  type StopDecision,
  type StopFacts,
} from '../../refresh/decide.ts';
import type { HookEvent, HookReply, HostModels, StartKind } from '../../ports/host/index.ts';
import { ownerTurnsLine, ownerTurnsText, type OwnerTurn } from '../../refresh/owner-turns.ts';
import { carryLines, carryStartOf, readCarry, type CarriedCron, type Carry, type CarryPlaces, type CarryStart } from '../../refresh/carry.ts';
import { promptOriginText, type RestartResult } from '../../refresh/restart.ts';
import { firedBySchedule, type PromptSeen } from '../../refresh/scheduled-prompt.ts';
import type { PromptOrigin, RefreshState } from '../../refresh/state.ts';
import { RefreshStore } from '../../refresh/store.ts';
import { sessionSettingsOf, windowWarningOf } from '../../refresh/window.ts';
import { readContextTokens } from '../../refresh/usage.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { agedLogOf } from '../aged-logs.ts';
import { handoverCaseLines } from '../case-draft.ts';
import { cutOffStartLineOf } from '../cut-off-start.ts';
import { contextSourceIfTold, fileRoutesOf, hostHomeIfKnown, hostNameIfKnown, hostNameOf, leadLaunchFrom, modelsIfKnown, pathsIfKnown, toolCallIfShaped, transcriptsIfKept, transcriptsOf } from '../host.ts';
import { openKit, renameDepsOf, rosterOf, rulesClockOf, teamZone, type Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readStatus, seatOf } from '../status.ts';
import { shownByInstallSteps, type TeamLook } from '../../install/core-steps.ts';
import { statusSummary, type StatusSeat, type StatusTeam } from '../../status/report.ts';
import { hostSessionLookup } from '../session-process.ts';
import { projectRulesOf } from '../project-rules.ts';
import { keptRulesAboveOf, readTeamRules } from '../team-rules.ts';
import { loadTree } from '../tree.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { bindAfterClear, bindHintOnce, bindNamedTab, bindTab, inboxLinesFor, readTitle, titleAtPrompt, titleAtStart, type TitleRead } from './hook-bind.ts';
import { helperGateReply, promptBudgetLine, stopBudgetLines } from './hook-budget.ts';
import { ensureWatch } from './issue-watch.ts';
import { turnEndIdlePass } from './hook-turn-end-pass.ts';
import { leaderDigestText } from './hook-leader-digest.ts';
import { limitGuardAnswer } from './hook-guard-load.ts';
import { closedSendHold } from './hook-closed-send.ts';
import { coldSendHold } from './hook-cold-send.ts';
import { blockStartOf, liveTasksNoteOf } from './live-tasks.ts';
import { droppedEditReasonOf } from './hook-dropped-edit.ts';
import { handStepReasonOf } from './hook-hand-step.ts';
import { effortWritebackOf, type EffortWritebackOutcome } from './hook-effort-writeback.ts';
import { meetingHold } from './hook-meeting.ts';
import { forkedOutsideTab, inheritedCrons, restartOrPark, restartTargetOf } from './hook-restart.ts';
import { helperContextOf } from './hook-helper-start.ts';
import { restrictionLine, restrictionOfEvent, restrictionStopLines } from './hook-restriction.ts';
import { turnEndWeekReading } from './hook-turn-end-week.ts';
import { promptSecretBlock } from './hook-prompt-secret.ts';
import { checkHooklessTabs } from './hook-hookless.ts';
import { dueFactsAt, inMeetingNow } from './hook-refresh-mod.ts';
import { recordSessionStart } from './hook-session-record.ts';
import { envSession, hookScopeOf, readHookInput, sessionScopeOf, sessionTeam, startSessionOf, teamScopeOf, teamSessionOf, turnLeadPathsOf, type SessionScope, type TeamScope } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';
import { ownerDelegatesNow } from './delegation.ts';
import { recordTabNeed } from './hook-tab-need.ts';
import { tabStatusOn, tabTitleOf } from './hook-tab-status.ts';
import { logPrompt, logReply, logStart, noteLastTyped, promptOriginOf, sentPromptOf, type SentPrompt } from './hook-turn-log.ts';
import { keepWorkingReasonOf } from './keep-working.ts';
import { lastTaskAskReasonOf } from './last-task-ask.ts';
import { verifyByLinesOf, verifyStartNoteOf } from './verify-queue.ts';

/**
 * Claude Code hooks. Each reads the hook's JSON from stdin and prints only what Claude Code
 * should act on, and never refuses: a refusal exits 2, which would block the tool call. A plugin
 * enabled for the user fires in every project, so outside a team's projects each hook prints
 * nothing at all.
 */

/**
 * A Claude Code rename (`--name`, `/rename`) of the session becomes its new team name: recorded in
 * the rename log, never by moving data. It never throws, so the hook always answers; a failure is
 * retried on the next prompt.
 */
async function titleOutcome(runtime: CliRuntime, kit: Kit, config: KitConfig, hostSession: string | undefined, read: TitleRead): Promise<TitleOutcome> {
  if (read.kind === 'failed') {
    return { kind: 'failed', error: read.error };
  }
  const { title } = read;
  try {
    if (title === undefined) {
      return { kind: 'none' };
    }
    const roster = await rosterOf(runtime, kit, config);
    const id = await teamSessionOf(runtime, kit, roster, hostSession ?? null);
    return id === undefined ? { kind: 'none' } : await adoptTitle(renameDepsOf(runtime, kit, config), { team: kit.paths.team, roster }, id, title);
  } catch (error) {
    return { kind: 'failed', error: errorMessage(error) };
  }
}

/**
 * Whether an automatic restart waits on the session's next prompt: armed and pending, or held back until a wake brings
 * it work (T1383). Read first, so a prompt with nothing to cancel reads no transcript.
 */
async function restartWaits(runtime: CliRuntime, kit: Kit, id: string): Promise<boolean> {
  const store = new RefreshStore(runtime.files, kit.paths);
  try {
    return (await store.parked(id)) !== undefined || (await store.restart(id))?.phase === 'pending';
  } catch {
    return false;
  }
}

/**
 * Whether `sent` is teamrig's wake that the wake check sent through the restart pending now (#2996): that prompt alone
 * leaves the request armed, and the restart's runner acts once the turn it starts ends. Any other prompt, a later
 * restart's request, or a store that does not read cancels as before.
 */
async function wokeThroughRestart(runtime: CliRuntime, kit: Kit, id: string, sent: SentPrompt | null | undefined): Promise<boolean> {
  const through = sent?.throughRestart;
  if (through === undefined) {
    return false;
  }
  try {
    const request = await new RefreshStore(runtime.files, kit.paths).restart(id);
    return request?.phase === 'pending' && request.at === through;
  } catch {
    return false;
  }
}

/**
 * Whether the prompt a UserPromptSubmit hook sees (`seen`) was fired by one of the session's live scheduled jobs; a
 * transcript or store that does not read counts as typed, so the prompt still cancels the restart.
 */
async function scheduledPrompt(runtime: CliRuntime, kit: Kit, id: string, seen: PromptSeen): Promise<boolean> {
  const reader = transcriptsIfKept(runtime);
  if (reader === undefined) {
    return false;
  }
  try {
    const inherited = await inheritedCrons(new RefreshStore(runtime.files, kit.paths), id, seen.transcript);
    return await firedBySchedule(reader, runtime.files, seen, inherited, runtime.clock.now());
  } catch {
    return false;
  }
}

/**
 * A prompt typed while the automatic restart waits for the session to be idle, or is held back until a wake brings it
 * work (T1383), cancels it, so the session keeps its context; one line tells the model, with the context growth
 * (`growth` tokens) that asks again, a share of the session's limit on its window. None when no restart waits, or one
 * is already ending the session. Where the prompt came from (#706) goes to the restart log: a pending restart's runner
 * logs it from the cancel record, written before the request is cleared so the runner finds it; a held-back one has no
 * runner, so its row is written here.
 */
async function cancelledRestartLine(
  runtime: CliRuntime,
  kit: Kit,
  config: KitConfig,
  id: string,
  hostSession: string,
  origin: PromptOrigin,
): Promise<string | undefined> {
  const store = new RefreshStore(runtime.files, kit.paths);
  const parked = await store.parked(id);
  const request = await store.restart(id);
  const pending = request?.phase === 'pending' ? request : undefined;
  if (parked !== undefined) {
    await store.clearParked(id);
    const result: RestartResult = { kind: 'cancelled', why: `${promptOriginText(origin)}, so the restart held back for work was cancelled`, by: origin };
    await store
      .restartLog()
      .record({ session: id, at: parked.at, endedAt: new Date(runtime.clock.now()).toISOString(), result })
      .catch(() => undefined);
  }
  if (pending !== undefined) {
    await store.setCancel(id, { at: pending.at, origin });
    await store.clearRestart(id);
  }
  if (parked === undefined && pending === undefined) {
    return undefined;
  }
  const growth = reaskGrowth(sessionSettingsOf(config, id, (await store.window(id, hostSession)).window));
  const who = origin.kind === 'person' ? 'the user typed' : promptOriginText(origin);
  return `${KIT_NAME}: ${who}, so the automatic restart is cancelled and you keep this context; a new handover is asked at your next task end, or once your context grew ${thousands(growth)} more`;
}

/**
 * UserPromptSubmit: first stops a prompt that holds a secret, in a team or under a broken pointer, and cleans it out
 * of Claude Code's prompt history (hook-prompt-secret.ts); a stopped prompt gets nothing below. Else it
 * logs a team session's prompt for the task pane (hook-turn-log.ts), cancels a pending
 * automatic restart (not for a wake the wake check sent through it), binds a hand-started tab by its title, gives the
 * start of a reopened tab whose start hook did not run (`missedStartText`), notes a Claude Code rename of the session, titles a
 * bound tab that has no title after its session (so a /clear keeps it bound), says once how to bind a tab that is
 * not bound, shows the session's new inbox lines, to a leader the register changes in its tree since its last prompt
 * (hook-leader-digest.ts) and, once per level while it is past its daily budget and the
 * team is ahead of its pace line, tells the model to finish the step in hand; or one line when its team pointer
 * is broken.
 */
export async function inboxReminder(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const hostSession = event?.session;
  if (event === undefined || hostSession === undefined) {
    return EXIT.ok;
  }
  const found = await sessionTeam(event.cwd, runtime);
  switch (found.kind) {
    case 'none':
      return EXIT.ok;
    case 'broken': {
      // A broken pointer still guards the prompt, with the shipped secret shapes only.
      const block = await promptSecretBlock(runtime, { kitHome: resolveKitHome(runtime.env, runtime.userHome), patterns: [] }, hostSession, event.prompt);
      writeReply(runtime, 'prompt', block ?? { context: `${KIT_NAME}: no team, so no inbox reminder: ${found.from} ${found.problem}` });
      return EXIT.ok;
    }
    case 'team':
      break;
  }
  const kit = await openKit(runtime, found.team);
  const patterns = kit.load.status === 'loaded' ? kit.load.config.register.secretPatterns : [];
  // Before anything reads the prompt: a stopped prompt is neither logged nor shown its inbox lines, which stay unshown.
  const block = await promptSecretBlock(runtime, { kitHome: kit.paths.kitHome, patterns }, hostSession, event.prompt);
  if (block !== undefined) {
    writeReply(runtime, 'prompt', block);
    return EXIT.ok;
  }
  if (kit.load.status !== 'loaded') {
    return EXIT.ok;
  }
  const { config } = kit.load;
  const title = await titleAtPrompt(runtime, kit, hostSession, await readTitle(runtime, event));
  const own = { team: kit.paths.team, roster: await rosterOf(runtime, kit, config) };
  const binding = await bindTab(runtime, kit, own, hostSession, title);
  const bound = boundPromptNote(binding.outcome, own, KIT_NAME, hostNameOf(runtime));
  const renamed = promptNote(await titleOutcome(runtime, kit, config, hostSession, title), KIT_NAME, hostNameOf(runtime));
  const hint = await bindHintOnce(runtime, kit, binding, hostSession);
  // Found like a rename: `$TEAMRIG_SESSION` first, so a session is shown its lines before its first `inbox read`.
  const session = await teamSessionOf(runtime, kit, own.roster, hostSession);
  // As the start would have, before anything else reads the session's state; never fails the prompt.
  const missedStart = session === undefined ? undefined : await missedStartText(runtime, kit, found.team, own.roster, session, event).catch(() => undefined);
  // Taken once: teamrig's wake is known by the text it kept for the tab, which marks one prompt only.
  // A prompt whose wake record cannot be read is told as unknown (null), not as a person's.
  const sent = session === undefined ? undefined : await sentPromptOf(runtime, kit.paths.wake, session, event).catch(() => null);
  const origin: PromptOrigin = sent === null ? { kind: 'unknown' } : promptOriginOf(sent);
  if (session !== undefined && sent !== undefined && sent !== null) {
    // Apart, so a log that cannot be written still leaves the UI following the person.
    await logPrompt(runtime, { config, paths: kit.paths, id: session }, sent).catch(() => undefined);
    await noteLastTyped(runtime, kit.paths, session, sent).catch(() => undefined);
  }
  // A scheduled job's prompt is no one typing, and a wake sent through the restart was sent to run before it: either
  // leaves the restart armed, which waits for the turn it starts to end.
  const waits = session !== undefined && (await restartWaits(runtime, kit, session));
  const scheduled = session !== undefined && waits && (await scheduledPrompt(runtime, kit, session, { transcript: event.transcript, prompt: event.prompt }));
  const kept = session !== undefined && waits && !scheduled && (await wokeThroughRestart(runtime, kit, session, sent));
  const cancelled = session === undefined || !waits || scheduled || kept ? undefined : await cancelledRestartLine(runtime, kit, config, session, hostSession, origin).catch(() => undefined);
  const budgetLine = session === undefined ? undefined : await promptBudgetLine(runtime, { kit, config, roster: own.roster, id: session }).catch(() => undefined);
  // Like the inbox lines below, reading the digest moves its cursor, so it is read late; only a leader gets one.
  const digest = session === undefined ? undefined : await leaderDigestText(runtime, kit.paths, config, session).catch(() => undefined);
  // Read last, as reading marks the lines shown: a hook killed at its timeout before printing must leave them unshown.
  const lines = session === undefined ? undefined : await inboxLinesFor(runtime, kit, session, hostSession, teamZone(config, runtime));
  // An unreadable title may be one the user set, so only a title read as absent is given.
  const sessionTitle = title.kind === 'read' ? tabTitleFor(own.roster, session, title.title) : undefined;
  const texts = [missedStart, bound, renamed, hint, cancelled, lines, digest, budgetLine].filter((text): text is string => text !== undefined);
  writeReply(runtime, 'prompt', { context: texts.length === 0 ? undefined : texts.join('\n'), sessionTitle });
  return EXIT.ok;
}

/**
 * The start of session `session` when its tab's start hook did not run (T7644): under load a reopened tab can run no
 * start hook while its later hooks run, which leaves the session's record on the closed tab's process (wakes and the
 * idle pass go by it) and the session without its rules. Its prompt finds the reopen (`missedStartOf`) and runs the
 * start there, once per reopen and host session; undefined when no start was missed.
 */
async function missedStartText(runtime: CliRuntime, kit: Kit, team: string, roster: Roster, session: string, event: HookEvent): Promise<string | undefined> {
  const id = rosterIdOf(roster, session);
  const hostSession = event.session;
  if (id === undefined || hostSession === undefined) {
    return undefined;
  }
  const { records } = await new SessionLog(runtime.files, kit.paths.sessionLog).read();
  const missed = missedStartOf(records, await new SessionRecordStore(runtime.files, kit.paths).read(id), id);
  if (missed === undefined) {
    return undefined;
  }
  const start = missed.resumed === hostSession ? 'resumed' : 'new';
  // The record first, before the hint and the start's heavy reads: a hook cut at its timeout after marking the hint
  // left the record on the closed tab's process for good, and the idle pass reopened the session again (T7807). The
  // start below records again and finds this run its own, so its notes are the ones given.
  await recordSessionStart(runtime, kit, roster.ids, id, hostSession, event.transcript, start);
  // Recorded before the start runs: a start whose record cannot be written gives its rules once, not at every prompt.
  const log = new JsonlHintLog(agedLogOf(runtime, kit.paths, 'bind-hints'));
  if (!(await firstHint(log, hostSession, `missed-start ${new Date(missed.at).toISOString()}`, new Date(runtime.clock.now())))) {
    return undefined;
  }
  const { context, parts } = await startContextOf(runtime, kit, team, { ...event, start });
  const notes = [parts.duplicateNote, parts.modelNote, parts.recordNote, parts.modesNote, parts.envBindNote].filter((note): note is string => note !== undefined);
  return [`${KIT_NAME}: this tab's start hook did not run, so its start comes with this prompt.`, context, ...notes].join('\n');
}

/**
 * PreToolUse on SendMessage: while the owner's daily meeting is open, holds every message to the lead but a
 * CRITICAL one (hook-meeting.ts); otherwise, while the idle pass reopens sessions, turns a message to a session
 * teamrig closed into its urgent line (hook-closed-send.ts), checked before the cold hold, which would read the
 * closed session's old transcript as idle; otherwise holds once a message to a team session idle
 * `messages.coldAfterMinutes` or longer, which would wake it cold, and the same tab's next send to it goes
 * through. Outside a loaded team it prints nothing.
 */
export async function coldSend(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const hostSession = event?.session;
  const message = event === undefined ? undefined : sentMessageOf(event);
  if (hostSession === undefined || message === undefined) {
    return EXIT.ok;
  }
  const found = await sessionTeam(event?.cwd, runtime);
  if (found.kind !== 'team') {
    return EXIT.ok;
  }
  const kit = await openKit(runtime, found.team);
  if (kit.load.status !== 'loaded') {
    return EXIT.ok;
  }
  limitGuardAnswer(runtime, kit.load);
  const { config } = kit.load;
  const roster = await rosterOf(runtime, kit, config);
  const hold =
    (await meetingHold(runtime, kit, config, roster, message, hostSession)) ??
    (await closedSendHold(runtime, kit, config, roster, message, hostSession)) ??
    (await coldSendHold(runtime, kit, config, roster, message, hostSession));
  writeReply(runtime, 'tool-start', hold);
  return EXIT.ok;
}

/**
 * PostToolUse on SendMessage: after a send that was not delivered (no live session answers to the name),
 * hands the model one line to leave the message as an inbox line instead, so it is not lost. Outside a
 * loaded team it prints nothing.
 */
export async function failedSend(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  writeReply(runtime, 'tool-end', event === undefined ? undefined : await failedSendReplyOf(runtime, event));
  return EXIT.ok;
}

/** The failed-send hook's reply to this call, alone or in a `hook after` set: the inbox line to write instead, or none. */
export async function failedSendReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const failed = failedSendOf(event);
  if (failed === undefined) {
    return undefined;
  }
  const found = await sessionTeam(event.cwd, runtime);
  if (found.kind !== 'team') {
    return undefined;
  }
  const kit = await openKit(runtime, found.team);
  if (kit.load.status !== 'loaded') {
    return undefined;
  }
  const receiver = (await rosterOf(runtime, kit, kit.load.config)).lookup(failed.to);
  return { context: failedSendLine(failed, receiver.ok ? receiver.id : undefined, KIT_NAME, kit.load.config.wake.enabled) };
}

/**
 * PostToolUse on SendMessage (T783): after a delivered message to a session under a sub-lead below the sender, hands
 * the model one line to route such work via that sub-lead next time, naming sessions by the names they are messaged
 * by. A CRITICAL message, a send to or from no team session, or anything outside a loaded team gets nothing.
 */
export async function routeReminder(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  writeReply(runtime, 'tool-end', event === undefined ? undefined : await routeReminderReplyOf(runtime, event));
  return EXIT.ok;
}

/** The route-reminder hook's reply to this call, alone or in a `hook after` set: the line to route via the sub-lead, or none. */
export async function routeReminderReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const sent = deliveredSendOf(event);
  if (sent === undefined) {
    return undefined;
  }
  const found = await sessionTeam(event.cwd, runtime);
  if (found.kind !== 'team') {
    return undefined;
  }
  const kit = await openKit(runtime, found.team);
  if (kit.load.status !== 'loaded') {
    return undefined;
  }
  const { config } = kit.load;
  const roster = await rosterOf(runtime, kit, config);
  const receiver = roster.lookup(sent.to);
  const sender = await teamSessionOf(runtime, kit, roster, event.session ?? null);
  if (!receiver.ok || sender === undefined) {
    return undefined;
  }
  const message = { from: sender, to: receiver.id, text: sent.text };
  const line = routeReminderOf(new LeadTree(config), message, (id) => roster.nameOf(id) ?? id, KIT_NAME);
  return line === undefined ? undefined : { context: line };
}

/**
 * PreToolUse on Agent (and the older Task): asks the person before a helper launch, or refuses it, when
 * the session is past its daily budget while the team is ahead of its pace line, or in the team's quiet
 * hours, as `budget.overAction` and `budget.quietHours` say. The lead and a lifted session always go
 * ahead. Outside a loaded team, with the budget off or on any error it prints nothing.
 */
export async function helperGateHook(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  if (event === undefined) {
    return EXIT.ok;
  }
  writeReply(runtime, 'tool-start', await helperGateOf(runtime, event).catch(() => undefined));
  return EXIT.ok;
}

async function helperGateOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const scope = await hookScopeOf(runtime, event);
  return scope === undefined ? undefined : helperGateReply(runtime, scope, event.transcript);
}

/** What a session's start reads of its hook event. */
type StartEvent = Pick<HookEvent, 'session' | 'cwd' | 'transcript' | 'title' | 'start' | 'model'>;

/** What the carry reads of a start: its kind and the fresh transcript. */
export type CarryEvent = Pick<StartEvent, 'start' | 'transcript'>;

/** The start whose input was no hook input: nothing is known of it, and the session still gets its rules. */
const UNKNOWN_START: StartEvent = { session: undefined, cwd: undefined, transcript: undefined, title: undefined, start: undefined, model: undefined };

type TeamParts = Pick<
  SessionStartInput,
  'teamRules' | 'keptRulesAbove' | 'delegated' | 'renames' | 'titleNote' | 'refreshNote' | 'liveTasksNote' | 'modelNote' | 'verifyNote' | 'duplicateNote' | 'worktreeNote' | 'treeNote' | 'autoModeNote' | 'session' | 'sessionInEnv' | 'tree'
> & {
  /** Why the start's Claude Code process could not be recorded; undefined when it was, or there was nothing to record. */
  readonly recordNote: string | undefined;
  /** The modes this start's environment set that its resumed host session does not run in; undefined when none. */
  readonly modesNote: string | undefined;
  /** Why the tab `$TEAMRIG_SESSION` names could not be bound to its session; undefined when it was, or nothing names it. */
  readonly envBindNote: string | undefined;
};

/**
 * The rules.md of a loaded team and of each team above it, the kept local rules of those above, and its rename log, after binding a hand-started tab by its Claude Code title
 * and recording a Claude Code rename of the session; the pointer to its handover after a refresh; who
 * the session is: `$TEAMRIG_SESSION`, else the area it read its inbox as or was bound to, so a tab that
 * set the team up keeps its identity across a compact or resume; after a refresh or a compaction its live
 * tasks; whether it runs on its configured model and effort; its verifying tasks; and where the team sits
 * in a tree of teams, read from every team config of the kit home. It records the Claude Code process the session
 * started in and the team's Claude config dir (budget/config-dir.ts), binds a tab `$TEAMRIG_SESSION` names to that session in the inbox marks, marks a /clear or a compaction in the session's turn log and prunes the log's old hours (hook-turn-log.ts),
 * and after a compaction has the prompt hook show its unread inbox lines again.
 */
async function teamPartsOf(runtime: CliRuntime, kit: Kit, config: KitConfig, start: StartEvent): Promise<TeamParts> {
  const hostSession = start.session;
  const title = await titleAtStart(runtime, kit, start.start, hostSession, await readTitle(runtime, start));
  const bound = hostSession === undefined ? undefined : await startBindNoteOf(runtime, kit, config, start.start, hostSession, title);
  const renamed = sessionStartNote(await titleOutcome(runtime, kit, config, hostSession, title), hostNameOf(runtime));
  const titleNote = bound === undefined || renamed === undefined ? (bound ?? renamed) : `${bound} ${renamed}`;
  const { renames } = await new JsonlRenameLog(runtime.files, kit.paths.renames).read();
  const roster = new Roster(config, kit.paths.team, renames);
  const refresh = await refreshStartOf(runtime, kit, config, roster, start);
  const fromEnv = envSession(runtime);
  const kitTree = await loadTree(runtime);
  const session = fromEnv ?? (await startSessionOf(runtime, kit, roster, hostSession));
  const id = rosterIdOf(roster, session);
  if (id !== undefined) {
    await logStart(runtime, { config, paths: kit.paths, id }, start).catch(() => undefined);
    // A host that tells none of its folders records none: its teams read as one login (budget/account.ts).
    const hostHome = hostHomeIfKnown(runtime);
    if (hostHome !== undefined) {
      await recordConfigDir(runtime.files, kit.paths.configDirRecord, hostHome).catch(() => undefined);
    }
  }
  const recorded = id === undefined || hostSession === undefined ? undefined : await recordSessionStart(runtime, kit, roster.ids, id, hostSession, start.transcript, start.start);
  if (id !== undefined && hostSession !== undefined && start.start === 'compacted') {
    // As logStart: a start never fails for its bookkeeping; the lines then stay as shown, as before T4228.
    await forgetShownAtCompact(runtime, kit, id, hostSession).catch(() => undefined);
  }
  const envBindNote = fromEnv === undefined || id === undefined || hostSession === undefined ? undefined : await bindNamedTab(runtime, kit, roster, id, hostSession);
  return {
    recordNote: recorded?.failure,
    modesNote: recorded?.modes,
    envBindNote,
    duplicateNote: recorded?.duplicate,
    // A project's rules file the session's host cannot read comes after the teams' own, which keep the room first (T6158).
    teamRules: [...(await readTeamRules(runtime, kit, kitTree)), ...(await projectRulesOf(runtime, config.hosts, start.cwd))],
    keptRulesAbove: keptRulesAboveOf(kit, kitTree),
    delegated: await ownerDelegatesNow(runtime, kit.paths, config, roster),
    renames,
    titleNote,
    refreshNote: refresh.note,
    liveTasksNote: await liveTasksPartOf(runtime, kit, config, id, start.start, refresh),
    modelNote: modelNoteOf(modelsIfKnown(runtime), config, roster, id, start.model),
    verifyNote: await verifyStartNoteOf(runtime, kit.paths, id),
    worktreeNote: worktreeNoteOf(start.cwd, pathsIfKnown(runtime)),
    treeNote: treeNoteOf(kitTree.tree, kit.paths.team, KIT_NAME),
    // As logStart: a start never fails for a read of the person's settings; the flags then wait for doctor and check.
    autoModeNote: await autoModeStartNote(runtime, kit.paths, config, start.cwd ?? runtime.cwd).catch(() => undefined),
    session,
    sessionInEnv: fromEnv !== undefined,
    tree: kitTree.tree.placeOf(kit.paths.team),
  };
}

/**
 * At a compaction, marks the session's inbox as shown through no line for its host session (inbox/shown.ts):
 * the turns that showed its unread lines are gone from the context the session keeps.
 */
async function forgetShownAtCompact(runtime: CliRuntime, kit: Kit, id: string, hostSession: string): Promise<void> {
  await inboxDepsOf(runtime, kit.paths).shown.append(compactedShownMark(id, hostSession, new Date(runtime.clock.now())));
}

/**
 * The SessionStart note for a tab bound as it started: by its title, else, after a clear, by the host process its
 * session refreshed in (a clear keeps the process; the title may name no session).
 */
async function startBindNoteOf(runtime: CliRuntime, kit: Kit, config: KitConfig, start: StartKind | undefined, hostSession: string, title: TitleRead): Promise<string | undefined> {
  const roster = await rosterOf(runtime, kit, config);
  const { outcome } = await bindTab(runtime, kit, { team: kit.paths.team, roster }, hostSession, title);
  if (outcome.kind === 'elsewhere') {
    return `${KIT_NAME}: ${boundElsewhereNote(outcome, kit.paths.team)}`;
  }
  if (start !== 'cleared' || outcome.kind === 'kept' || outcome.kind === 'bound') {
    return boundStartNote(outcome, hostNameOf(runtime));
  }
  return bindAfterClear(runtime, kit, roster, hostSession);
}

/**
 * The line for a session of the team that runs on another model than its `launch` entry (for the
 * lead, unset: the host's lead default), from the model the start's event names; Claude Code leaves it out at some starts, and then
 * nothing is checked, as on a host that knows no models. The effort is checked at the first Stop: SessionStart gets no effort level, and
 * `$CLAUDE_EFFORT` here can be the value of the session whose shell started this one.
 */
function modelNoteOf(models: HostModels | undefined, config: KitConfig, roster: Roster, id: string | undefined, model: string | undefined): string | undefined {
  if (models === undefined || id === undefined) {
    return undefined;
  }
  return modelCheckLine(models, roster.nameOf(id) ?? id, launchOf(config, id, leadLaunchFrom(models)), { model, effort: undefined });
}

/** The team session an id or any name it has had finds; undefined for none, or a name the team does not know. */
function rosterIdOf(roster: Roster, session: string | undefined): string | undefined {
  const found = session === undefined ? undefined : roster.lookup(session);
  return found?.ok === true ? found.id : undefined;
}

/** Where the run's host keeps a session's scratchpad and plan; none on a host that tells none of its folders. */
function carryPlaces(runtime: CliRuntime): CarryPlaces | undefined {
  const paths = pathsIfKnown(runtime);
  return paths === undefined ? undefined : { scratchpadOf: (transcript) => paths.scratchpadOf(transcript, tmpdir()), planFile: (slug) => paths.planFile(runtime.userHome, slug) };
}

function carryRecordFailed(error: unknown): string {
  return `${KIT_NAME} could not keep its record of the jobs your /clear kept (${errorMessage(error)}); after a new process, check CronList against your handover.`;
}

/** What the old transcript leaves (undefined when it is gone), and the jobs an earlier /clear left live in its process. */
interface CarryRead {
  readonly carry: Carry | undefined;
  readonly inherited: readonly CarriedCron[];
}

/**
 * What the session of `transcript` leaves. On a host whose transcript teamrig cannot read there is none to read, so
 * this is undefined as for a transcript that is gone, and the jobs on record stay as they were.
 */
async function carryOfTranscript(runtime: CliRuntime, transcript: string, now: number, inherited: readonly CarriedCron[], handoverPath?: string): Promise<Carry | undefined> {
  const reader = transcriptsIfKept(runtime);
  return reader === undefined ? undefined : readCarry(reader, runtime.files, transcript, now, carryPlaces(runtime), inherited, handoverPath);
}

async function carryFrom(runtime: CliRuntime, store: RefreshStore, id: string, transcript: string, now: number): Promise<CarryRead> {
  const record = await store.carried(id);
  const inherited = record?.transcript === transcript ? record.crons : [];
  return { carry: await carryOfTranscript(runtime, transcript, now, inherited, store.handoverPath(id)), inherited };
}

/**
 * Records the jobs the old session had, which a /clear may keep, for the fresh session's transcript, which never
 * names them, so the next refresh still names them (T657); a new process ends them, so it keeps none.
 */
async function keepCarried(store: RefreshStore, id: string, crons: readonly CarriedCron[], start: CarryStart, fresh: string | undefined): Promise<void> {
  if (start === 'same-process' && fresh !== undefined && crons.length > 0) {
    await store.setCarried(id, { transcript: fresh, crons });
  } else {
    await store.clearCarried(id);
  }
}

/**
 * What the session that wrote the handover leaves for this fresh one: its scheduled jobs (which a /clear may keep
 * and a new process ends), counted with those an earlier /clear recorded, and wake-up, and its scratchpad and plan
 * file; a /clear records its jobs for the next refresh. A transcript it cannot read, or a record it cannot write, is
 * said, never thrown: the note itself must still reach the session.
 */
async function carriedLinesOf(runtime: CliRuntime, store: RefreshStore, id: string, transcript: string, { start: kind, transcript: fresh }: CarryEvent, zone: TimeZone): Promise<readonly string[]> {
  const now = runtime.clock.now();
  const start = carryStartOf(kind);
  let read: CarryRead;
  try {
    read = await carryFrom(runtime, store, id, transcript, now);
  } catch (error) {
    return [`${KIT_NAME} could not read what your old session left in ${transcript} (${errorMessage(error)}); check CronList against your handover.`];
  }
  const lines = read.carry === undefined ? [] : [...carryLines(read.carry, now, start, zone), ...(await ownerTurnsNoteOf(runtime, store, id, read.carry.ownerTurns ?? []))];
  try {
    await keepCarried(store, id, read.carry?.crons ?? read.inherited, start, fresh);
    return lines;
  } catch (error) {
    return [...lines, carryRecordFailed(error)];
  }
}

/**
 * What the owner typed in the old session, written beside the handover for the fresh start to read, and the note's
 * line that points at it; a file from an earlier refresh is removed when there is nothing to carry. Says, never
 * throws, when it cannot write it.
 */
async function ownerTurnsNoteOf(runtime: CliRuntime, store: RefreshStore, id: string, turns: readonly OwnerTurn[]): Promise<readonly string[]> {
  const path = store.ownerTurnsPath(id);
  try {
    const line = ownerTurnsLine(turns, path);
    if (line === undefined) {
      await runtime.files.remove(path);
      return [];
    }
    await runtime.files.write(path, ownerTurnsText(turns));
    return [line];
  } catch (error) {
    return [`${KIT_NAME} could not keep what the owner typed in your old session (${errorMessage(error)}): read its transcript's last prompts before you go on.`];
  }
}

/**
 * Keeps the record of the jobs live in the session's process at a start the refresh did not carry: a /clear moves
 * it on to the fresh transcript with the jobs the cleared session made, a compaction keeps the transcript and the
 * record, and a new process ends them all. A fork keeps it too: no host says whether the fork runs in the old
 * process or a new one, so the next /clear or new process settles it. Says, never throws,
 * when it cannot.
 */
async function carryRecordAt(runtime: CliRuntime, store: RefreshStore, id: string, { start, transcript: fresh }: CarryEvent): Promise<string | undefined> {
  if (start === undefined || start === 'compacted' || start === 'forked') {
    return undefined;
  }
  try {
    if (carryStartOf(start) === 'new-process') {
      await store.clearCarried(id);
      return undefined;
    }
    const record = await store.carried(id);
    if (record !== undefined) {
      const carry = await carryOfTranscript(runtime, record.transcript, runtime.clock.now(), record.crons);
      await keepCarried(store, id, carry?.crons ?? record.crons, 'same-process', fresh);
    }
    return undefined;
  } catch (error) {
    return carryRecordFailed(error);
  }
}

/** The most inbox lines a fresh start lists again, newest kept, and the most characters it gives each. */
const READ_SINCE_CAPS = { maxLines: 10, maxChars: 500 };

/**
 * The inbox lines the session marked read after its handover was written (the file's time, else when it was marked
 * ready), which the handover may not hold, for the fresh start after a refresh (#835); none when it read none. Says,
 * never throws, when it cannot read them.
 */
async function readSinceNoteOf(runtime: CliRuntime, kit: Kit, store: RefreshStore, id: string, readyAt: string | undefined, zone: TimeZone): Promise<readonly string[]> {
  const deps = inboxDepsOf(runtime, kit.paths);
  try {
    const since = (await runtime.files.modifiedAt(store.handoverPath(id))) ?? (readyAt === undefined ? undefined : Date.parse(readyAt));
    if (since === undefined || Number.isNaN(since)) {
      return [];
    }
    const lines = await readSinceOf(deps, id, new Date(since));
    if (lines.length === 0) {
      return [];
    }
    const kept = lines.slice(-READ_SINCE_CAPS.maxLines);
    const older = lines.length - kept.length;
    return [
      `Your old session read ${lines.length} inbox line(s) after your handover was written, so it may not hold them; act on them as on new ones:`,
      ...kept.map((line) => clipEnd(lineOnClock(line, zone), READ_SINCE_CAPS.maxChars)),
      ...(older === 0 ? [] : [`(${older} older one(s) left out: read them in ${deps.inboxes.pathOf(id)})`]),
    ];
  } catch (error) {
    return [`${KIT_NAME} could not list the inbox lines your old session read (${errorMessage(error)}): check the end of ${deps.inboxes.pathOf(id)} against your handover.`];
  }
}

/** What a start says about the context refresh: its note, and whether this is the fresh start a handover was written for. */
interface RefreshStart {
  readonly note: string | undefined;
  readonly refreshed: boolean;
}

const NO_REFRESH: RefreshStart = { note: undefined, refreshed: false };

/**
 * A fresh start (`/clear`, a new process) after the session's handover was marked ready: the note
 * that points it at the handover, given once. A start that keeps the old context (compact, resume)
 * leaves the handover waiting; a small context again (a compaction too) starts the task count over.
 * With refresh on or off, a turn that was cut off by an error gets its line after that note (../cut-off-start.ts).
 * It never throws, so the session always gets its rules.
 */
async function refreshStartOf(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, start: StartEvent): Promise<RefreshStart> {
  try {
    const id = await teamSessionOf(runtime, kit, roster, start.session ?? null);
    if (id === undefined) {
      return NO_REFRESH;
    }
    const refresh = await refreshNoteOf(runtime, kit, config, id, start);
    const cutOff = await cutOffStartLineOf(runtime, kit.paths, id, start, teamZone(config, runtime));
    return cutOff === undefined ? refresh : { ...refresh, note: refresh.note === undefined ? cutOff : `${refresh.note}\n${cutOff}` };
  } catch (error) {
    return { note: `${KIT_NAME} could not check for a refresh handover (${errorMessage(error)}); if you wrote one before a /clear, read it first.`, refreshed: false };
  }
}

/** The refresh's own part of `refreshStartOf` for session `id`: takes the decision and keeps its state. */
async function refreshNoteOf(runtime: CliRuntime, kit: Kit, config: KitConfig, id: string, start: StartEvent): Promise<RefreshStart> {
  const store = new RefreshStore(runtime.files, kit.paths);
  await store.adoptOlderHandover(id);
  const now = new Date(runtime.clock.now()).toISOString();
  const state = await store.state(id);
  const decision = decideStart(state, start.start, config.refresh, store.handoverPath(id), now, fileRoutesOf(runtime)?.readBeforeEdit);
  if (decision.kind !== 'inject') {
    if (decision.kind !== 'none') {
      await store.setState(id, decision.state);
    }
    const unfinished = decision.kind === 'unfinished' && (await runtime.files.modifiedAt(store.handoverPath(id))) !== undefined ? decision.note : undefined;
    const recordNote = config.refresh.enabled ? await carryRecordAt(runtime, store, id, start) : undefined;
    const lines = [unfinished, recordNote].filter((line) => line !== undefined);
    return lines.length === 0 ? NO_REFRESH : { note: lines.join('\n'), refreshed: false };
  }
  await store.setState(id, decision.state);
  await store.clearRequest(id);
  return { note: [decision.note, ...(await refreshNoteLinesOf(runtime, kit, config, store, id, state, start))].join('\n'), refreshed: true };
}

/**
 * The note's lines after the handover pointer, for a refresh just taken from `state`: what the old session left to
 * carry, the inbox lines it read after its handover was written, and the draft case records its handover's decisions
 * became. A late take (`refresh/late-take.ts`) gives the same lines when this hook ran out of time (#2999). Says, never
 * throws, what it cannot read.
 */
export async function refreshNoteLinesOf(runtime: CliRuntime, kit: Kit, config: KitConfig, store: RefreshStore, id: string, state: RefreshState | undefined, start: CarryEvent): Promise<readonly string[]> {
  const carried =
    state?.phase === 'ready' && state.transcript !== null
      ? await carriedLinesOf(runtime, store, id, state.transcript, start, teamZone(config, runtime))
      : [await carryRecordAt(runtime, store, id, start)].filter((line) => line !== undefined);
  const read = await readSinceNoteOf(runtime, kit, store, id, state?.phase === 'ready' ? state.at : undefined, teamZone(config, runtime));
  const cases = await handoverCaseLines(runtime, { config, paths: kit.paths }, id, store.handoverPath(id));
  return [...carried, ...read, ...cases];
}

/**
 * The live-task block (hooks/live-tasks.ts) at the fresh start after a refresh and after a compaction, after `start`'s
 * first lines, which make it the work block's start (T1529), with its shorter forms for a start with less room (T1939);
 * none at another start or for no session.
 */
async function liveTasksPartOf(runtime: CliRuntime, kit: Kit, config: KitConfig, id: string | undefined, kind: StartKind | undefined, refresh: RefreshStart): Promise<CuttableNote | undefined> {
  if (id === undefined || !showsLiveTasks(kind, refresh.refreshed)) {
    return undefined;
  }
  const start = await blockStartOf(runtime, kit, config, id);
  return liveTasksNoteOf(runtime, kit.paths, config, id, teamZone(config, runtime), start);
}

/** The refresh facts every turn end may need: the lead's request, the context size from the transcript's tail, and the open meeting. */
async function stopFactsOf(runtime: CliRuntime, scope: SessionScope, store: RefreshStore, transcript: string | undefined): Promise<StopFacts> {
  const { roster, id } = scope;
  const request = await store.request(id);
  // A host that keeps no readable transcript or prices no call tells no context size: the lead's request and the meeting still count.
  const source = contextSourceIfTold(runtime);
  return {
    requestedBy: request === undefined ? undefined : (roster.nameOf(request.by) ?? request.by),
    tokens: transcript === undefined || source === undefined ? undefined : await readContextTokens(source, runtime.files, transcript),
    meeting: await inMeetingNow(runtime, scope),
    due: undefined,
  };
}

/** The owner's turn-end line when the lead did hand-off work itself (lead-boundary.ts); none for another session, with the boundary off or without a transcript. */
async function leadStopLines(runtime: CliRuntime, scope: SessionScope, transcript: string | undefined): Promise<readonly string[]> {
  const { kit, config, id } = scope;
  if (!config.leadBoundary.enabled || id !== config.roles.lead || transcript === undefined) {
    return [];
  }
  const text = await runtime.files.readTail(transcript, TRANSCRIPT_TAIL_BYTES);
  const toolCall = toolCallIfShaped(runtime);
  if (text === undefined || toolCall === undefined) {
    return [];
  }
  const turn = turnToolsOf(transcriptsOf(runtime), toolCall, text, Buffer.byteLength(text, 'utf8') >= TRANSCRIPT_TAIL_BYTES, undefined);
  const line = leadStopLine(leadTallyOf(turn, await turnLeadPathsOf(runtime, kit, config, await loadTree(runtime), turn)), config.leadBoundary.searchNudgeAt);
  return line === undefined ? [] : [line];
}

/** The refresh decision for this turn's end; none with refresh off. */
async function refreshDecisionOf(runtime: CliRuntime, scope: SessionScope, event: HookEvent): Promise<StopDecision> {
  const { kit, config, roster, id } = scope;
  if (!config.refresh.enabled) {
    return { kind: 'none' };
  }
  const store = new RefreshStore(runtime.files, kit.paths);
  const state = await store.state(id);
  if (state?.phase === 'ready' && state.noticed) {
    // A turn after the notice: the session went on from its context, so a restart held back for work is stale (T1383).
    await store.clearParked(id);
  }
  const target = restartTargetOf(runtime, event);
  // The turn end is never told the window: the one the mod last reported for this tab caps the session's own limit (#1543).
  const settings = sessionSettingsOf(config, id, (await store.window(id, event.session)).window);
  const context: StopContext = {
    stopHookActive: event.stopActive,
    settings,
    now: new Date(runtime.clock.now()).toISOString(),
    session: { id, team: kit.paths.team, name: roster.nameOf(id) ?? id },
    handoverPath: store.handoverPath(id),
    command: KIT_NAME,
    canRestart: autoRestartOf(config, id) && target !== undefined,
    transcript: event.transcript ?? null,
  };
  // The facts are read only as far as the decision needs them: most turn ends stop at the transcript's tail.
  const first = decideStop(state, context);
  const facts = first.kind === 'measure' ? await stopFactsOf(runtime, scope, store, event.transcript) : undefined;
  const measured = facts === undefined ? first : decideStop(state, context, facts);
  // The facts a due refresh or notice reads, the running work from the transcript the event names.
  const decided =
    facts !== undefined && measured.kind === 'measure' ? decideStop(state, context, { ...facts, due: await dueFactsAt(runtime, store, id, event.transcript) }) : measured;
  // Looked up once for the restart and the state: each look at a process starts a PowerShell on Windows, and a Stop
  // hook past the host's timeout is killed with every process it started.
  const looked = decided.kind === 'notice' ? await hostSessionLookup(runtime) : undefined;
  const hostPid = looked?.kind === 'found' ? looked.pid : undefined;
  // A forked worker outside the tab (`forkedOutsideTab`) arms nothing and records no notice: the tab's own Stop hook
  // gives the notice and arms the restart with the tab's process, session and transcript.
  if (decided.kind === 'notice' && decided.restart && (await forkedOutsideTab(runtime, kit.paths, roster.ids, id, hostPid))) {
    return { kind: 'none' };
  }
  const decision =
    looked !== undefined && decided.kind === 'notice' && decided.restart && target !== undefined
      ? await restartOrPark(runtime, store, { team: kit.paths.team, id, context, target, lookup: looked }, decided, { paths: kit.paths, config })
      : decided;
  switch (decision.kind) {
    case 'write':
    case 'block':
      // Written before anything is printed: a block whose state is not recorded would ask again at every stop.
      await store.setState(id, decision.state);
      break;
    case 'notice':
      // With the Claude Code process it is given in: a /clear keeps the process, so the fresh tab binds by it.
      await store.setState(id, { ...decision.state, claudePid: hostPid ?? null });
      break;
    case 'none':
    case 'measure':
      break;
  }
  return decision;
}

/**
 * The line that tells the user, once per context window, that the session's own refresh limit is past what its
 * window takes and is capped (`windowWarningOf`, #1543); recorded before it is shown, so it is never shown twice.
 */
async function windowWarningLinesOf(runtime: CliRuntime, scope: SessionScope, hostSession: string | undefined): Promise<readonly string[]> {
  const { kit, config, id } = scope;
  if (!config.refresh.enabled) {
    return [];
  }
  const store = new RefreshStore(runtime.files, kit.paths);
  const warning = windowWarningOf(config, id, await store.window(id, hostSession), KIT_NAME);
  if (warning === undefined) {
    return [];
  }
  await store.setWindow(id, { windowWarned: warning.warned });
  return [warning.line];
}

/** The model notices for the user at this turn's end (`stopModelNotices`); none when the event names no session. */
async function modelNoticesOf(runtime: CliRuntime, scope: SessionScope, event: Pick<HookEvent, 'session' | 'transcript' | 'effort'>): Promise<readonly string[]> {
  const hostSession = event.session;
  if (hostSession === undefined) {
    return [];
  }
  const { kit, config, roster, id } = scope;
  const models = modelsIfKnown(runtime);
  return stopModelNotices(transcriptsIfKept(runtime), models, runtime.files, new ModelNoticeStore(runtime.files, kit.paths.modelNotices), {
    id,
    name: roster.nameOf(id) ?? id,
    launch: launchOf(config, id, leadLaunchFrom(models)),
    hostSession,
    effort: event.effort,
    transcript: event.transcript,
  });
}

/**
 * The one-time ask that sends the session back at this turn's end: for a hired session, to write its handover
 * (last-task-ask.ts), else, while a task of it waits, to work its other tasks (keep-working.ts). None on a stop the
 * hook already blocked, or while the refresh blocks or waits for its restart, so the asks wait for a later stop.
 */
async function askBlockOf(runtime: CliRuntime, scope: SessionScope, stopActive: boolean, decision: StopDecision): Promise<string | undefined> {
  if (stopActive || decision.kind === 'block' || decision.kind === 'notice') {
    return undefined;
  }
  return (await lastTaskAskReasonOf(runtime, scope.config, scope.kit.paths, scope.id)) ?? keepWorkingReasonOf(runtime, scope);
}

/**
 * The tab's title at this turn's end with tab status on (hook-tab-status.ts): a circle before the refresh
 * notice's title, else before the session's topic. Undefined with tab status off, which leaves the notice's
 * own title, at a block, whose turn goes on, and on an error.
 */
async function stopTabTitleOf(runtime: CliRuntime, team: TeamScope, roster: Roster | undefined, event: HookEvent, decision: StopDecision): Promise<string | undefined> {
  if (!tabStatusOn(runtime, team.config) || decision.kind === 'block') {
    return undefined;
  }
  const own = { team: team.kit.paths.team, roster: roster ?? (await rosterOf(runtime, team.kit, team.config)) };
  return tabTitleOf(runtime, event, own, { label: decision.kind === 'notice' ? decision.title : undefined }).catch((): string | undefined => undefined);
}

/**
 * The reply at this turn's end; none outside a team, and only the tab's title (with tab status on) in a tab
 * that is no session of it. The refresh, the model notices, the budget lines and the verify-by lines fail
 * apart: an error in one leaves the others.
 */
async function stopReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const team = await teamScopeOf(runtime, event.cwd);
  const scope = team === undefined ? undefined : await sessionScopeOf(runtime, team, event.session);
  if (scope === undefined) {
    const none: StopDecision = { kind: 'none' };
    return team === undefined ? undefined : stopReply(none, [], await stopTabTitleOf(runtime, team, undefined, event, none));
  }
  await logReply(runtime, { config: scope.config, paths: scope.kit.paths, id: scope.id }, event).catch(() => undefined);
  // Before the refresh, which records a block's state before it prints: this block leaves the rest to the next stop.
  const dropped = await droppedEditReasonOf(runtime, event, 'main').catch((): string | undefined => undefined);
  if (dropped !== undefined) {
    return blockReply(dropped);
  }
  // Before the refresh too, for the same reason: a hand step typed into the reply is unsafe now (core rule 11).
  const handStep = await handStepReasonOf(runtime, event).catch((): string | undefined => undefined);
  if (handStep !== undefined) {
    return blockReply(handStep);
  }
  const decision = await refreshDecisionOf(runtime, scope, event).catch((): StopDecision => ({ kind: 'none' }));
  const window = await windowWarningLinesOf(runtime, scope, event.session).catch((): readonly string[] => []);
  // Before the model notices, which then read the level just written: no "runs at another effort" for a typed /effort.
  const effort = await effortWritebackOf(runtime, scope, event).catch((): EffortWritebackOutcome => ({ config: scope.config, lines: [] }));
  const notices = await modelNoticesOf(runtime, { ...scope, config: effort.config }, event).catch((): readonly string[] => []);
  const budget = await stopBudgetLines(runtime, scope, event.transcript).catch((): readonly string[] => []);
  const verify = await verifyByLinesOf(runtime, scope.kit.paths, scope.id, teamZone(scope.config, runtime)).catch((): readonly string[] => []);
  await ensureWatch(runtime, scope.kit, scope.config).catch(() => undefined);
  const hookless = await checkHooklessTabs(runtime, scope.kit, scope.config).catch((): readonly string[] => []);
  const lead = await leadStopLines(runtime, scope, event.transcript).catch((): readonly string[] => []);
  const restriction = await restrictionStopLines(runtime, scope.kit.paths, event, KIT_NAME);
  const lines = [...window, ...effort.lines, ...notices, ...restriction, ...budget, ...verify, ...lead, ...hookless];
  const ask = await askBlockOf(runtime, scope, event.stopActive, decision).catch((): string | undefined => undefined);
  if (ask === undefined && decision.kind !== 'block') {
    // Only a turn that ends: a block sends the session on working, which its next tool's end records.
    await recordTabNeed(runtime, event, scope).catch(() => undefined);
  }
  return ask === undefined ? stopReply(decision, lines, await stopTabTitleOf(runtime, scope, scope.roster, event, decision)) : blockReply(ask, lines);
}

/**
 * Stop, at the end of every turn: first sends the session back, once, to a skill edit of the turn that
 * Claude Code refused and it never redid (hook-dropped-edit.ts), leaving the rest to its next stop; next, once, to a
 * reply that handed the human a shell or JSON block or a call line with no pinned sha256 (hook-hand-step.ts, core
 * rule 11). It asks the session for its handover once when its context reached the
 * team's threshold or the lead asked, and at a task end (`set done`) also after enough tasks, then tells the user
 * once that it waits for /clear, or with `refresh.autoRestart` that it restarts by itself when idle (hook-restart.ts). It
 * writes an `/effort` the user typed in the session to its `launch` entry, logs it and tells its leader
 * (hook-effort-writeback.ts). It also tells the user, once each, when the session runs at another
 * effort than its `launch` entry or Claude Code switched its model after a safeguard stop, and once a
 * day when the date to verify one of its verifying tasks by has come. In a host whose transcript tells the
 * restriction a session runs under (hook-restriction.ts), it tells the user that once for each restriction. Under `hiring.policy` `automatic` it asks a
 * hired session whose last open task closed, once, to write its handover and retire; after a `set` to waiting it sends the
 * session, once, to its work it can start that does not come after the waiting task (keep-working.ts),
 * never in quiet hours or past its daily budget. When no `issue watch` holds the team's lease it
 * starts one hidden in the background (issue-watch.ts), and every 10 minutes it tells the lead of
 * a team tab that runs without its hooks (hook-hookless.ts). With tab status on, it also sets the
 * tab's title to the ready circle, or the working one while a helper runs, in any tab of the team (hook-tab-status.ts).
 * Each team session's reply is logged for the task pane (hook-turn-log.ts). In a host with no tab mod, such as Codex
 * CLI, it then runs the team's idle pass, which such a host's tabs would otherwise never run (hook-turn-end-pass.ts).
 * A turn with nothing to say reads only small files and the transcript's tail (and, at the first stop of a UTC day,
 * the register log; with tab status on, the longer tail where helpers start), and prints nothing but the tab's title.
 * It never blocks on an error, and ignores input that is not a hook payload (which would judge a boundary without
 * its transcript): a refresh is a convenience, and the next stop tries again.
 */
export async function stop(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const reply = event === undefined ? undefined : await stopReplyOf(runtime, event).catch((): HookReply | undefined => undefined);
  writeReply(runtime, 'stop', reply);
  // After the reply, which neither step may hold up or cost: an error here leaves the next turn's end to try again.
  if (event !== undefined) {
    await turnEndWeekReading(runtime, event).catch((error: unknown) => runtime.out.stderr(`teamrig hook stop: the plan's reading was not saved: ${errorMessage(error)}`));
    await turnEndIdlePass(runtime, event).catch((error: unknown) => runtime.out.stderr(`teamrig hook stop: the idle pass did not run: ${errorMessage(error)}`));
  }
  return EXIT.ok;
}

/**
 * SessionStart: the core rules from the team config, who the session is (after a refresh, its handover; after a
 * refresh or a compaction, its live tasks), the team's rules.md, and, in a host whose transcript tells it, the
 * restriction the resumed session's last turn ran under (hook-restriction.ts). It starts the team's `issue watch` when none runs. A compaction inside a helper fires it too,
 * under the session's id: that start gets the helper's context (hook-helper-start.ts) and binds, renames and
 * refreshes nothing.
 */
export async function sessionStart(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const found = await sessionTeam(event?.cwd, runtime);
  const opens = opensSession(event?.start);
  switch (found.kind) {
    case 'none': {
      // No team here: no rules for the model, but the human still sees teamrig is running and how to start a team.
      if (opens) {
        writeReply(runtime, 'session-start', { notice: await statusNoticeOf(runtime, { kind: 'none' }, { kind: 'none', why: NO_TEAM_HERE }) });
      }
      return EXIT.ok;
    }
    case 'broken': {
      const notice = opens ? await statusNoticeOf(runtime, { kind: 'broken', problem: `${found.from} ${found.problem}` }, { kind: 'none', why: found.problem }) : undefined;
      writeReply(runtime, 'session-start', sessionStartReply(`${KIT_NAME}: no team, so no team rules: ${found.from} ${found.problem}`, [notice]));
      return EXIT.ok;
    }
    case 'team':
      break;
  }
  const kit = await openKit(runtime, found.team);
  const helper = helperOf(event?.helper);
  if (helper !== undefined) {
    // A compaction inside a helper: the helper's rules again, and none of the session's side effects.
    writeReply(runtime, 'session-start', sessionStartReply(await helperContextOf(runtime, kit, event?.session, helper.agentType)));
    return EXIT.ok;
  }
  const { context, parts } = await startContextOf(runtime, kit, found.team, event);
  const requirementsNote = await requirementsNoteOnce({
    // The status line an opening session shows names what the node and git steps find: the note keeps the rest.
    problems: (await runtime.requirements.problems()).filter((problem) => !opens || !shownByInstallSteps(problem)),
    log: new JsonlHintLog(agedLogOf(runtime, kit.paths, 'bind-hints')),
    hostSession: event?.session ?? null,
    now: new Date(runtime.clock.now()),
    words: { command: KIT_NAME, host: hostNameIfKnown(runtime) },
  });
  if (kit.load.status === 'loaded') {
    // A team whose sessions all stopped has no watch; the first to start brings it back, before any turn ends.
    await ensureWatch(runtime, kit, kit.load.config).catch(() => undefined);
  }
  const status = opens ? await statusNoticeOf(runtime, { kind: 'team', team: found.team, seat: startSeatOf(kit, parts) }, { kind: 'found', team: found.team, load: kit.load }, kit) : undefined;
  writeReply(runtime, 'session-start', sessionStartReply(context, [status, parts.duplicateNote, parts.modelNote, parts.recordNote, parts.modesNote, parts.envBindNote, requirementsNote]));
  return EXIT.ok;
}

/** A start's team parts where the team config does not load: no session is known, and nothing is bound or recorded. */
const UNLOADED_PARTS: TeamParts = {
  recordNote: undefined,
  modesNote: undefined,
  envBindNote: undefined,
  teamRules: [],
  keptRulesAbove: [],
  delegated: false,
  renames: [],
  titleNote: undefined,
  refreshNote: undefined,
  liveTasksNote: undefined,
  modelNote: undefined,
  verifyNote: undefined,
  duplicateNote: undefined,
  worktreeNote: undefined,
  treeNote: undefined,
  autoModeNote: undefined,
  session: undefined,
  sessionInEnv: false,
  tree: undefined,
};

/** What a session's start gives the model: its rules and, from a transcript that tells it, the restriction its last turn ran under. */
interface StartContext {
  readonly context: string;
  /** The team parts the rules came from, with the start's notes for the person. */
  readonly parts: TeamParts;
}

/**
 * A session's start in team `team` (`teamPartsOf`, with its side effects: the session record, bindings, the turn log),
 * and the context it gives the model. The SessionStart hook runs it, and the prompt hook of a tab whose start that hook
 * missed (T7644).
 */
async function startContextOf(runtime: CliRuntime, kit: Kit, team: string, event: HookEvent | undefined): Promise<StartContext> {
  const parts = kit.load.status === 'loaded' ? await teamPartsOf(runtime, kit, kit.load.config, event ?? UNKNOWN_START) : UNLOADED_PARTS;
  const rules = sessionStartContext({ team, load: kit.load, ...parts, command: KIT_NAME, platform: runtime.platform, clock: rulesClockOf(runtime) });
  // A resumed or compacted session's transcript tells the restriction its last turn ran under; a new one's tells none yet.
  const restriction = event === undefined ? undefined : await restrictionOfEvent(runtime, event);
  return { context: restriction === undefined ? rules : `${rules}\n${restrictionLine(restriction, KIT_NAME)}`, parts };
}

/** What the TEAM install step says where no pointer names a team: the status line says "no team yet" in its place. */
const NO_TEAM_HERE = 'no team found from here';

/** The status line a session opens with (status/report.ts): the summary `teamrig doctor` prints first, from the same report. */
async function statusNoticeOf(runtime: CliRuntime, team: StatusTeam, look: TeamLook, kit?: Kit): Promise<string> {
  return statusSummary(await readStatus(runtime, team, look, kit), KIT_NAME);
}

/** This tab's seat as the start found it: unknown where the config does not load, whose install step names that instead. */
function startSeatOf(kit: Kit, parts: TeamParts): StatusSeat {
  if (kit.load.status !== 'loaded') {
    return { kind: 'unknown' };
  }
  const roster = new Roster(kit.load.config, kit.paths.team, parts.renames);
  return seatOf(roster, kit.load.config, rosterIdOf(roster, parts.session));
}
