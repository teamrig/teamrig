import type { ChatBody, ChatMark } from '../../../plugin-api/index.ts';

/**
 * Splits a body past the app's length into parts, by the rule on `ChatBody`: at a blank line, else before a list item,
 * else after a line, else after a space, else a hard cut that parts no surrogate pair. White space at a cut stays with
 * the part before it, so the parts joined are the body's text; a part of white space alone is left out, as there is
 * nothing in it to read. A mark over a cut goes on both sides.
 */

export interface SplitLimits {
  /** The longest part, in UTF-16 code units. */
  readonly length: number;
  /** The most marks one part carries, list items not counted: they become no formatting. */
  readonly marks: number;
}

/** Where the part from `from` must end at the latest: the length limit, or the first mark past the most a part carries. */
function latestEnd(body: ChatBody, from: number, limits: SplitLimits): number {
  const starts = body.marks
    .filter((mark) => mark.kind !== 'list' && mark.end > from)
    .map((mark) => mark.start)
    .sort((a, b) => a - b);
  const extra = starts[limits.marks];
  const end = Math.min(from + limits.length, body.text.length);
  return extra === undefined || extra <= from ? end : Math.min(end, extra);
}

/** The end of the last `gap` that lies whole in `text` between `from` and `end`; undefined when none does. */
function afterLast(text: string, gap: string, from: number, end: number): number | undefined {
  const at = text.lastIndexOf(gap, end - gap.length);
  return at < from ? undefined : at + gap.length;
}

function partsPair(text: string, at: number): boolean {
  return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1));
}

function cutAt(body: ChatBody, from: number, limits: SplitLimits): number {
  const { text, marks } = body;
  const end = latestEnd(body, from, limits);
  if (end === text.length) {
    return end;
  }
  const items = marks.filter((mark) => mark.kind === 'list' && mark.start > from && mark.start <= end).map((mark) => mark.start);
  const hard = partsPair(text, end) && end - 1 > from ? end - 1 : end;
  return afterLast(text, '\n\n', from, end) ?? (items.length > 0 ? Math.max(...items) : undefined) ?? afterLast(text, '\n', from, end) ?? afterLast(text, ' ', from, end) ?? hard;
}

/** The marks on `text` from `from` up to `end`, each moved to the part's own start. */
function marksIn(marks: readonly ChatMark[], from: number, end: number): readonly ChatMark[] {
  return marks
    .filter((mark) => mark.start < end && mark.end > from)
    .map((mark) => ({ ...mark, start: Math.max(mark.start, from) - from, end: Math.min(mark.end, end) - from }));
}

export function splitBody(body: ChatBody, limits: SplitLimits): readonly ChatBody[] {
  const parts: ChatBody[] = [];
  let from = 0;
  while (from < body.text.length) {
    const end = cutAt(body, from, limits);
    parts.push({ text: body.text.slice(from, end), marks: marksIn(body.marks, from, end) });
    from = end;
  }
  return parts.filter((part) => part.text.trim() !== '');
}
