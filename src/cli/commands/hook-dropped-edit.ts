import { KIT_NAME } from '../../core/home.ts';
import { droppedEditReason, droppedEditsOf, type SkillEditReading, type TranscriptThread } from '../../hooks/dropped-edit.ts';
import { blockReply } from '../../hooks/stop.ts';
import { TRANSCRIPT_TAIL_BYTES } from '../../names/title.ts';
import type { HookEvent } from '../../ports/host/index.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { skillOfIfTold, toolCallIfShaped, transcriptsIfKept } from '../host.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readHookInput, sessionTeam } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';

/**
 * How much of a helper's own transcript a SubagentStop reads: past the largest seen (15 MB), so a
 * helper's whole run is checked, not only its last calls. A session's turn is its transcript's tail.
 */
export const HELPER_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

/**
 * The instruction for an agent whose turn ends with a refused skill edit it never redid (dropped-edit.ts);
 * none on a stop this hook already blocked (so it asks once), without the transcript or when none was
 * dropped. `thread` picks the transcript the event names: the session's or the helper's own.
 */
export async function droppedEditReasonOf(runtime: CliRuntime, event: HookEvent, thread: TranscriptThread): Promise<string | undefined> {
  const transcript = thread === 'main' ? event.transcript : event.helper?.transcript;
  if (event.stopActive || transcript === undefined) {
    return undefined;
  }
  const host = skillEditReadingOf(runtime);
  if (host === undefined) {
    return undefined;
  }
  const bytes = thread === 'main' ? TRANSCRIPT_TAIL_BYTES : HELPER_TRANSCRIPT_BYTES;
  const text = await runtime.files.readTail(transcript, bytes);
  const dropped = text === undefined ? [] : droppedEditsOf(host, text, Buffer.byteLength(text, 'utf8') >= bytes, thread);
  return dropped.length === 0 ? undefined : droppedEditReason(dropped, KIT_NAME);
}

/**
 * What reads a turn's skill edits on the run's host; undefined on one that keeps no readable transcript, shapes no
 * tool call or tells no skill folder, where no edit can be told dropped.
 */
function skillEditReadingOf(runtime: CliRuntime): SkillEditReading | undefined {
  const reader = transcriptsIfKept(runtime);
  const toolCall = toolCallIfShaped(runtime);
  const skillOf = skillOfIfTold(runtime);
  return reader === undefined || toolCall === undefined || skillOf === undefined ? undefined : { reader, toolCall, skillOf };
}

/** The SubagentStop's reason for this event; none outside a team. */
async function helperReasonOf(runtime: CliRuntime, event: HookEvent): Promise<string | undefined> {
  return (await sessionTeam(event.cwd, runtime)).kind === 'team' ? droppedEditReasonOf(runtime, event, 'helper') : undefined;
}

/**
 * SubagentStop, when a helper is about to hand back: a skill edit of its run that Claude Code refused
 * and it never redid sends it back once, to read the file again and redo the change, or to say why it
 * dropped it; a helper's report otherwise reads as done while the change is lost. Outside a team, on
 * the stop it already blocked, for input that is not a hook payload or on any error, it prints nothing.
 */
export async function subagentStop(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const reason = event === undefined ? undefined : await helperReasonOf(runtime, event).catch((): string | undefined => undefined);
  writeReply(runtime, 'helper-stop', reason === undefined ? undefined : blockReply(reason));
  return EXIT.ok;
}
