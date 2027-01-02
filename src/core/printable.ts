/**
 * The characters a terminal may act on, draw out of order or not draw at all: the controls (C0, DEL and C1; ESC and
 * CSI start escape sequences), every format character (the bidi marks ALM, LRM, RLM, the embeddings, overrides and
 * isolates, around which a line is drawn in another order; the zero-width space, joiners and word joiner, the byte
 * order mark, the soft hyphen and the tag characters, which draw as nothing), and the line and paragraph separators.
 * Each can make a line read as something it does not hold, or hide text a reader passes on.
 */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** The short escapes a reader knows; every other control prints as `\xNN`, a format character as `\uNNNN`. */
const NAMED = new Map<string, string>([
  ['\n', '\\n'],
  ['\r', '\\r'],
  ['\t', '\\t'],
]);

/** Hex digits in a `\xNN` escape, and in a `\uNNNN` one. */
const HEX_WIDTH = 2;
const UNICODE_HEX_WIDTH = 4;

/** The last code point a `\xNN` escape writes, and the last a `\uNNNN` one does; past it, `\u{NNNNN}`. */
const LAST_BYTE = 0xff;
const LAST_BMP = 0xffff;

function escapeOf(mark: string): string {
  const named = NAMED.get(mark);
  if (named !== undefined) {
    return named;
  }
  // The pattern's `u` flag matches a whole code point: an astral one (a tag character) is two UTF-16 units, read as one.
  const code = mark.codePointAt(0) ?? 0;
  const hex = code.toString(16);
  if (code <= LAST_BYTE) {
    return `\\x${hex.padStart(HEX_WIDTH, '0')}`;
  }
  return code <= LAST_BMP ? `\\u${hex.padStart(UNICODE_HEX_WIDTH, '0')}` : `\\u{${hex}}`;
}

/**
 * `text` with every control and format character written as an escape (`\n`, `\t`, `\x1b`, `\u202e`, `\u200b`,
 * `\u{e0041}`), so text from outside, such as a file name an outside pull request chose, prints on the one line it was
 * given, in the order it was given, with nothing in it unseen: it cannot add lines of its own to output a session
 * reads, send escape sequences to the terminal, reorder what is drawn around it, nor carry text a reader cannot see.
 * Other text is left as it is.
 */
export function printable(text: string): string {
  return unprintableWritten(text, escapeOf);
}

/** `text` with every character `printable` would escape written by `write` instead, for a reader with escapes of its own. */
export function unprintableWritten(text: string, write: (mark: string) => string): string {
  return text.replace(UNPRINTABLE, (mark) => write(mark));
}

/** Text from outside on one plain line: control and format characters (escapes, bidi overrides) become spaces. */
export function plainLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * A zero-width non-joiner (U+200C) or joiner (U+200D) standing alone between two characters it joins or keeps apart:
 * after a letter, a mark (a virama, a vowel sign, the emoji presentation selector) or an emoji or its skin tone, and
 * before a letter or an emoji. Persian writes ZWNJ inside words (`می\u200cخواهم`),
 * Hindi and the other Indic scripts a joiner after a virama (`क्\u200dष`), and an emoji sequence ZWJ
 * between its emoji (`\u{1f469}\u200d\u{1f4bb}`). One there shapes the letters around it and carries no text of its
 * own; a run of them, one at an edge or one beside a space or another format character does not, so those stay
 * refused. Written as escapes, like every invisible character in source, so the source shows what it holds.
 */
const JOINER_IN_TEXT =
  /(?<=[\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d](?=[\p{L}\p{Extended_Pictographic}])/gu;

/**
 * Whether `text`, written by the team itself (a rule, a meeting line, a case record), holds a control or format
 * character that `printable` would escape, besides a joiner its script or emoji needs (`JOINER_IN_TEXT`). Text from
 * outside goes through `printable`, which escapes every one of them.
 */
export function hasUnprintable(text: string): boolean {
  const unjoined = text.replace(JOINER_IN_TEXT, '');
  return printable(unjoined) !== unjoined;
}

/**
 * Every character `printable` escapes, and those that draw as nothing though Unicode calls them neither control nor
 * format: the variation selectors, which can carry hidden data, the combining grapheme joiner, the Hangul fillers and
 * the blank Braille pattern. Apart from UNPRINTABLE, as `hasUnprintable` refuses by that one and an emoji's
 * presentation selector is no reason to refuse a team rule.
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/gu;

/** `text` with every character a reader cannot see, or that draws the line in another order, written as an escape. */
export function withUnseenShown(text: string): string {
  return text.replace(UNSEEN, escapeOf);
}

/**
 * How often `text` holds each character `withUnseenShown` escapes, by its escape. A text can hold a literal backslash
 * escape that looks the same, so only this count tells a reader which ones are real.
 */
export function unseenCounts(text: string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const [mark] of text.matchAll(UNSEEN)) {
    const shown = escapeOf(mark);
    counts.set(shown, (counts.get(shown) ?? 0) + 1);
  }
  return counts;
}
