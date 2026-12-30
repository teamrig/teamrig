import { stampOf } from "../core/stamp-read.js";
import { designSectionsMissing } from "../issues/design-sections.js";
import { isQuestion, mentionsOf } from "../sync/mentions.js";
import { branchTaskOf } from "../worktree/branch-task.js";
import { readOutput } from "./command-output.js";
import { openOutsideText, outsideText } from "./outside-text.js";
import { drawnLines, plainText } from "./unseen.js";
export function outsideReader(screen) {
    return (text, context) => {
        const raw = openOutsideText(text);
        return { ...screen(raw, context), stored: plainText(raw) };
    };
}
export function outputReader(screens) {
    return (output, form, context) => readOutput(openOutsideText(output), form, screens, context);
}
/** The line that tells a session of one finding in `part` of what it reads, the same wherever a text is shown. */
export function flagLine(part, { kind, says }) {
    return `FLAG ${part} ${kind}: ${says}`;
}
/**
 * The text on one line, for a row of a list: its line breaks, tabs and runs of spaces are one space each, so it adds no
 * row of its own, and what is not drawn stands as an escape. It is not screened: a list names no author to weigh it by.
 */
export function shownLine(text) {
    const [line = ''] = drawnLines(openOutsideText(text).replace(/[\t\n\r]+/gu, ' '));
    return line.replace(/\s+/gu, ' ').trim();
}
/**
 * The text as a register or a state file keeps it: the same words the reader gives as `stored`, for a caller that keeps
 * a text it does not show.
 */
export function storedText(text) {
    return plainText(openOutsideText(text));
}
/** Whether `pattern` is found in the text; a pattern with the `g` flag starts from the front each time. */
export function matchesText(text, pattern) {
    return openOutsideText(text).search(pattern) !== -1;
}
/** The required design sections the text lacks, by our own names for them. */
export function designSectionsMissingIn(text) {
    return designSectionsMissing(openOutsideText(text));
}
/**
 * Hands `write` the text with `addition`, a paragraph of ours, after it: only to write a text back where it was read,
 * never to show or keep it. The caller has the gate check the addition (post-gate.ts); the text itself was posted by its
 * author. What `write` answers is passed on.
 */
export function rewritten(text, addition, write) {
    return write(`${openOutsideText(text).trimEnd()}\n\n${addition}`.trimStart());
}
/** The task a branch name, read from a host, is named for (worktree/branch-task.ts `branchTaskOf`); undefined when it names none. */
export function branchTaskIn(branch) {
    return branchTaskOf(openOutsideText(branch));
}
/** Whether the text asks something (sync/mentions.ts `isQuestion`). */
export function asksQuestion(text) {
    return isQuestion(openOutsideText(text));
}
/** Who the text's stamp says wrote it (core/stamp.ts `stampOf`): a team it names always has the shape of a team's name. */
export function stampIn(text) {
    return stampOf(openOutsideText(text));
}
/** The logins of `ours` the text mentions, each once, in the order of its first mention. */
export function mentionsIn(text, ours) {
    return mentionsOf(openOutsideText(text), ours).map(({ login, excerpt }) => ({ login, excerpt: outsideText(excerpt) }));
}
