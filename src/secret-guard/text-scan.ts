import type { SecretFinder } from './redactor.ts';

/** One secret a text holds: the line it starts on, the first being 1, and its kind; never the value. */
export interface TextFinding {
  /** Undefined only where a finder gave a value the text does not hold as written (an unquoted one), so no line is known. */
  readonly line: number | undefined;
  readonly description: string;
}

/**
 * The secrets `text` holds, by the finders the read-time redactor uses, so a file is judged as a tool's output of it
 * would be. The whole text is scanned at once, as the redactor scans it, so a shape that spans lines is found, and
 * each value is named on every line it starts on. Each line and kind is named once, in line order.
 */
export function textFindings(text: string, finders: readonly SecretFinder[]): TextFinding[] {
  const starts = lineStarts(text);
  const found = new Map<string, TextFinding>();
  const note = (line: number | undefined, description: string): void => {
    const key = `${line ?? ''}\n${description}`;
    if (!found.has(key)) found.set(key, { line, description });
  };
  for (const finder of finders) {
    for (const { value, description } of finder.hitsIn(text)) {
      // An empty value holds no secret, and every offset would match it.
      if (value === '') continue;
      const offsets = offsetsOf(text, value);
      if (offsets.length === 0) note(undefined, description);
      for (const offset of offsets) note(lineAt(starts, offset), description);
    }
  }
  return [...found.values()].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** The offset each line of `text` starts at, the first line's being 0. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  return starts;
}

/** Every offset `value`, never empty, starts at in `text`. */
function offsetsOf(text: string, value: string): number[] {
  const offsets: number[] = [];
  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) offsets.push(at);
  return offsets;
}

/** The line, the first being 1, that holds `offset`: the last line starting at or before it. */
function lineAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}
