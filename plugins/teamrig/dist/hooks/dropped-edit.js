import { transcriptLineOf } from "../budget/line.js";
/** The longest refusal kept, in characters: its first line says why. */
const ERROR_CHARS = 160;
/** One key per file however the tool spelled its path: slashes and letter case vary on Windows. */
function fileKey(path) {
    return path.replaceAll('\\', '/').toLowerCase();
}
function errorLine(text) {
    const line = text.replaceAll(/<\/?tool_use_error>/g, '').trim().split('\n')[0] ?? '';
    return line.length > ERROR_CHARS ? `${line.slice(0, ERROR_CHARS - 3)}...` : line;
}
/** The skill files among those a call edits, in the call's order. */
function skillFilesOf(edits, skillOf) {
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
export function droppedEditsOf(host, text, cut, thread) {
    if (!text.includes('"is_error":true')) {
        return [];
    }
    const edits = new Map();
    const dropped = new Map();
    const lines = text.split('\n');
    for (const raw of cut ? lines.slice(1) : lines) {
        const line = transcriptLineOf(host.reader, raw, host.toolCall);
        if (line?.kind === 'prompt' && line.trigger !== 'continuation') {
            edits.clear();
            dropped.clear();
        }
        else if (line?.kind === 'call' && line.mainThread === (thread === 'main')) {
            for (const tool of line.tools) {
                const files = skillFilesOf(tool.edits ?? [], host.skillOf);
                if (files.length > 0) {
                    edits.set(tool.id, files);
                }
            }
        }
        else if (line?.kind === 'results') {
            for (const result of line.results) {
                for (const { skill, path } of edits.get(result.id) ?? []) {
                    if (result.isError) {
                        dropped.set(fileKey(path), { skill, path, error: errorLine(result.text) });
                    }
                    else {
                        dropped.delete(fileKey(path));
                    }
                }
            }
        }
    }
    return [...dropped.values()];
}
/** The instruction that sends the agent back to its dropped skill edits; `command` is the kit's name. */
export function droppedEditReason(dropped, command) {
    const each = dropped.map((edit) => `${edit.skill} (${edit.path}: ${edit.error})`).join('; ');
    const what = dropped.length === 1 ? 'a skill edit was refused and never redone, so the file lacks it' : `${dropped.length} skill edits were refused and never redone, so the files lack them`;
    return (`${command}: ${what}: ${each}. Another session may have changed the file since you read it:` +
        ' read it again and redo the change on its current text, or say why you dropped it.');
}
