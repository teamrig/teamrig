// The overlay's box (docs/design/overlay.md, T6118): the bytes that draw the task view as a framed box over the right
// of the person's screen, and nothing else of it. The text comes from the register, which outside pull requests and
// issues write into, so every line goes through printable() first: it cannot send the terminal an escape sequence.
import { printable } from '../core/printable.ts';
import type { PtySize } from './pty.ts';
import type { TaskViewSection } from './task-view.ts';

/** The widest the box draws, in cells; a narrower terminal gets half its width, and one narrower still all of it. */
export const BOX_MAX_COLS = 60;
/** The narrowest box worth drawing: below it the terminal gets all its width. */
export const BOX_MIN_COLS = 30;
/** The fewest rows and cells a box needs: a frame around one line of at least a few characters. */
const SMALLEST: PtySize = { cols: 8, rows: 3 };

const ESC = '\u001b';
/** Saves the cursor (DECSC), so the box leaves it where the AI CLI put it. */
const SAVE_CURSOR = `${ESC}7`;
const RESTORE_CURSOR = `${ESC}8`;
const PLAIN = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const NOT_BOLD = `${ESC}[22m`;
const INVERSE = `${ESC}[7m`;
const NOT_INVERSE = `${ESC}[27m`;

/**
 * What the box shows: a title in its top edge, the version band first inside it and a notice under it when there is
 * one, then the sections, and a footer in its bottom edge.
 */
export interface BoxContent {
  readonly title: string;
  readonly band?: string;
  readonly sections: readonly TaskViewSection[];
  readonly notice?: string;
  readonly footer: string;
}

/** The box's width in cells on a terminal `cols` wide. */
export function boxWidth(cols: number): number {
  return cols < BOX_MIN_COLS ? cols : Math.min(BOX_MAX_COLS, Math.max(BOX_MIN_COLS, Math.floor(cols / 2)));
}

/** The code points a terminal draws two cells wide: the East Asian wide and full-width blocks and the emoji planes. */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1faff],
  [0x20000, 0x3fffd],
];

/** The combining marks, drawn over the character before them. */
const COMBINING = /\p{M}/u;

/** How many cells a terminal draws `char` (one code point) in. */
export function cellsOf(char: string): number {
  if (COMBINING.test(char)) {
    return 0;
  }
  const code = char.codePointAt(0) ?? 0;
  return WIDE.some(([first, last]) => code >= first && code <= last) ? 2 : 1;
}

/** `text` in exactly `cells` cells: cut with `…` when it is longer, padded with spaces when it is shorter. */
export function fitCells(text: string, cells: number): string {
  const total = textCells(text);
  if (total <= cells) {
    return text + ' '.repeat(cells - total);
  }
  let kept = '';
  let used = 0;
  for (const char of text) {
    const width = cellsOf(char);
    if (used + width > cells - 1) {
      break;
    }
    kept += char;
    used += width;
  }
  return `${kept}…${' '.repeat(cells - 1 - used)}`;
}

/** A line of the box's inside: the band, which draws inverse, a heading, which draws bold, or a row. */
interface BodyLine {
  readonly text: string;
  readonly look: 'band' | 'heading' | 'row';
}

const LOOKS: Readonly<Record<BodyLine['look'], readonly [string, string]>> = {
  band: [INVERSE, NOT_INVERSE],
  heading: [BOLD, NOT_BOLD],
  row: ['', ''],
};

/** The band, the notice, then each section's heading and its rows (`none` for an empty one), every text made printable. */
function bodyOf(content: BoxContent): BodyLine[] {
  const band: BodyLine[] = content.band === undefined ? [] : [{ text: printable(content.band), look: 'band' }];
  const notice: BodyLine[] = content.notice === undefined ? [] : [{ text: printable(content.notice), look: 'row' }];
  const sections = content.sections.flatMap(({ heading, rows }) => [
    { text: `${printable(heading)} (${rows.length})`, look: 'heading' } satisfies BodyLine,
    ...(rows.length === 0 ? ['none'] : rows).map((row): BodyLine => ({ text: `  ${printable(row)}`, look: 'row' })),
  ]);
  return [...band, ...notice, ...sections];
}

/** At most `room` lines: past it, the last one says how many more there are. */
function keptLines(lines: readonly BodyLine[], room: number): BodyLine[] {
  if (lines.length <= room) {
    return [...lines];
  }
  return [...lines.slice(0, room - 1), { text: `  +${lines.length - room + 1} more`, look: 'row' }];
}

/** The cells a terminal draws `text` in. */
function textCells(text: string): number {
  return [...text].reduce((sum, char) => sum + cellsOf(char), 0);
}

/** The cells of an edge's label around its text: `─ ` before it and a space after it. */
const LABEL_FRAME = 3;

/** An edge of the box, `width` cells: `┌─ title ───┐`, the text cut to fit. */
function edgeOf(left: string, text: string, right: string, width: number): string {
  const inside = width - 2;
  const shown = printable(text);
  const cells = Math.min(textCells(shown), inside - LABEL_FRAME);
  if (shown === '' || cells <= 0) {
    return `${left}${'─'.repeat(inside)}${right}`;
  }
  return `${left}─ ${fitCells(shown, cells)} ${'─'.repeat(inside - LABEL_FRAME - cells)}${right}`;
}

/**
 * The bytes that draw `content` as a box at the top right of a screen of `size`, the cursor saved before and put back
 * after, so the AI CLI's cursor stays where it was; nothing on a screen too small for a box.
 */
export function drawBox(content: BoxContent, size: PtySize): string {
  const width = boxWidth(size.cols);
  if (width < SMALLEST.cols || size.rows < SMALLEST.rows) {
    return '';
  }
  const inner = width - 4;
  const column = size.cols - width + 1;
  const body = keptLines(bodyOf(content), size.rows - 2).map(({ text, look }) => {
    const [on, off] = LOOKS[look];
    return `│ ${on}${fitCells(text, inner)}${off} │`;
  });
  const lines = [edgeOf('┌', content.title, '┐', width), ...body, edgeOf('└', content.footer, '┘', width)];
  const drawn = lines.map((line, index) => `${ESC}[${index + 1};${column}H${PLAIN}${line}`).join('');
  return `${SAVE_CURSOR}${drawn}${PLAIN}${RESTORE_CURSOR}`;
}
