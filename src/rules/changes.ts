import { formatAddress } from '../core/address.ts';
import { clipEnd } from '../core/clip.ts';
import type { Files } from '../core/files.ts';
import { stringField } from '../core/guards.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { appendJsonlLines, parseJsonl, toJsonlLine, type JsonlRecord } from '../core/jsonl.ts';
import { printable } from '../core/printable.ts';
import type { TimeZone } from '../core/zone.ts';

/**
 * The team's rules.md change log (T6077, security verdict T6013): `rules write` appends the whole text before and after
 * each change, so a change a lead made (from a sandbox too) can be read back in full and undone, and the next daily
 * meeting lists it. The log lives in the team's state folder, outside any session's sandbox; records are only appended.
 */

export const RULES_CHANGE_VERSION = 1;

/** One rules.md change: `session` replaced `before` ('' when there was no file) with `after`, at `at`. */
export interface RulesChange {
  readonly v: number;
  readonly at: string;
  readonly session: string;
  readonly before: string;
  readonly after: string;
}

export interface RulesChangeLogRead {
  /** In file order, oldest first. */
  readonly changes: readonly RulesChange[];
  /** Damaged, foreign or newer lines: skipped, never fatal. */
  readonly skipped: number;
}

function parseChange(line: JsonlRecord): RulesChange | undefined {
  if (line.version !== RULES_CHANGE_VERSION) {
    return undefined;
  }
  const { record } = line;
  const at = stringField(record, 'at');
  const session = stringField(record, 'session');
  const before = stringField(record, 'before');
  const after = stringField(record, 'after');
  if (at === undefined || Number.isNaN(Date.parse(at)) || session === undefined || !ID_PATTERN.test(session) || before === undefined || after === undefined) {
    return undefined;
  }
  return { v: line.version, at, session, before, after };
}

/** The changes in the text of a rules change log, counting the lines it skips. */
export function readRulesChanges(text: string): RulesChangeLogRead {
  const parse = parseJsonl(text);
  const changes: RulesChange[] = [];
  let skipped = parse.unreadable;
  for (const line of parse.records) {
    const change = parseChange(line);
    if (change === undefined) {
      skipped += 1;
    } else {
      changes.push(change);
    }
  }
  return { changes, skipped };
}

/** The team's rules change log file; its caller holds the log's lock around a read of rules.md and the append. */
export class RulesChangeLog {
  readonly path: string;
  private readonly files: Files;

  constructor(files: Files, path: string) {
    this.files = files;
    this.path = path;
  }

  async read(): Promise<RulesChangeLogRead> {
    return readRulesChanges((await this.files.read(this.path)) ?? '');
  }

  async append(change: Omit<RulesChange, 'v'>): Promise<void> {
    await appendJsonlLines(this.files, this.path, toJsonlLine({ v: RULES_CHANGE_VERSION, ...change }));
  }
}

/** A change's diff shows at most this many removed and added lines; the log holds the rest. */
export const RULES_DIFF_MAX_LINES = 8;
/** A diff line prints up to this many characters. */
const DIFF_LINE_MAX_CHARS = 160;

/** The non-blank lines of `text`, trimmed at the end. */
function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
}

/**
 * The lines a change removed (`- `) and added (`+ `), each side in its own file order: a line counts as kept when the
 * other side holds it too, so a moved line shows as neither.
 */
export function rulesDiff(before: string, after: string): { readonly removed: readonly string[]; readonly added: readonly string[] } {
  const old = linesOf(before);
  const next = linesOf(after);
  const oldSet = new Set(old);
  const nextSet = new Set(next);
  return { removed: old.filter((line) => !nextSet.has(line)), added: next.filter((line) => !oldSet.has(line)) };
}

/** A team's rules change log as read, its path, and the team, undefined for the lead's own. */
export interface TeamRulesChanges {
  readonly team: string | undefined;
  readonly path: string;
  readonly log: RulesChangeLogRead;
}

function changeLines(change: RulesChange, entry: TeamRulesChanges, zone: TimeZone): string[] {
  const session = entry.team === undefined ? change.session : formatAddress({ team: entry.team, id: change.session });
  const { removed, added } = rulesDiff(change.before, change.after);
  const { removedShown, addedShown } = diffShares(removed.length, added.length);
  const hiddenRemoved = removed.length - removedShown;
  const hiddenAdded = added.length - addedShown;
  const shown = [...removed.slice(0, removedShown).map((line) => `    - ${line}`), ...added.slice(0, addedShown).map((line) => `    + ${line}`)];
  const more =
    hiddenRemoved + hiddenAdded > 0
      ? [`    +${hiddenRemoved + hiddenAdded} more lines (${hiddenRemoved} removed, ${hiddenAdded} added): the whole text before and after is in ${entry.path}`]
      : [];
  return [
    `  ${zone.weekdayMinute(new Date(change.at))} ${session}: ${change.before.length} -> ${change.after.length} characters, ${removed.length} line(s) removed, ${added.length} added`,
    // A hand edit of rules.md skips the write's check: escape what it holds so the owner sees what a model reads (T6132 N2).
    ...shown.map((line) => clipEnd(printable(line), DIFF_LINE_MAX_CHARS)),
    ...more,
  ];
}

/**
 * How many removed and added lines a diff shows: each side gets half the cap and a side's unused share goes to the
 * other, so a long removal never hides every added line (security T6132 C2: an added line is what the owner must see).
 */
export function diffShares(removed: number, added: number): { readonly removedShown: number; readonly addedShown: number } {
  const half = Math.floor(RULES_DIFF_MAX_LINES / 2);
  const removedShown = Math.min(removed, Math.max(half, RULES_DIFF_MAX_LINES - added));
  return { removedShown, addedShown: Math.min(added, RULES_DIFF_MAX_LINES - removedShown) };
}

/**
 * RULES: each rules.md change since the agenda's start, the lead's team's first, then each team's under it, so the
 * owner sees every change a lead made to its team's rules, from a sandbox too (security T6013). Nothing when none.
 */
export function rulesChangeLines(entries: readonly TeamRulesChanges[], since: number, zone: TimeZone): string[] {
  const recent = entries.map((entry) => ({ entry, changes: entry.log.changes.filter((change) => Date.parse(change.at) >= since) }));
  const total = recent.reduce((sum, { changes }) => sum + changes.length, 0);
  if (total === 0) {
    return [];
  }
  const skipped = entries
    .filter(({ log }) => log.skipped > 0)
    .map(({ log, path }) => `; ${log.skipped} unreadable line(s) skipped in ${path}`)
    .join('');
  return [
    `RULES ${total} team rules change(s) since ${zone.weekdayMinute(new Date(since))}, each one undone by writing its old text back${skipped}`,
    ...recent.flatMap(({ entry, changes }) => changes.flatMap((change) => changeLines(change, entry, zone))),
  ];
}
