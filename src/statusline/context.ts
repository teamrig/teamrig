import { join } from 'node:path';
import { isOverAction, type BudgetConfig, type QuietHours, type StatusLineConfig } from '../config/types.ts';
import type { Files } from '../core/files.ts';
import { isRecord, numberField, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import type { StatusLineMeeting } from '../meeting/status-line.ts';

/**
 * How old a status line context may be and still be shown (T6808). The meeting mark and the rush segment change with
 * the clock as well as with their files (a meeting's phase, a booked meeting coming on, a rush ending), so a context
 * whose files are unchanged still goes stale: this bounds how long such a mark can lag, to one slow refresh a minute.
 */
export const CONTEXT_MAX_AGE_MS = 60_000;

/** A session's context file no refresh rewrote in this long belongs to a closed session: the first write of a session removes it. */
export const CONTEXT_PRUNE_AGE_MS = 60 * 60_000;

/** The pace line's part of the team's budget (`paceLineOfWeek`, budget/pace.ts). */
export type PaceBudget = Pick<BudgetConfig, 'targetPct' | 'paceEndHoursBeforeReset' | 'quietHours'>;

/** What the team's pace line follows: its budget's pace part, and the file its hooks name the week's start in. */
export interface PaceContext {
  readonly budget: PaceBudget;
  readonly teamWeekPath: string;
}

/**
 * What the full `teamrig statusline` read from the team for a session, kept so a refresh can show the line without
 * opening the team again (T6808): where the snapshot goes, what the line shows, what its pace line follows, the open
 * meeting's mark and the rush segment. `stamps` and `listings` hold every file and folder it read for them, as they
 * were before it read them, so a refresh can tell the team changed with one `stat` (or listing) each.
 */
export interface StatusLineContext {
  /** The status input's `cwd` the team was found from; another folder can be another team. */
  readonly cwd: string;
  /** When it was written, epoch ms. */
  readonly writtenAt: number;
  readonly snapshotDir: string;
  readonly show: StatusLineConfig;
  /** Undefined outside a team, where no pace line is shown. */
  readonly pace: PaceContext | undefined;
  readonly meeting: StatusLineMeeting | undefined;
  readonly rush: string | undefined;
  /** Each file read, by path, to its `Files.stamp` before the read: null for a path with no file. */
  readonly stamps: Readonly<Record<string, string | null>>;
  /** Each folder listed, by path, to its entry names as `listingText` joins them. */
  readonly listings: Readonly<Record<string, string>>;
}

const CONTEXT_FORMAT = 1;

/** The folder of the kit home the sessions' status line contexts are kept in. */
export function contextDirOf(kitHome: string): string {
  return join(kitHome, 'statusline');
}

/** The context file of host session `sessionId`, an id the status input's snapshot already checked as a file name. */
export function contextPathOf(kitHome: string, sessionId: string): string {
  return join(contextDirOf(kitHome), `${sessionId}.json`);
}

/** A folder's entry names, sorted and joined, so two listings compare as text. */
export function listingText(names: readonly string[]): string {
  return [...names].sort().join('\n');
}

/** The pace part as kept: the budget's pace fields alone, though a caller may pass the team's whole budget. */
function keptPace(pace: PaceContext | undefined): PaceContext | null {
  if (pace === undefined) {
    return null;
  }
  const { targetPct, paceEndHoursBeforeReset, quietHours } = pace.budget;
  return { budget: { targetPct, paceEndHoursBeforeReset, ...(quietHours === undefined ? {} : { quietHours }) }, teamWeekPath: pace.teamWeekPath };
}

export function formatContext(context: StatusLineContext): string {
  return JSON.stringify({
    v: CONTEXT_FORMAT,
    cwd: context.cwd,
    writtenAt: new Date(context.writtenAt).toISOString(),
    snapshotDir: context.snapshotDir,
    show: context.show,
    pace: keptPace(context.pace),
    meeting: context.meeting ?? null,
    rush: context.rush ?? null,
    stamps: context.stamps,
    listings: context.listings,
  });
}

function isStatusLineConfig(value: unknown): value is StatusLineConfig {
  return isRecord(value) && typeof value['folder'] === 'boolean' && typeof value['branch'] === 'boolean' && typeof value['pace'] === 'boolean';
}

function quietHoursOf(value: unknown): QuietHours | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const startUtc = stringField(value, 'startUtc');
  const endUtc = stringField(value, 'endUtc');
  const action = value['action'];
  const paceWeight = numberField(value, 'paceWeight');
  if (startUtc === undefined || endUtc === undefined || !isOverAction(action) || (value['paceWeight'] !== undefined && paceWeight === undefined)) {
    return undefined;
  }
  return { startUtc, endUtc, action, ...(paceWeight === undefined ? {} : { paceWeight }) };
}

/** The pace part of a context; undefined for a broken one, which `parseContext` refuses whole. */
function paceOf(record: JsonRecord): PaceContext | undefined {
  const budget = recordField(record, 'budget');
  const teamWeekPath = stringField(record, 'teamWeekPath');
  const targetPct = budget === undefined ? undefined : numberField(budget, 'targetPct');
  const paceEndHoursBeforeReset = budget === undefined ? undefined : numberField(budget, 'paceEndHoursBeforeReset');
  if (budget === undefined || teamWeekPath === undefined || targetPct === undefined || paceEndHoursBeforeReset === undefined) {
    return undefined;
  }
  const rawQuiet = budget['quietHours'];
  const quietHours = quietHoursOf(rawQuiet);
  if (rawQuiet !== undefined && quietHours === undefined) {
    return undefined;
  }
  return { budget: { targetPct, paceEndHoursBeforeReset, ...(quietHours === undefined ? {} : { quietHours }) }, teamWeekPath };
}

function meetingOf(value: unknown): StatusLineMeeting | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const colour = stringField(value, 'colour');
  const title = stringField(value, 'title');
  if (colour === undefined || title === undefined) {
    return undefined;
  }
  if (value['kind'] === 'tab') {
    return { kind: 'tab', colour, title };
  }
  const text = stringField(value, 'text');
  return value['kind'] === 'other' && text !== undefined ? { kind: 'other', colour, text, title } : undefined;
}

function stampsOf(value: unknown): Readonly<Record<string, string | null>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  return entries.every(([, stamp]) => stamp === null || typeof stamp === 'string') ? Object.fromEntries(entries.map(([path, stamp]) => [path, typeof stamp === 'string' ? stamp : null])) : undefined;
}

function listingsOf(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const listings: Record<string, string> = {};
  for (const [path, listing] of Object.entries(value)) {
    if (typeof listing !== 'string') {
      return undefined;
    }
    listings[path] = listing;
  }
  return listings;
}

/** A context file's text as `formatContext` wrote it; undefined for any other text, which a refresh treats as no context. */
export function parseContext(text: string): StatusLineContext | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(raw) || raw['v'] !== CONTEXT_FORMAT) {
    return undefined;
  }
  const cwd = stringField(raw, 'cwd');
  const writtenAtText = stringField(raw, 'writtenAt');
  const writtenAt = writtenAtText === undefined ? Number.NaN : Date.parse(writtenAtText);
  const snapshotDir = stringField(raw, 'snapshotDir');
  const show = raw['show'];
  const rawPace = raw['pace'];
  const pace = isRecord(rawPace) ? paceOf(rawPace) : undefined;
  const rawMeeting = raw['meeting'];
  const meeting = meetingOf(rawMeeting);
  const rawRush = raw['rush'];
  const stamps = stampsOf(raw['stamps']);
  const listings = listingsOf(raw['listings']);
  const broken =
    cwd === undefined ||
    Number.isNaN(writtenAt) ||
    snapshotDir === undefined ||
    !isStatusLineConfig(show) ||
    (rawPace !== null && pace === undefined) ||
    (rawMeeting !== null && meeting === undefined) ||
    (rawRush !== null && typeof rawRush !== 'string') ||
    stamps === undefined ||
    listings === undefined;
  if (broken) {
    return undefined;
  }
  return { cwd, writtenAt, snapshotDir, show, pace, meeting, rush: typeof rawRush === 'string' ? rawRush : undefined, stamps, listings };
}

/**
 * Whether `context` still holds for a refresh in `cwd` at `now`: the same folder, written under `CONTEXT_MAX_AGE_MS`
 * ago (and not ahead of `now`), and every file and folder it read unchanged. A file that could not be stamped counts
 * as changed, so the refresh reads the team again.
 */
export async function isContextFresh(files: Files, context: StatusLineContext, cwd: string, now: number): Promise<boolean> {
  const age = now - context.writtenAt;
  if (context.cwd !== cwd || age < 0 || age >= CONTEXT_MAX_AGE_MS) {
    return false;
  }
  try {
    for (const [path, stamp] of Object.entries(context.stamps)) {
      if (((await files.stamp(path)) ?? null) !== stamp) {
        return false;
      }
    }
    for (const [dir, listing] of Object.entries(context.listings)) {
      if (listingText(await files.list(dir)) !== listing) {
        return false;
      }
    }
  } catch {
    return false;
  }
  return true;
}

/** What a run read through `ReadStampingFiles`: each file's stamp before its first read, each folder's first listing. */
export interface ReadStamps {
  readonly stamps: Readonly<Record<string, string | null>>;
  readonly listings: Readonly<Record<string, string>>;
}

/**
 * `Files` over another that stamps each path before its first read and keeps each folder's first listing, so what was
 * read can be checked unchanged later (`isContextFresh`). The stamp is taken before the read: a file that changes
 * between the two then reads as changed, never as the old text under the new stamp. Asking about a path (its stamp,
 * size, time, kind or real path) counts as reading it. Writes pass through unrecorded.
 */
export class ReadStampingFiles implements Files {
  private readonly inner: Files;
  private readonly stamps = new Map<string, string | null>();
  private readonly listings = new Map<string, string>();

  constructor(inner: Files) {
    this.inner = inner;
  }

  /** Every path stamped and every folder listed so far. */
  recorded(): ReadStamps {
    return { stamps: Object.fromEntries(this.stamps), listings: Object.fromEntries(this.listings) };
  }

  read(path: string): Promise<string | undefined> {
    return this.stamped(path, () => this.inner.read(path));
  }

  private async stamped<T>(path: string, reading: () => Promise<T>): Promise<T> {
    if (!this.stamps.has(path)) {
      this.stamps.set(path, (await this.inner.stamp(path)) ?? null);
    }
    return reading();
  }

  readTail(path: string, maxBytes: number): Promise<string | undefined> {
    return this.stamped(path, () => this.inner.readTail(path, maxBytes));
  }

  readHead(path: string, maxBytes: number): Promise<string | undefined> {
    return this.stamped(path, () => this.inner.readHead(path, maxBytes));
  }

  append(path: string, text: string): Promise<void> {
    return this.inner.append(path, text);
  }

  write(path: string, text: string): Promise<void> {
    return this.inner.write(path, text);
  }

  writeWhile(path: string, text: string, may: () => boolean): Promise<boolean> {
    return this.inner.writeWhile(path, text, may);
  }

  createExclusive(path: string, text: string): Promise<boolean> {
    return this.inner.createExclusive(path, text);
  }

  async list(dir: string): Promise<string[]> {
    const names = await this.inner.list(dir);
    if (!this.listings.has(dir)) {
      this.listings.set(dir, listingText(names));
    }
    return names;
  }

  makeFolder(path: string): Promise<void> {
    return this.inner.makeFolder(path);
  }

  remove(path: string): Promise<boolean> {
    return this.inner.remove(path);
  }

  removeWhile(path: string, may: () => boolean): Promise<boolean> {
    return this.inner.removeWhile(path, may);
  }

  removeFolder(path: string): Promise<boolean> {
    return this.inner.removeFolder(path);
  }

  move(from: string, to: string): Promise<boolean> {
    return this.inner.move(from, to);
  }

  stamp(path: string): Promise<string | undefined> {
    return this.stamped(path, () => this.inner.stamp(path));
  }

  modifiedAt(path: string): Promise<number | undefined> {
    return this.stamped(path, () => this.inner.modifiedAt(path));
  }

  size(path: string): Promise<number | undefined> {
    return this.stamped(path, () => this.inner.size(path));
  }

  realPath(path: string): Promise<string | undefined> {
    return this.stamped(path, () => this.inner.realPath(path));
  }

  isPlainFile(path: string): Promise<boolean> {
    return this.stamped(path, () => this.inner.isPlainFile(path));
  }
}

/**
 * Writes the session's context and, on the session's first write (no file of its own there yet), removes the
 * contexts no refresh rewrote in `CONTEXT_PRUNE_AGE_MS`: those of closed sessions. A failed removal is left for the
 * next session's first write.
 */
export async function writeContext(files: Files, kitHome: string, sessionId: string, context: StatusLineContext): Promise<void> {
  const path = contextPathOf(kitHome, sessionId);
  const first = (await files.stamp(path)) === undefined;
  await files.write(path, formatContext(context));
  if (!first) {
    return;
  }
  const dir = contextDirOf(kitHome);
  for (const name of await files.list(dir)) {
    const other = join(dir, name);
    const changed = other === path ? undefined : await files.modifiedAt(other);
    if (changed !== undefined && context.writtenAt - changed >= CONTEXT_PRUNE_AGE_MS) {
      await files.remove(other).catch(() => false);
    }
  }
}
