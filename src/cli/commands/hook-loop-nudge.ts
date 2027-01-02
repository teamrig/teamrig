import { toolUseOf, type ToolUse } from '../../budget/line.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { leadLineAt, leadNudgeLine, leadNudgeRank, leadWorkOf, taskOwnersOf } from '../../hooks/lead-boundary.ts';
import { LeadTurnStore } from '../../hooks/lead-turn.ts';
import { chainOf, nudgeLine, turnTasksOf, turnToolsOf } from '../../hooks/loop-nudge.ts';
import { TRANSCRIPT_TAIL_BYTES } from '../../names/title.ts';
import type { HookEvent, HookReply, ToolCallShape } from '../../ports/host/index.ts';
import { JsonlEventLog } from '../../register/store.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { toolCallIfShaped, transcriptsOf, usageIfMetered } from '../host.ts';
import { openKit, rosterOf, type Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { meterTabMidTurn } from './hook-budget.ts';
import { loadTree } from '../tree.ts';
import { readHookInput, sessionTeam, teamSessionOf, turnLeadPathsOf } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';

/** The tool the hook fires for, from the event's call; undefined for an event with no call or a call with no id. */
function currentToolOf(event: HookEvent): ToolUse | undefined {
  const { call } = event;
  return call?.id === undefined ? undefined : toolUseOf(call.id, call);
}

/**
 * The team session of this tab, looked up only when the budget or the lead boundary needs it; undefined for a tab
 * that is none of the team's.
 */
async function tabSessionOf(runtime: CliRuntime, kit: Kit, config: KitConfig, event: HookEvent): Promise<{ roster: Roster; id: string } | undefined> {
  if (!config.budget.enabled && !config.leadBoundary.enabled) {
    return undefined;
  }
  const roster = await rosterOf(runtime, kit, config);
  const id = await teamSessionOf(runtime, kit, roster, event.session ?? null);
  return id === undefined ? undefined : { roster, id };
}

/** The sessions that own the tasks the turn's prompt names, read from the register's working set; none when it names none. */
async function promptTaskOwners(runtime: CliRuntime, kit: Kit, config: KitConfig, tasks: readonly string[]): Promise<readonly string[]> {
  if (tasks.length === 0) {
    return [];
  }
  const { state } = await new JsonlEventLog(runtime.files, kit.paths.events).read();
  return taskOwnersOf(tasks, state.tasks, config.roles.lead);
}

/**
 * The lead-boundary line after `current`, with the team tree read for its sub-teams' folders and the register for
 * the owners of the task folders the turn searches. Only a research call reads the register for the owners of the
 * tasks the turn's prompt names, whom the line asks the lead to send the question to; an unreadable register leaves
 * it generic.
 */
async function leadBoundaryLine(runtime: CliRuntime, kit: Kit, config: KitConfig, toolCall: ToolCallShape, text: string, cut: boolean, current: ToolUse): Promise<string | undefined> {
  const reader = transcriptsOf(runtime);
  const turn = turnToolsOf(reader, toolCall, text, cut, current);
  const paths = await turnLeadPathsOf(runtime, kit, config, await loadTree(runtime), turn);
  const research = leadWorkOf(current, paths) === 'research';
  const owners = research ? await promptTaskOwners(runtime, kit, config, turnTasksOf(reader, toolCall, text, cut)).catch((): readonly string[] => []) : [];
  return leadNudgeLine(turn, current, paths, config.leadBoundary.searchNudgeAt, owners);
}

/**
 * The lead-boundary line on a host whose hooks name no transcript to count the turn from: ranked by the record
 * teamrig keeps of the turn itself, which the prompt hook starts (hook-lead-turn.ts, T8318). No chain nudge there,
 * as its line is a price read from the transcript.
 */
async function recordedBoundaryLines(event: HookEvent, runtime: CliRuntime): Promise<readonly string[]> {
  const current = currentToolOf(event);
  // Before the team is read, so a call that cannot be counted opens nothing.
  if (event.session === undefined || current === undefined || toolCallIfShaped(runtime) === undefined) {
    return [];
  }
  const found = await sessionTeam(event.cwd, runtime);
  const kit = found.kind === 'team' ? await openKit(runtime, found.team) : undefined;
  if (kit === undefined || kit.load.status !== 'loaded' || !kit.load.config.leadBoundary.enabled) {
    return [];
  }
  const { config } = kit.load;
  const tab = await tabSessionOf(runtime, kit, config, event);
  if (tab?.id !== config.roles.lead) {
    return [];
  }
  const paths = await turnLeadPathsOf(runtime, kit, config, await loadTree(runtime), [current]);
  const work = leadWorkOf(current, paths);
  const lastRank = work === undefined ? undefined : leadNudgeRank(work, config.leadBoundary.searchNudgeAt);
  if (work === undefined || lastRank === undefined) {
    return [];
  }
  const place = await new LeadTurnStore(runtime.files, kit.paths.leadTurn).add(event.session, work, current.id, lastRank);
  if (place === undefined) {
    return [];
  }
  const owners = work === 'research' ? await promptTaskOwners(runtime, kit, config, place.tasks).catch((): readonly string[] => []) : [];
  const line = leadLineAt(current, paths, place.rank, config.leadBoundary.searchNudgeAt, owners);
  return line === undefined ? [] : [line];
}

/**
 * The lines for this call: the chain nudge and, on the lead's tab, the lead-boundary nudge; none for a
 * helper's call, outside a loaded team or with both off. Without a transcript only the lead-boundary nudge is left.
 */
async function loopNudgeLines(event: HookEvent, runtime: CliRuntime): Promise<readonly string[]> {
  if (event.helper?.id !== undefined) {
    return [];
  }
  const transcript = event.transcript;
  if (transcript === undefined) {
    return recordedBoundaryLines(event, runtime);
  }
  const found = await sessionTeam(event.cwd, runtime);
  const kit = found.kind === 'team' ? await openKit(runtime, found.team) : undefined;
  if (kit === undefined || kit.load.status !== 'loaded') {
    return [];
  }
  const { config } = kit.load;
  const tab = await tabSessionOf(runtime, kit, config, event).catch(() => undefined);
  if (tab !== undefined) {
    // Apart from the nudges: a failed meter run leaves them, and the next call or the Stop hook meters again.
    await meterTabMidTurn(runtime, { kit, config, ...tab }, transcript).catch(() => false);
  }
  const at = config.loops.chainNudgeAt;
  // A failed lookup counts as another session.
  const lead = config.leadBoundary.enabled && tab?.id === config.roles.lead;
  const text = at > 0 || lead ? await runtime.files.readTail(transcript, TRANSCRIPT_TAIL_BYTES) : undefined;
  // A host whose calls teamrig cannot read gets neither nudge: both count the turn's calls by what each is for.
  const toolCall = toolCallIfShaped(runtime);
  if (text === undefined || toolCall === undefined) {
    return [];
  }
  const cut = Buffer.byteLength(text, 'utf8') >= TRANSCRIPT_TAIL_BYTES;
  const current = currentToolOf(event);
  // A host whose calls teamrig cannot price gets no chain nudge: the line is the price of the re-reads.
  const usage = at > 0 ? usageIfMetered(runtime) : undefined;
  const chain = usage === undefined ? undefined : nudgeLine(usage, chainOf(transcriptsOf(runtime), toolCall, usage, text, cut, current), at);
  const boundary = lead && current !== undefined ? await leadBoundaryLine(runtime, kit, config, toolCall, text, cut, current) : undefined;
  return [chain, boundary].filter((line): line is string => line !== undefined);
}

/**
 * PostToolUse on reads, edits, shell calls and web lookups: once a turn's run of single-step calls reaches
 * `loops.chainNudgeAt`, hands the model one line asking it to batch, priced in re-reads. On the lead's
 * tab it also hands the lead one line at its first edit outside its own files, its first test or build,
 * its first research and its `leadBoundary.searchNudgeAt`-th code search (lead-boundary.ts). A helper's calls
 * are skipped, since both count the main thread only. Outside a loaded team, with both
 * off or on any error it prints nothing. On a session's tab with the budget on it also meters the tab once its
 * transcript has grown `MID_TURN_METER_BYTES` past the stored cursor (T3298), printing nothing for that.
 */
export async function loopNudge(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  writeReply(runtime, 'tool-end', event === undefined ? undefined : await loopNudgeReplyOf(runtime, event));
  return EXIT.ok;
}

/** The loop-nudge hook's reply to this call, alone or in a `hook after` set: its lines, or none, on any error too. */
export async function loopNudgeReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const lines = await loopNudgeLines(event, runtime).catch((): readonly string[] => []);
  return lines.length === 0 ? undefined : { context: lines.join('\n') };
}
