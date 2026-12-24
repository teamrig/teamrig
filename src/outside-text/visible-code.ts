/** What a line that stood in a code block reads as once set aside: a word, so a comment around it never looks empty. */
const CODE_LINE = 'code';

/** A fence at the very start of its line; a backtick fence holds no further backtick on that line. */
const FENCE_OPEN = /^(?:(`{3,})[^`]*|(~{3,}).*)$/u;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;

/** An HTML block a blank line does not end (`<pre>`, `<script>`, `<?`, `<!DOCTYPE`, `<![CDATA[`): a fence in it is text. */
const RAW_BLOCK = /^ {0,3}<(?:(?:pre|script|style|textarea)(?=[\s>]|$)|\?|![a-z[])/iu;
const COMMENT_BLOCK = /^ {0,3}<!--/u;
const HTML_BLOCK = /^ {0,3}</u;

/** Where the reader stands between two lines: in plain Markdown, or in a block whose lines are no code. */
type Place = 'markdown' | 'comment' | 'html' | 'raw';

function placeAfter(line: string, place: Place): Place {
  switch (place) {
    case 'raw':
      return 'raw';
    case 'comment':
      return line.includes('-->') ? 'markdown' : 'comment';
    case 'html':
      return line.trim() === '' ? 'markdown' : 'html';
    case 'markdown':
      if (COMMENT_BLOCK.test(line)) {
        return line.includes('-->') ? 'markdown' : 'comment';
      }
      if (RAW_BLOCK.test(line)) {
        return 'raw';
      }
      return HTML_BLOCK.test(line) ? 'html' : 'markdown';
  }
}

/** Whether `line` closes a block the fence `open` started: the same mark, at least as long. */
function closes(line: string, open: string): boolean {
  const mark = FENCE_CLOSE.exec(line)?.[1];
  return mark !== undefined && mark.startsWith(open);
}

/** `text` as its lines, whichever line break it uses; Markdown ends a line at a lone carriage return too. */
export function linesOf(text: string): readonly string[] {
  return text.split(/\r\n|\n|\r/u);
}

/** One line of Markdown text, and whether it stands in a fenced code block (the fence's own lines do). */
export interface PageLine {
  readonly text: string;
  readonly code: boolean;
}

/**
 * The lines of Markdown `text`, each told as code or not. Only a fence no reader could take for anything else counts:
 * one at the start of its line, outside every HTML block. A fence that is indented (a list item may end before it does) or
 * stands after `<pre>` and its like is no code here, nor is inline code: a false flag there costs a look, a missed one
 * hides text.
 */
export function pageLines(text: string): readonly PageLine[] {
  let place: Place = 'markdown';
  let fence: string | undefined;
  return linesOf(text).map((line) => {
    if (fence !== undefined) {
      fence = closes(line, fence) ? undefined : fence;
      return { text: line, code: true };
    }
    const open = place === 'markdown' ? FENCE_OPEN.exec(line) : null;
    if (open !== null) {
      fence = open[1] ?? open[2];
      return { text: line, code: true };
    }
    place = placeAfter(line, place);
    return { text: line, code: false };
  });
}

/**
 * Markdown `text` with each line of a fenced code block replaced by a plain word: markup quoted in such a block is
 * drawn as it is written, so it hides nothing.
 */
export function withoutCodeBlocks(text: string): string {
  return pageLines(text)
    .map((line) => (line.code ? CODE_LINE : line.text))
    .join('\n');
}
