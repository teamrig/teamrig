import type { ChatMark } from '../../../plugin-api/index.ts';

/** One run of formatting as the Bot API takes it (MessageEntity): `offset` and `length` in UTF-16 code units, as a mark counts. */
export interface Entity {
  readonly type: 'bold' | 'code' | 'text_link';
  readonly offset: number;
  readonly length: number;
  readonly url?: string;
}

/** Which mark stays when two cannot both: a link does something, code and bold only look. */
const RANK = { link: 0, code: 1, bold: 2, list: 3 } as const satisfies Readonly<Record<ChatMark['kind'], number>>;

/**
 * Whether the app takes both marks (Bot API, Formatting options): two that share text must be nested whole, and code
 * nests with nothing. Two of one kind are never sent nested, as the second adds nothing.
 */
function fit(a: ChatMark, b: ChatMark): boolean {
  if (a.end <= b.start || b.end <= a.start) {
    return true;
  }
  const nested = (a.start <= b.start && b.end <= a.end) || (b.start <= a.start && a.end <= b.end);
  return nested && a.kind !== b.kind && a.kind !== 'code' && b.kind !== 'code';
}

function entityOf({ kind, start, end, target }: ChatMark): readonly Entity[] {
  const run = { offset: start, length: end - start };
  if (kind === 'link') {
    return target === undefined ? [] : [{ type: 'text_link', ...run, url: target }];
  }
  return kind === 'list' ? [] : [{ type: kind, ...run }];
}

/** The entities of a part's marks, in text order; a list item stays plain text, and a mark the app would refuse beside a better one is left out. */
export function entitiesOf(marks: readonly ChatMark[]): readonly Entity[] {
  const kept: ChatMark[] = [];
  for (const mark of [...marks].sort((a, b) => RANK[a.kind] - RANK[b.kind])) {
    if (mark.kind !== 'list' && mark.end > mark.start && kept.every((other) => fit(mark, other))) {
      kept.push(mark);
    }
  }
  return kept.sort((a, b) => a.start - b.start || b.end - a.end).flatMap(entityOf);
}
