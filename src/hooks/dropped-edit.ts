import { transcriptLineOf } from '../budget/line.ts';
import type { ToolCallShape, TranscriptReader } from '../ports/host/index.ts';

/**
 * A skill edit the host refused and the turn never redid. Skills are plain files that every session
 * of a team edits (a trap it hit, a date it verified), outside any branch or review, so when two edit one
 * at once the host refuses the later edit (the file changed since it was read, or its anchor text is
 * gone). That refusal is correct; the loss comes after it, when the agent ends its turn as if the edit
 * landed. These read the turn from its transcript, so the turn's end can send the agent back.
 */
export interface DroppedEdit {
  /** The skill's folder name. */
  readonly skill: string;
  /** The file as the tool named it. */
  readonly path: string;
  /** The refusal's first line, without Claude Code's error tags. */
  readonly error: string;
}

/** Whose calls a transcript's turn counts: the session's main thread, or a helper's (its own file is all sidechain). */
export type TranscriptThread = 'main' | 'helper';

/**
 * What reads a turn's skill edits, all from the host: its transcript reader, the shape that names the files a call
 * edits (a shell edit is left out: a failed shell call is seldom a lost edit) and the skill a file is in.
 */
export interface SkillEditReading {
  readonly reader: TranscriptReader;
  readonly toolCall: ToolCallShape;
  readonly skillOf: (path: string) => string | undefined;
}

/** A skill file a call edits. */
interface SkillFileEdit {
  readonly skill: string;
  readonly path: string;
}

/** The longest refusal kept, in characters: its first line says why. */
const ERROR_CHARS = 160;

/** One key per file however the tool spelled its path: slashes and letter case vary on Windows. */
function fileKey(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase();
}

function errorLine(text: string): string {
  const line = text.replaceAll(/<\/?tool_use_error>/g, '').trim().split('\n')[0] ?? '';
  return line.length > ERROR_CHARS ? `${line.slice(0, ERROR_CHARS - 3)}...` : line;
}

/** The skill files among those a call edits, in the call's order. */
function skillFilesOf(edits: readonly string[], skillOf: SkillEditReading['skillOf']): SkillFileEdit[] {
  return edits.flatMap((path) => {
    const skill = skillOf(path);
    return skill === undefined ? [] : [{ skill, path }];
  });
}

/**
 * The skill edits the current turn had refused and never redid, from transcript text (`cut`: a tail that
 * may start mid-line, so its first line is skipped). A later edit of the same file that went through
 * counts as redone; a refused call that edits several skill files (a patch) drops each. A prompt starts a new
 * turn, but a compaction's summary does not: the turn goes on, with the refusal now out of the agent's context.
 * A tail without any error result is not parsed at all.
 */
export function droppedEditsOf(host: SkillEditReading, text: string, cut: boolean, thread: TranscriptThread): DroppedEdit[] {
  if (!text.includes('"is_error":true')) {
    return [];
  }
  const edits = new Map<string, readonly SkillFileEdit[]>();
  const dropped = new Map<string, DroppedEdit>();
  const lines = text.split('\n');
  for (const raw of cut ? lines.slice(1) : lines) {
    const line = transcriptLineOf(host.reader, raw, host.toolCall);
    if (line?.kind === 'prompt' && line.trigger !== 'continuation') {
      edits.clear();
      dropped.clear();
    } else if (line?.kind === 'call' && line.mainThread === (thread === 'main')) {
      for (const tool of line.tools) {
        const files = skillFilesOf(tool.edits ?? [], host.skillOf);
        if (files.length > 0) {
          edits.set(tool.id, files);
        }
      }
    } else if (line?.kind === 'results') {
      for (const result of line.results) {
        for (const { skill, path } of edits.get(result.id) ?? []) {
          if (result.isError) {
            dropped.set(fileKey(path), { skill, path, error: errorLine(result.text) });
          } else {
            dropped.delete(fileKey(path));
          }
        }
      }
    }
  }
  return [...dropped.values()];
}

/** The instruction that sends the agent back to its dropped skill edits; `command` is the kit's name. */
export function droppedEditReason(dropped: readonly DroppedEdit[], command: string): string {
  const each = dropped.map((edit) => `${edit.skill} (${edit.path}: ${edit.error})`).join('; ');
  const what = dropped.length === 1 ? 'a skill edit was refused and never redone, so the file lacks it' : `${dropped.length} skill edits were refused and never redone, so the files lack them`;
  return (
    `${command}: ${what}: ${each}. Another session may have changed the file since you read it:` +
    ' read it again and redo the change on its current text, or say why you dropped it.'
  );
}
