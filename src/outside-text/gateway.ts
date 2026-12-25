import { textHash } from '../core/text-hash.ts';
import { designSectionsMissing } from '../issues/design-sections.ts';
import { mentionsOf } from '../sync/mentions.ts';
import type { OurLogins } from '../sync/trust.ts';
import { isOutsideText, openOutsideText, outsideText, type OutsideText } from './outside-text.ts';
import type { Flag, ScreenContext, textScreen } from './screen.ts';
import { drawnLines, plainText } from './unseen.ts';

/**
 * The one place an outside text is opened. A caller that shows or keeps a text takes it from the reader, screened; one
 * that only has to know something about it asks, and gets an answer that holds no word of it.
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

export function outsideReader(screen: ReturnType<typeof textScreen>): OutsideReader {
  return (text, context) => {
    const raw = openOutsideText(text);
    return { ...screen(raw, context), stored: plainText(raw) };
  };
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
 * The text's own lines, what is not drawn in each as an escape. It is not screened: for a read that does not know the
 * author yet; one that does takes the lines from the reader.
 */
export function shownLines(text: OutsideText): readonly string[] {
  return drawnLines(openOutsideText(text));
}

/**
 * The text as a register or a state file keeps it: the same words the reader gives as `stored`, for a caller that keeps
 * a text it does not show.
 */
export function storedText(text: OutsideText): string {
  return plainText(openOutsideText(text));
}

/** Whether `text` is, character for character, `other`: another outside text, or a string of our own such as a label's name. */
export function sameText(text: OutsideText, other: OutsideText | string): boolean {
  return openOutsideText(text) === (isOutsideText(other) ? openOutsideText(other) : other);
}

/** The text's hash, by which a later read tells an edit apart. */
export function hashOf(text: OutsideText): string {
  return textHash(openOutsideText(text));
}

export function lengthOf(text: OutsideText): number {
  return openOutsideText(text).length;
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
 * never to show or keep it. What `write` answers is passed on. (stopgap T7902: the one check of every post takes this over.)
 */
export function rewritten<T>(text: OutsideText, addition: string, write: (body: string) => T): T {
  return write(`${openOutsideText(text).trimEnd()}\n\n${addition}`.trimStart());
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
