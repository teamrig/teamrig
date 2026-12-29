import type { OutputForm, Screened, ScreenContext, Screens } from './flags.ts';
import { drawnLine, unseenWritten } from './unseen.ts';
import { linesOf } from './visible-code.ts';

/**
 * How the output of a command that prints outside text (`teamrig gh`) is read. Unlike an issue's text it is not
 * Markdown on a page: a tab parts its columns, a program colours it, and a script may parse it as JSON.
 */

/** A well-formed colour or style code, its numbers caught; the form with colons is not one of them, so it is flagged. */
const COLOUR_CODE = /\u001b\[([\d;]*)m/gu;

/** The style number that hides the words after it. */
const CONCEAL = 8;
/** The numbers a colour follows: of the letters, of what is behind them, of the line under them. */
const COLOUR_STARTS: ReadonlySet<number> = new Set([38, 48, 58]);
/** How many numbers a colour takes, its form's own number counted: `5;n` from the palette, `2;r;g;b` in full. */
const COLOUR_LENGTHS: ReadonlyMap<number, number> = new Map([
  [5, 2],
  [2, 4],
]);

/** Whether a colour code's `numbers` hide the words after it; an 8 that is part of a colour does not. */
function conceals(numbers: readonly number[]): boolean {
  let at = 0;
  while (at < numbers.length) {
    const number = numbers[at] ?? 0;
    if (number === CONCEAL) {
      return true;
    }
    const length = COLOUR_STARTS.has(number) ? (COLOUR_LENGTHS.get(numbers[at + 1] ?? 0) ?? 0) : 0;
    at += 1 + (at + length < numbers.length ? length : 0);
  }
  return false;
}

/**
 * The byte order mark a program writes where a file or a step's output starts: at the start of a line, after the one
 * mark that opens a line of a diff, or after a tab, where a job log puts what the step wrote.
 */
const LEADING_BYTE_ORDER_MARK = /(?<=^[-+ ]?|\t)\ufeff/gmu;

/** `raw` without what programs write in honest output, so the screen flags only what is left. */
function withoutProgramMarks(raw: string): string {
  return raw
    .replace(COLOUR_CODE, (code: string, numbers: string) => (conceals(numbers.split(';').map(Number)) ? code : ''))
    .replace(LEADING_BYTE_ORDER_MARK, '');
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Whether `raw` is one JSON value, or one on each line that is not blank. */
function parses(raw: string): boolean {
  return isJson(raw) || linesOf(raw).every((line) => line.trim() === '' || isJson(line));
}

/** The JSON escape of `mark`: one for each of its UTF-16 units, as JSON has no other for a character past the first plane. */
function jsonEscape(mark: string): string {
  return Array.from({ length: mark.length }, (_, unit) => `\\u${mark.charCodeAt(unit).toString(16).padStart(4, '0')}`).join('');
}

/** `raw` as lines, without the empty one its last line break leaves. */
function printedLines(raw: string): readonly string[] {
  const lines = linesOf(raw);
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
}

/** `line` with what is not drawn as its escape, its tabs kept: they part the columns a script cuts it at. */
function drawnColumns(line: string): string {
  return line.split('\t').map(drawnLine).join('\t');
}

/**
 * A command's output as a session may read it. Output of the `json` form that parses keeps every value a parser reads
 * from it: what is not drawn stands as its JSON escape, and it gets no flags, as a flag on data helps no parser. All
 * other output is screened as an outsider's, by the screen of its form (JSON that does not parse is text), but for the
 * colour codes and byte order marks programs write: those are escaped like the rest and raise no flag.
 */
export function readOutput(raw: string, form: OutputForm, screens: Screens, context: ScreenContext): Screened {
  if (form === 'json' && parses(raw)) {
    // Valid JSON holds no unseen character after a backslash, nor a control inside a string, so each is replaced in place.
    return { lines: printedLines(raw).map((line) => unseenWritten(line, (mark) => (mark === '\t' ? mark : jsonEscape(mark)))), flags: [] };
  }
  const screen = screens[form === 'json' ? 'text' : form];
  return { lines: printedLines(raw).map(drawnColumns), flags: screen(withoutProgramMarks(raw), context).flags };
}
