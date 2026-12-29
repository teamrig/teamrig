import { isRecord } from '../core/guards.ts';
import { parseObject, toJsonlLine } from '../core/jsonl.ts';
import { cutOf, type DescriptionCut } from './description-cut.ts';
import { RegisterFold } from './fold.ts';
import { readSnapshotText } from './layout.ts';
import { readEvents, type EventLogRead } from './snapshot.ts';
import { isTaskLine } from './task-line.ts';

/** A segment's text by its number; undefined when it is not there. */
export type SegmentText = (n: number) => string | undefined;

/** Segments 1..covered as read; undefined when one is not there, as the history before the snapshot is then not whole. */
function coveredReads(covered: number, segment: SegmentText): EventLogRead[] | undefined {
  const reads: EventLogRead[] = [];
  for (let n = 1; n <= covered; n += 1) {
    const text = segment(n);
    if (text === undefined) {
      return undefined;
    }
    reads.push(readEvents(text));
  }
  return reads;
}

/**
 * The tasks as a snapshot's task lines hold them: the fold of every event before the first one at or after
 * `windowFrom`, where a compaction starts the snapshot's events (compactRegister in compaction.ts).
 */
function foldBefore(windowFrom: string, reads: readonly EventLogRead[]): RegisterFold {
  const cut = Date.parse(windowFrom);
  const fold = new RegisterFold();
  for (const { events } of reads) {
    for (const event of events) {
      if (Date.parse(event.at) >= cut) {
        return fold;
      }
      fold.apply(event);
    }
  }
  return fold;
}

/** A snapshot's line with its task's mark made again from `markOf`; the line itself when it holds no mark, or the right one. */
function remarkedLine(line: string, markOf: (id: string) => DescriptionCut | undefined): string {
  const record = parseObject(line);
  const task = record?.['task'];
  if (record === undefined || !isTaskLine(record) || !isRecord(task)) {
    return line;
  }
  const { id, descriptionCut: held } = task;
  const mark = isRecord(held) && typeof id === 'string' ? markOf(id) : undefined;
  if (mark === undefined || !isRecord(held) || (held['chars'] === mark.chars && held['hash'] === mark.hash)) {
    return line;
  }
  return toJsonlLine({ ...record, task: { ...task, descriptionCut: mark } }).trimEnd();
}

/**
 * The snapshot with each description mark (description-cut.ts) made again from the history's segments, every other
 * line byte for byte. A team import rewrites the paths in every text it carries (T7882); a task line holds only the
 * length and hash of its description, which no rewrite of the text reaches, so a snapshot carried as it is marks the
 * old text for good: `show` finds no description for it, and `teamrig compact` refuses the register. The text comes
 * back as given when there are no marks to make: a snapshot that is damaged, newer or without task lines, or one
 * covering a segment that is not there, whose history cannot say what the text was.
 */
export function remarkedSnapshot(text: string, segment: SegmentText): string {
  const read = readSnapshotText(text);
  if (read.kind !== 'usable' || read.header.windowFrom === null || ![...read.tasks.values()].some((task) => task.descriptionCut !== null)) {
    return text;
  }
  const reads = coveredReads(read.header.covered, segment);
  if (reads === undefined) {
    return text;
  }
  const fold = foldBefore(read.header.windowFrom, reads);
  const markOf = (id: string): DescriptionCut | undefined => {
    const description = fold.task(id)?.description ?? null;
    return description === null ? undefined : cutOf(description);
  };
  return text
    .split('\n')
    .map((line) => remarkedLine(line, markOf))
    .join('\n');
}
