/**
 * What a third-party change source reads (T3426): the entries a project's own changelog tool wrote, in one form for
 * every format, so the changes port can join them with the register's. A parser reads text it is handed and never the
 * disk, so each format is held by specs on fixture text; a part it cannot read is a warning naming the file and the
 * line, never a throw and never a silent skip.
 */

/** The changelog tools whose files teamrig reads besides its own register. */
export type ThirdPartySource = 'changesets' | 'release-please' | 'keep-a-changelog';

export interface SourcedChange {
  readonly source: ThirdPartySource;
  /** The release it shipped in; undefined while it is pending (a changeset, an Unreleased section). */
  readonly version: string | undefined;
  /** The release day as the source wrote it (YYYY-MM-DD), or undefined when it gave none. */
  readonly date: string | undefined;
  /** Its kind as the source names it: a Keep a Changelog section (Added, Fixed), a release-please heading, a bump. */
  readonly kind: string | undefined;
  readonly text: string;
  /** What follows `Do: ` under the entry: the step to take, when the entry's own tag calls it an action. */
  readonly step: string | undefined;
  /** The packages it names (a changeset's front matter, a release-please component); empty when it names none. */
  readonly packages: readonly string[];
  /** The commits, tasks and numbers it names, written as the git and register sources write them; empty when it names none. */
  readonly refs: readonly string[];
  /** The repository path it was read from. */
  readonly origin: string;
}

export interface SourceRead {
  readonly changes: readonly SourcedChange[];
  readonly warnings: readonly string[];
}

/** A day as YYYY-MM-DD, or undefined when the text is no such day. */
export function isoDay(text: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text.trim());
  if (match === null) {
    return undefined;
  }
  const [, year, month, day] = match;
  const parsed = new Date(`${year}-${month}-${day}T00:00:00Z`);
  return parsed.getUTCMonth() + 1 === Number(month) && parsed.getUTCDate() === Number(day) ? `${year}-${month}-${day}` : undefined;
}
