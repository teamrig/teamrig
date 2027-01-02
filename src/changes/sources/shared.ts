import type { ChangeAudience, ChangeKind, ChangeQuery, ChangeRead } from '../source.ts';

/** The kinds and audiences a project may write in its own words: a note's front matter, a changelog entry's tag. */
export const KINDS: readonly ChangeKind[] = ['action', 'behaviour', 'feature', 'fix', 'other'];
export const AUDIENCES: readonly ChangeAudience[] = ['lead', 'all'];

export function isChangeKind(text: string): text is ChangeKind {
  return KINDS.some((kind) => kind === text);
}

export function isAudience(text: string): text is ChangeAudience {
  return AUDIENCES.some((audience) => audience === text);
}

/** The paths a git read narrows to: the asked file or folder, else the whole project. */
export function pathsOf(query: ChangeQuery): string[] {
  return query.file === undefined ? [] : [query.file];
}

/** The line breaks `.` does not cross: outside text can carry one inside a line. */
const LINE_BREAKS = /[\r\n\u2028\u2029]/g;

/**
 * Outside text as one line, each line break a space. A pattern ending `(.+)$` stops at a break and backtracks over
 * the text before it, quadratic in its length, so text from a commit or a note is made one line before any pattern.
 */
export function oneLine(text: string): string {
  return text.replace(LINE_BREAKS, ' ');
}

/** A read that threw, as the failed read the core prints beside the other sources' entries. */
export function readFailure(error: unknown): ChangeRead {
  return { kind: 'failed', error: error instanceof Error ? error.message : String(error) };
}
