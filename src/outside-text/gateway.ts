import { stampOf, type StampRead } from '../core/stamp-read.ts';
import { designSectionsMissing } from '../issues/design-sections.ts';
import { isQuestion, mentionsOf } from '../sync/mentions.ts';
import type { OurLogins } from '../sync/trust.ts';
import { branchTaskOf } from '../worktree/branch-task.ts';
import { readOutput } from './command-output.ts';
import type { Flag, OutputForm, Screen, Screened, ScreenContext, Screens } from './flags.ts';
import { openOutsideText, outsideText, type OutsideText } from './outside-text.ts';
import { drawnLines, plainText } from './unseen.ts';
import { offersSomething, withheldLines } from './withheld.ts';

/**
 * The one place an outside text is opened, but for its hash (`hash.ts`). A caller that shows or keeps a text takes it
 * from the reader, screened; one that only has to know something about it asks, and gets an answer that holds no word
 * of it.
 */

/** An outside text as teamrig may use it. */
export interface OutsideRead {
  /** What a session is shown: what is not drawn stands as an escape, so nothing in it is unseen. */
  readonly lines: readonly string[];
  /** What a register keeps: the text as people read it on its page, what is not drawn made a space. */
  readonly stored: string;
  readonly flags: readonly Flag[];
}

export type OutsideReader = (text: OutsideText, context: ScreenContext) => OutsideRead;

export function outsideReader(screen: Screen): OutsideReader {
  return (text, context) => {
    const raw = openOutsideText(text);
    return { ...screen(raw, context), stored: plainText(raw) };
  };
}

/** Reads a held text for a session that judges it: its lines, without those that offer something (withheld.ts). */
export type WithheldReader = (text: OutsideText, context: ScreenContext) => readonly string[];

export function withheldReader(screen: Screen): WithheldReader {
  return (text, context) => {
    const raw = openOutsideText(text);
    const names = screen(raw, context).flags.flatMap((flag) => flag.names.map(openOutsideText));
    return withheldLines(raw, names, (part) => offersSomething(screen(part, context).flags));
  };
}

/** Reads what a command printed, in the form its call asked for. */
export type OutputReader = (output: OutsideText, form: OutputForm, context: ScreenContext) => Screened;

export function outputReader(screens: Screens): OutputReader {
  return (output, form, context) => readOutput(openOutsideText(output), form, screens, context);
}

/** The line that tells a session of one finding in `part` of what it reads, the same wherever a text is shown. */
export function flagLine(part: string, { kind, says }: Flag): string {
  return `FLAG ${part} ${kind}: ${says}`;
}

/**
 * The text on one line, for a row of a list: its line breaks, tabs and runs of spaces are one space each, so it adds no
 * row of its own, and what is not drawn stands as an escape. It is not screened: a list names no author to weigh it by.
 */
export function shownLine(text: OutsideText): string {
  const [line = ''] = drawnLines(openOutsideText(text).replace(/[\t\n\r]+/gu, ' '));
  return line.replace(/\s+/gu, ' ').trim();
}

/**
 * The text as a register or a state file keeps it: the same words the reader gives as `stored`, for a caller that keeps
 * a text it does not show.
 */
export function storedText(text: OutsideText): string {
  return plainText(openOutsideText(text));
}

/** Whether `pattern` is found in the text; a pattern with the `g` flag starts from the front each time. */
export function matchesText(text: OutsideText, pattern: RegExp): boolean {
  return openOutsideText(text).search(pattern) !== -1;
}

/** The required design sections the text lacks, by our own names for them. */
export function designSectionsMissingIn(text: OutsideText): readonly string[] {
  return designSectionsMissing(openOutsideText(text));
}

/**
 * Hands `write` the text with `addition`, a paragraph of ours, after it: only to write a text back where it was read,
 * never to show or keep it. The caller has the gate check the addition (post-gate.ts); the text itself was posted by its
 * author. What `write` answers is passed on.
 */
export function rewritten<T>(text: OutsideText, addition: string, write: (body: string) => T): T {
  return write(`${openOutsideText(text).trimEnd()}\n\n${addition}`.trimStart());
}

/** The task a branch name, read from a host, is named for (worktree/branch-task.ts `branchTaskOf`); undefined when it names none. */
export function branchTaskIn(branch: OutsideText): string | undefined {
  return branchTaskOf(openOutsideText(branch));
}

/** Whether the text asks something (sync/mentions.ts `isQuestion`). */
export function asksQuestion(text: OutsideText): boolean {
  return isQuestion(openOutsideText(text));
}

/** Who the text's stamp says wrote it (core/stamp.ts `stampOf`): a team it names always has the shape of a team's name. */
export function stampIn(text: OutsideText): StampRead {
  return stampOf(openOutsideText(text));
}

/** One of our users a text mentions: the login lowercased, and the words around its first mention, held in turn. */
export interface OutsideMention {
  readonly login: string;
  readonly excerpt: OutsideText;
}

/** The logins of `ours` the text mentions, each once, in the order of its first mention. */
export function mentionsIn(text: OutsideText, ours: OurLogins): readonly OutsideMention[] {
  return mentionsOf(openOutsideText(text), ours).map(({ login, excerpt }) => ({ login, excerpt: outsideText(excerpt) }));
}
