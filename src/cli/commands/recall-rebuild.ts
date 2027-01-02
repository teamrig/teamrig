import { basename } from 'node:path';
import { caseFileId } from '../../cases/store.ts';
import { plainLine, printable } from '../../core/printable.ts';
import type { RebuildReport, SourceCount } from '../../recall/recall-index.ts';
import { EXIT, type ExitCode } from '../runtime.ts';

/** What a build tells its caller: its lines, and the exit it ends with. */
export interface RebuildAnswer {
  readonly lines: readonly string[];
  readonly code: ExitCode;
}

/**
 * The lines of a build of the recall index: each source with what it read, indexed and skipped, every skipped document
 * with why, so nothing goes missing unseen. A build that changed nothing says so and fails.
 */
export function rebuildAnswer(report: RebuildReport): RebuildAnswer {
  switch (report.state) {
    case 'built':
      return { lines: ['BUILT the recall index', ...report.sources.flatMap(sourceLines), ...leftLines(report.left)], code: EXIT.ok };
    case 'kept':
      return { lines: [`NOT BUILT: ${plainLine(report.why)}; an index built before, if any, is still in use, as it was`, ...report.sources.flatMap(sourceLines)], code: EXIT.failed };
    case 'busy':
      return { lines: ['NOT BUILT: another build of the recall index is running; try again once it ends'], code: EXIT.failed };
  }
}

function sourceLines({ source, read, indexed, skipped }: SourceCount): readonly string[] {
  return [`${source}: ${read} read, ${indexed} indexed, ${skipped.length} skipped`, ...skipped.map(({ path, why }) => `  skipped ${source === 'case' ? recordName(path) : printable(path)}: ${plainLine(why)}`)];
}

/**
 * How a skipped case record is named: by its id alone, as its file name holds words of its title, and the record may be
 * about a task kept off the tracker, which an answer leaves out for most sessions.
 */
function recordName(path: string): string {
  return caseFileId(basename(path)) ?? 'a case file without a record id';
}

function leftLines(left: number): readonly string[] {
  return left === 0 ? [] : [`${left} older index ${left === 1 ? 'file' : 'files'} could not be removed yet; the next build tries again`];
}
