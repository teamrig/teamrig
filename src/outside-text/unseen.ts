import { hasUnprintable, printable, unprintableWritten } from '../core/printable.ts';
import { linesOf, withoutCodeBlocks } from './visible-code.ts';

/**
 * The flags of England, Scotland and Wales: the only emoji written with tag characters, which draw as nothing anywhere
 * else and so can spell out a hidden sentence.
 */
const TAG_FLAGS = /\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}/gu;

/** A variation selector, the ones a script keeps for itself too. */
const SELECTOR = '[\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}\\u180b-\\u180d\\u180f]';
/** Each kind of character Unicode lists variants for, with the selectors it takes. */
const DRAWN_VARIANTS = [
  // An emoji in colour or as text; a digit is one only in a keycap.
  '(?<=(?![0-9#*])\\p{Emoji})[\\ufe0e\\ufe0f]',
  '(?<=[0-9#*])\\ufe0f(?=\\u20e3)',
  '(?<=\\p{Script=Han})[\\ufe00-\\ufe02\\u{e0100}-\\u{e01ef}]',
  // The punctuation of Chinese and Japanese, set in a corner or in the middle.
  '(?<=[\\u3001\\u3002\\uff01\\uff0c\\uff0e\\uff1a\\uff1b\\uff1f])[\\ufe00\\ufe01]',
  // Mathematical operators.
  '(?<=[\\u2200-\\u22ff\\u2a00-\\u2aff])\\ufe00',
  '(?<=[\\p{Script=Myanmar}\\p{Script=Phags_Pa}\\p{Script=Manichaean}])\\ufe00',
  '(?<=\\p{Script=Egyptian_Hieroglyphs})[\\ufe00-\\ufe06]',
  '(?<=\\p{Script=Mong})[\\u180b-\\u180d\\u180f]',
];

/**
 * Characters that draw as nothing without being format characters, so `printable` leaves them (variation selectors,
 * Hangul fillers, the grapheme joiner): two or more in a row, or a variation selector after a character that has no
 * variants. One that picks how the character before it is drawn stays.
 */
const UNDRAWN = new RegExp(`(?:(?!\\p{Cf})\\p{Default_Ignorable_Code_Point}){2,}|(?!${DRAWN_VARIANTS.join('|')})${SELECTOR}`, 'gu');

/** Whether `text` holds a character that is not drawn or reorders what is, besides line breaks, tabs and what its script or emoji needs. */
export function hasUnseenCharacters(text: string): boolean {
  const drawn = text.replace(TAG_FLAGS, '').replace(/[\t\n\r]/gu, ' ');
  return hasUnprintable(drawn) || drawn.search(UNDRAWN) !== -1;
}

function escapeEach(run: string): string {
  return [...run].map((mark) => `\\u{${(mark.codePointAt(0) ?? 0).toString(16)}}`).join('');
}

/** One line of outside text as a session may read it: every character that is not drawn, or reorders what is, written as its escape. */
export function drawnLine(line: string): string {
  return printable(line).replace(UNDRAWN, escapeEach);
}

/** Outside `text` as lines a session may read, each drawn by `drawnLine`. */
export function drawnLines(text: string): readonly string[] {
  return linesOf(text).map(drawnLine);
}

/** `line` with every character `drawnLine` would escape written by `write` instead, one at a time. */
export function unseenWritten(line: string, write: (mark: string) => string): string {
  return unprintableWritten(line, write).replace(UNDRAWN, (run) => [...run].map(write).join(''));
}

/**
 * Outside `text` as a record keeps it: its lines ended one way, and every other character that is not drawn, or reorders
 * what is, made a space.
 */
export function plainText(text: string): string {
  return linesOf(text)
    .map((line) => line.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(UNDRAWN, ' '))
    .join('\n');
}

/** A comment's words with its white space evened out, so a template's own comment is known however it was wrapped. */
export function commentWords(comment: string): string {
  return comment.replace(/\s+/gu, ' ').trim();
}

const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
/** `<!-->` closes itself, so the close is looked for from the opening's own dashes. */
const COMMENT_DASHES = 2;

/** The words of each HTML comment in `text`, in order; one never closed runs to the end, as a browser reads it. */
export function commentsIn(text: string): readonly string[] {
  const found: string[] = [];
  let open = text.indexOf(COMMENT_OPEN);
  while (open !== -1) {
    const close = text.indexOf(COMMENT_CLOSE, open + COMMENT_DASHES);
    const end = close === -1 ? text.length : close;
    found.push(commentWords(text.slice(open + COMMENT_OPEN.length, Math.max(end, open + COMMENT_OPEN.length))));
    open = close === -1 ? -1 : text.indexOf(COMMENT_OPEN, close + COMMENT_CLOSE.length);
  }
  return found.filter((words) => words !== '');
}

/** A link definition that links nowhere and holds only a title (`[//]: # (words)`): Markdown draws nothing for it. */
const EMPTY_LINK_NOTE = /^ {0,3}\[[^\]\n]{1,200}\]:[ \t]*(?:#|<#?>)[ \t]+["'(]/mu;

const STYLE = /\bstyle\s*=/iu;
/** Style declarations that leave text undrawn: not shown, clear, of no size, or white, the page's own colour for most readers. */
const UNDRAWN_STYLE =
  /\b(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?!\.?\d*[1-9])|font-size\s*:\s*0(?!\.?\d*[1-9])|color\s*:\s*(?:white|transparent|#f{3,8})\b)/iu;
const HIDDEN_ATTRIBUTE = /<[a-z][\w-]*(?:\s[^<>]{0,500})?\shidden(?=[\s=>/])/iu;
const UNDRAWN_FONT = /<font\b[^<>]{0,500}\b(?:color\s*=\s*["']?(?:white|#f{3,6})\b|size\s*=\s*["']?0)/iu;
/** Math markup drawn white, clear or as blank space. */
const UNDRAWN_MATH = /\\(?:text)?color\s*\{\s*(?:white|transparent|#?f{3,6})\s*\}|\\[hv]?phantom\s*\{/iu;

function hasUndrawnMarkup(text: string): boolean {
  return (STYLE.test(text) && UNDRAWN_STYLE.test(text)) || [HIDDEN_ATTRIBUTE, UNDRAWN_FONT, UNDRAWN_MATH].some((pattern) => pattern.test(text));
}

/**
 * What a person reading Markdown `text` on its page would not see, each as a short phrase: characters that draw as
 * nothing, comments other than `ownComments` (the words of the repository's own template comments), notes kept in a
 * link definition, and markup that leaves its text undrawn.
 */
export function unseenIn(text: string, ownComments: ReadonlySet<string>): readonly string[] {
  const page = withoutCodeBlocks(text);
  const comments = commentsIn(page).filter((words) => !ownComments.has(words));
  return [
    ...(hasUnseenCharacters(text) ? ['characters that are not drawn'] : []),
    ...(comments.length === 0 ? [] : [`${comments.length} HTML comment${comments.length === 1 ? '' : 's'}`]),
    ...(EMPTY_LINK_NOTE.test(page) ? ['a note in a link definition'] : []),
    ...(hasUndrawnMarkup(page) ? ['markup that leaves text undrawn'] : []),
  ];
}
