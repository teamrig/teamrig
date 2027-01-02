import { isAbsolute, join } from 'node:path';
import type { BudgetConfig } from '../config/types.ts';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import { isTemporaryName, type Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import { isHostSessionId } from '../core/host-session.ts';
import { MS_PER_DAY, MS_PER_HOUR } from '../core/time.ts';
import { coloured, meetingLabel, otherTabLabel, type StatusLineMeeting } from '../meeting/status-line.ts';
import type { DatedRateLimits, RateLimits, RateWindow, StatusLine, UsageMeter } from '../ports/host/index.ts';
import { poolOfSummary, storedPoolOf, type UsagePool } from './usage-pool.ts';

/**
 * Status line snapshots: what Claude Code's status line input says about one session, saved as
 * `<snapshot folder>/<Claude session id>.json` so `teamrig budget` can read the plan's own use of the
 * week. `teamrig statusline` writes them; any other status line may write the same format ("bring your
 * own status line"). The format, one JSON object, its keys in snake_case:
 *
 * - `ts`: when it was written, ISO 8601 UTC;
 * - `session_id`: the host session id, also the file name;
 * - `cwd`: the session's folder;
 * - `agent_name`, `model`: the agent's name and the model's display name, or null;
 * - `effort`, `host_version`: the session's effort level and the version of the host's program, or null or absent;
 * - `host`, `login`: the AI CLI's id and the opaque key of the login's folder, the usage pool `rate_limits` is of
 *   (`usage-pool.ts`); both absent when the writer does not know it;
 * - `rate_limits`: null, or `{ five_hour, seven_day }`, each null or absent, or
 *   `{ used_percentage, resets_at }` (percent used, and the reset in epoch seconds);
 * - `rate_limits_since`: when the session's snapshots began to show these rate limits, ISO 8601 UTC, so
 *   the reading was taken by then; null or absent: by `ts`;
 * - `rate_limits_after`: when the session's snapshot last showed other rate limits, ISO 8601 UTC, so the
 *   reading was taken after it; null or absent when unknown;
 * - `cost_usd`, `context_used_pct`, `context_input_tokens`: numbers, or null.
 *
 * Claude Code sends `rate_limits` only to a claude.ai plan's sessions, after the session's first reply,
 * and redraws the status line with the session's last reading until its next reply: a snapshot written
 * now may hold a reading days old. The two times date the reading itself.
 *
 * `teamrig statusline` also prunes the folder (`pruneSnapshots`): a snapshot written more than 8 days
 * ago is removed, as it can no longer hold a reading of the current week, and so is a write's temporary
 * sibling over an hour old, left by a status line stopped before its rename. It also keeps the week
 * summary of each usage pool in the folder, `<snapshot folder>/.week.<host>.<login>` (`week-summary.ts`), or `.week` for
 * the readings that name none: the pool's readings of the week folded into one, which readers open instead of every snapshot.
 */

/** The plan's windows as the host's usage meter reads them: a snapshot stores that reading unchanged. */
export type { RateLimits, RateWindow };

export interface StatusSnapshot {
  readonly ts: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly agentName: string | null;
  readonly model: string | null;
  /** The session's effort level, on a host and a model that take one. */
  readonly effort: string | null;
  /** The version of the host's program running the session. */
  readonly hostVersion: string | null;
  /** The usage pool `rateLimits` is of, which the save names (snapshot-save.ts); null when the writer named none. */
  readonly pool: UsagePool | null;
  readonly rateLimits: RateLimits | null;
  /** When the session's snapshots began to show `rateLimits`: the reading was taken by then; null: by `ts`. */
  readonly rateLimitsSince: string | null;
  /** When the session's snapshot last showed other rate limits: the reading was taken after it; null when unknown. */
  readonly rateLimitsAfter: string | null;
  readonly costUsd: number | null;
  readonly contextUsedPct: number | null;
  readonly contextInputTokens: number | null;
}

const MS_PER_SECOND = 1000;

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** A window in the stored shape: `used_percentage` and `resets_at` in epoch seconds. */
function rateWindowOf(value: unknown): RateWindow | null {
  if (!isRecord(value)) {
    return null;
  }
  const usedPct = finite(value['used_percentage']);
  const resetsAt = finite(value['resets_at']);
  return usedPct === null || resetsAt === null ? null : { usedPct, resetsAt: resetsAt * MS_PER_SECOND };
}

function rateLimitsOf(value: unknown): RateLimits | null {
  if (!isRecord(value)) {
    return null;
  }
  const fiveHour = rateWindowOf(value['five_hour']);
  const sevenDay = rateWindowOf(value['seven_day']);
  return fiveHour === null && sevenDay === null ? null : { fiveHour, sevenDay };
}

/**
 * What reads a status input, the text the host hands its status line: the status line itself, and the usage meter
 * for the plan's windows, undefined on a host whose meter reads none.
 */
export interface StatusSource {
  readonly statusLine: Pick<StatusLine, 'parse'>;
  readonly usage: Pick<UsageMeter, 'weekReading'> | undefined;
}

/**
 * The snapshot of the host's status input as `source` reads it, taken at `now`; undefined when the status line
 * reads nothing in it or the session id it reads is not a valid one. The id is tested here, not left to the host,
 * as it becomes the snapshot's file name.
 */
export function snapshotOfStatus(source: StatusSource, input: string, now: number): StatusSnapshot | undefined {
  const reading = source.statusLine.parse(input);
  const sessionId = reading?.sessionId;
  if (reading === undefined || sessionId === undefined || !isHostSessionId(sessionId)) {
    return undefined;
  }
  const ts = new Date(now).toISOString();
  const rateLimits = source.usage?.weekReading(input) ?? null;
  return {
    ts,
    sessionId,
    cwd: reading.cwd,
    agentName: reading.agentName ?? null,
    model: reading.model ?? null,
    effort: reading.effort ?? null,
    hostVersion: reading.hostVersion ?? null,
    pool: null,
    rateLimits,
    rateLimitsSince: rateLimits === null ? null : ts,
    rateLimitsAfter: null,
    costUsd: reading.costUsd ?? null,
    contextUsedPct: reading.contextUsedPct ?? null,
    contextInputTokens: reading.contextInputTokens ?? null,
  };
}

/** What a turn's end knows of a session whose transcript told the plan's reading: its id, folder, model and effort. */
export interface TranscriptSession {
  readonly sessionId: string;
  readonly cwd: string;
  readonly model: string | undefined;
  readonly effort: string | undefined;
}

/**
 * The snapshot of the plan's reading a session's transcript told (`UsageMeter.transcriptWeekReading`, on a host with
 * no status input, as Codex CLI), taken at `now`. The host dated the reading itself, so `rateLimitsSince` is that
 * time, not `now`: a turn's end may read it long after. Undefined for a session id that is not a valid one, as it
 * becomes the snapshot's file name.
 */
export function snapshotOfTranscript(session: TranscriptSession, reading: DatedRateLimits, now: number): StatusSnapshot | undefined {
  if (!isHostSessionId(session.sessionId)) {
    return undefined;
  }
  return {
    ts: new Date(now).toISOString(),
    sessionId: session.sessionId,
    cwd: session.cwd,
    agentName: null,
    model: session.model ?? null,
    effort: session.effort ?? null,
    hostVersion: null,
    pool: null,
    rateLimits: reading.limits,
    rateLimitsSince: new Date(Math.min(reading.at, now)).toISOString(),
    rateLimitsAfter: null,
    costUsd: null,
    contextUsedPct: null,
    contextInputTokens: null,
  };
}

/**
 * The session's effort level as the host's status line reads it in its status input; undefined without one, as for
 * a model that takes none. The status line shows it, and the snapshot keeps it for the commit stamp.
 */
export function effortOfStatus(statusLine: Pick<StatusLine, 'parse'>, input: string): string | undefined {
  return statusLine.parse(input)?.effort;
}

/**
 * The session's transcript file as the host's status input names it; undefined on a host whose input names none the
 * transcript reader reads, where the session's hooks' restore entry names it instead (restore/hooks-off.ts).
 */
export function transcriptOfStatus(statusLine: Pick<StatusLine, 'parse'>, input: string): string | undefined {
  return statusLine.parse(input)?.transcriptPath;
}

function storedWindow(window: RateWindow | null): JsonRecord | null {
  return window === null ? null : { used_percentage: window.usedPct, resets_at: Math.round(window.resetsAt / MS_PER_SECOND) };
}

/** The snapshot as its file's text. */
export function formatSnapshot(snapshot: StatusSnapshot): string {
  const limits = snapshot.rateLimits;
  return JSON.stringify({
    ts: snapshot.ts,
    session_id: snapshot.sessionId,
    cwd: snapshot.cwd,
    agent_name: snapshot.agentName,
    model: snapshot.model,
    effort: snapshot.effort,
    host_version: snapshot.hostVersion,
    ...(snapshot.pool === null ? {} : { host: snapshot.pool.host, login: snapshot.pool.login }),
    rate_limits: limits === null ? null : { five_hour: storedWindow(limits.fiveHour), seven_day: storedWindow(limits.sevenDay) },
    rate_limits_since: snapshot.rateLimitsSince,
    rate_limits_after: snapshot.rateLimitsAfter,
    cost_usd: snapshot.costUsd,
    context_used_pct: snapshot.contextUsedPct,
    context_input_tokens: snapshot.contextInputTokens,
  });
}

/** A snapshot file's text; undefined when it is damaged or lacks its time or session id. */
export function parseSnapshot(text: string): StatusSnapshot | undefined {
  const stored = parseObject(text);
  if (stored === undefined) {
    return undefined;
  }
  const ts = stringField(stored, 'ts');
  const sessionId = stringField(stored, 'session_id');
  if (ts === undefined || Number.isNaN(Date.parse(ts)) || sessionId === undefined || !isHostSessionId(sessionId)) {
    return undefined;
  }
  const rateLimits = rateLimitsOf(stored['rate_limits']);
  const since = rateLimits === null ? null : timeUpTo(stored['rate_limits_since'], ts, true);
  return {
    ts,
    sessionId,
    cwd: stringField(stored, 'cwd') ?? '',
    agentName: textOrNull(stored['agent_name']),
    model: textOrNull(stored['model']),
    effort: textOrNull(stored['effort']),
    hostVersion: textOrNull(stored['host_version']),
    pool: storedPoolOf(stored['host'], stored['login']),
    rateLimits,
    rateLimitsSince: since,
    rateLimitsAfter: rateLimits === null ? null : timeUpTo(stored['rate_limits_after'], since ?? ts, false),
    costUsd: finite(stored['cost_usd']),
    contextUsedPct: finite(stored['context_used_pct']),
    contextInputTokens: finite(stored['context_input_tokens']),
  };
}

/** `value` when it is a time before `bound`, or at it with `orAt`; else null, as a reading cannot be dated later than its file. */
function timeUpTo(value: unknown, bound: string, orAt: boolean): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const at = Date.parse(value);
  const limit = Date.parse(bound);
  return at < limit || (orAt && at === limit) ? value : null;
}

/** Whether two windows hold the same reading: equal use and reset, or both missing. */
function sameWindow(a: RateWindow | null, b: RateWindow | null): boolean {
  return a === null || b === null ? a === b : a.usedPct === b.usedPct && a.resetsAt === b.resetsAt;
}

/**
 * The snapshot with its reading dated by the session's previous snapshot. Rate limits that one showed
 * keep its dates, as Claude Code redraws the status line with the last reading until the session's next
 * reply; other rate limits came with a reply after it was written. Claude Code sets both windows from
 * each reply, so the five-hour window, which moves sooner, dates the week's reading too.
 */
export function datedSnapshot(snapshot: StatusSnapshot, previous: StatusSnapshot | undefined): StatusSnapshot {
  const limits = snapshot.rateLimits;
  if (limits === null || previous === undefined || previous.sessionId !== snapshot.sessionId) {
    return snapshot;
  }
  const shown = previous.rateLimits;
  if (shown !== null && sameWindow(limits.fiveHour, shown.fiveHour) && sameWindow(limits.sevenDay, shown.sevenDay)) {
    return { ...snapshot, rateLimitsSince: previous.rateLimitsSince ?? previous.ts, rateLimitsAfter: previous.rateLimitsAfter };
  }
  return { ...snapshot, rateLimitsAfter: Date.parse(previous.ts) < Date.parse(snapshot.ts) ? previous.ts : null };
}

/** The plan's use of the week, as the newest status line reading gives it. */
export interface WeekUse {
  readonly usedPct: number;
  readonly resetsAt: number;
  /** By when the reading was taken: when its session's snapshots began to show it. */
  readonly at: number;
  /** After when it was taken, when known: all a reader knows of its moment is that it falls between this and `at`. */
  readonly after?: number;
}

/** A reading of the current week, taken after `after` (when known) and by `since`. */
interface DatedReading {
  readonly usedPct: number;
  readonly resetsAt: number;
  readonly after: number | undefined;
  readonly since: number;
}

/**
 * The snapshot's reading of the week current at `now` (taken by `now`, resetting after it), if it has one. It is
 * dated by when its session began to show it, not by the file's `ts`: a redraw rewrites the file with the same
 * reading, so a reader whose own tab redraws while it reads would otherwise skip that tab's newest reading.
 */
function currentReadingOf(snapshot: StatusSnapshot, now: number): DatedReading | undefined {
  const week = snapshot.rateLimits?.sevenDay ?? null;
  const since = Date.parse(snapshot.rateLimitsSince ?? snapshot.ts);
  if (week === null || since > now || week.resetsAt <= now) {
    return undefined;
  }
  return {
    usedPct: week.usedPct,
    resetsAt: week.resetsAt,
    after: snapshot.rateLimitsAfter === null ? undefined : Date.parse(snapshot.rateLimitsAfter),
    since,
  };
}

/**
 * Readings of the week folded into one: the reading that counts among them and the latest time any of them is
 * known to have been taken after, which drops every reading taken by then, such as one folded in later.
 */
export interface WeekFold {
  readonly best: WeekUse | undefined;
  readonly followedBy: number | undefined;
}

/** `use` when it counts over `best`: of a later week, or of the same week and higher. */
function countsOver(best: WeekUse | undefined, use: WeekUse): WeekUse {
  const later = best === undefined || use.resetsAt > best.resetsAt;
  return later || (use.resetsAt === best.resetsAt && use.usedPct > best.usedPct) ? use : best;
}

function latestOf(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined ? b : b === undefined ? a : Math.max(a, b);
}

function useOf({ usedPct, resetsAt, after, since }: DatedReading): WeekUse {
  const use: WeekUse = { usedPct, resetsAt, at: since };
  return after === undefined ? use : { ...use, after };
}

/**
 * The snapshots' readings of the week current at `now`, folded. A week's use only grows, except when the
 * owner resets it mid-week (its reset time unchanged), and an exited session's file keeps its last
 * reading for good. So a reading taken by the time another is known to follow is dropped; of the rest,
 * which no reading is known to follow, the latest week's highest counts.
 */
export function weekFoldOf(snapshots: readonly StatusSnapshot[], now: number): WeekFold {
  const readings = snapshots.flatMap((snapshot) => currentReadingOf(snapshot, now) ?? []);
  const followedBy = readings.reduce<number | undefined>((latest, reading) => latestOf(latest, reading.after), undefined);
  let best: WeekUse | undefined;
  for (const reading of readings) {
    if (followedBy === undefined || reading.since > followedBy) {
      best = countsOver(best, useOf(reading));
    }
  }
  return { best, followedBy };
}

/**
 * Two folds as one, as the fold of both their readings: the later follower time drops the reading of either
 * taken by then, and of the rest the latest week's highest counts. A reading that lost to the other fold's is
 * not kept, so when the follower time then drops the winner the loser cannot come back; a week's use only grows,
 * so a reading that would is never higher than the one that drops the winner.
 */
export function mergeWeekFolds(a: WeekFold, b: WeekFold): WeekFold {
  const followedBy = latestOf(a.followedBy, b.followedBy);
  let best: WeekUse | undefined;
  for (const use of [a.best, b.best]) {
    if (use !== undefined && (followedBy === undefined || use.at > followedBy)) {
      best = countsOver(best, use);
    }
  }
  return { best, followedBy };
}

/**
 * The fold's reading when its week is still current at `now`, resetting after it. A reading dated after `now`
 * counts too: the status line folds each reading as it is shown, so one dated after a reader took its clock was
 * folded while it read, and it replaced the reading the reader would otherwise have found.
 */
export function weekUseAt(fold: WeekFold, now: number): WeekUse | undefined {
  const { best } = fold;
  return best === undefined || best.resetsAt <= now ? undefined : best;
}

/** The mark a session running with teamrig's hooks off leads its status line with (T7631), in `HOOKS_OFF_COLOUR`. */
export const HOOKS_OFF_MARK = 'teamrig hooks off';

/** Red: the mark tells of a tab that has lost its guards, inbox and tab status. */
export const HOOKS_OFF_COLOUR = '#e5484d';

/** What the status line shows beside the snapshot: the session's effort level, where it works, and where the team's pace line stands. */
export interface StatusLineView {
  /** True when the session runs with teamrig's hooks off (restore/hooks-off.ts): the line leads with `HOOKS_OFF_MARK`. */
  readonly hooksOff?: boolean;
  /** The host's name as people know it, shown in the model's place when the status input names no model. */
  readonly host?: string;
  /** The session's effort level, shown after the model. */
  readonly effort?: string;
  /** The session folder's name. */
  readonly folder?: string;
  /** The branch checked out there. */
  readonly branch?: string;
  /** The short id of a detached HEAD's commit, shown when there is no branch. */
  readonly commit?: string;
  /** Where the team's pace line stands now, in % of the week, shown beside the week's use. */
  readonly pacePct?: number;
  /** A rush in force (src/budget/rush.ts `rushSegment`), after the plan's use: every tab sees the team runs past its holds. */
  readonly rush?: string;
  /** An open meeting's mark: the meeting tab's whole line in its colour, any other tab's held text last. */
  readonly meeting?: StatusLineMeeting;
}

/** Where the session works, such as `app on main`, `app at 1a2b3c4` (a detached HEAD) or `app`; empty when the view names nothing. */
function placeText(view: StatusLineView): string {
  const parts = view.folder === undefined ? [] : [view.folder];
  if (view.branch !== undefined) {
    parts.push(`on ${view.branch}`);
  } else if (view.commit !== undefined) {
    parts.push(`at ${view.commit}`);
  }
  return parts.join(' ');
}

/**
 * The status line text: the model and its effort level, where the session works, and the plan's use, the week's
 * beside where the pace line stands, such as `Opus 5.5 (high), app on main, week 57% (pace 53%), 5h 6%`.
 */
export function statusLineText(snapshot: StatusSnapshot, view: StatusLineView): string {
  const model = snapshot.model ?? view.host;
  const parts: string[] = view.hooksOff === true ? [coloured(HOOKS_OFF_MARK, HOOKS_OFF_COLOUR)] : [];
  if (model !== undefined) {
    parts.push(view.effort === undefined ? model : `${model} (${view.effort})`);
  }
  const place = placeText(view);
  if (place !== '') {
    parts.push(place);
  }
  const week = snapshot.rateLimits?.sevenDay ?? null;
  const fiveHour = snapshot.rateLimits?.fiveHour ?? null;
  if (week !== null) {
    const used = `week ${Math.round(week.usedPct)}%`;
    parts.push(view.pacePct === undefined ? used : `${used} (pace ${Math.round(view.pacePct)}%)`);
  }
  if (fiveHour !== null) {
    parts.push(`5h ${Math.round(fiveHour.usedPct)}%`);
  }
  if (view.rush !== undefined) {
    parts.push(view.rush);
  }
  const meeting = view.meeting;
  if (meeting?.kind === 'other') {
    parts.push(coloured(otherTabLabel(meeting.text, meeting.title), meeting.colour));
  }
  const text = parts.join(', ');
  return meeting?.kind === 'tab' ? `${coloured(meetingLabel(meeting.title), meeting.colour)} | ${text}` : text;
}

/** A snapshot in its folder: its file's path and what it holds. */
interface SnapshotFile {
  readonly path: string;
  readonly snapshot: StatusSnapshot;
}

async function readSnapshotFiles(files: Pick<Files, 'list' | 'read'>, dir: string): Promise<SnapshotFile[]> {
  const found: SnapshotFile[] = [];
  for (const name of await files.list(dir)) {
    const path = join(dir, name);
    const text = name.endsWith('.json') ? await files.read(path) : undefined;
    const snapshot = text === undefined ? undefined : parseSnapshot(text);
    if (snapshot !== undefined) {
      found.push({ path, snapshot });
    }
  }
  return found;
}

/** Where the status line snapshots are: `budget.statusSnapshotDir` (relative to the team's folder), else `<kit home>/usage/live`. */
export function snapshotDirOf(budget: Pick<BudgetConfig, 'statusSnapshotDir'>, paths: Pick<TeamPaths, 'home' | 'kitHome'>): string {
  const dir = budget.statusSnapshotDir;
  if (dir === undefined) {
    return defaultSnapshotDir(paths.kitHome);
  }
  return isAbsolute(dir) ? dir : join(paths.home, dir);
}

export function defaultSnapshotDir(kitHome: string): string {
  return join(kitHome, 'usage', 'live');
}

/** Every snapshot in a folder; other files and unreadable ones are skipped. */
export async function readSnapshots(files: Pick<Files, 'list' | 'read'>, dir: string): Promise<StatusSnapshot[]> {
  return (await readSnapshotFiles(files, dir)).map((each) => each.snapshot);
}

/**
 * Days a snapshot is kept after it was written: 8, as many as the usage files keep a day's totals. A
 * reading is taken by its snapshot's `ts` and its week resets at most 7 days later, so a snapshot older
 * than that holds no reading of the current week (`weekFoldOf` skips it), and a session that shows the
 * reading again after a pause needs no previous snapshot to date it.
 */
export const SNAPSHOT_DAYS_KEPT = 8;
/** At most one sweep of a folder per hour, so a status line redraw reads one small file, not the folder. */
export const SNAPSHOT_PRUNE_EVERY_MS = MS_PER_HOUR;
/** The file in a snapshot folder that holds when it was last swept, ISO 8601 UTC; not a `.json` name, so no reader takes it for a snapshot. */
export const SNAPSHOT_PRUNED_FILE = '.pruned';

/**
 * How long a write's temporary sibling stays in the folder: a write holds one for milliseconds, so one an hour old
 * was left by a write stopped before its rename, and no write will rename it.
 */
export const SNAPSHOT_TEMPORARY_KEPT_MS = MS_PER_HOUR;

/** Whether the folder was last swept within the hour before `now`, as its marker says; a missing, damaged or future time is not. */
function sweptRecently(marker: string | undefined, now: number): boolean {
  const at = marker === undefined ? Number.NaN : Date.parse(marker.trim());
  return at <= now && now - at < SNAPSHOT_PRUNE_EVERY_MS;
}

/**
 * Removes the folder's snapshots written more than `SNAPSHOT_DAYS_KEPT` days before `now` and the temporary
 * siblings its writes left (`SNAPSHOT_TEMPORARY_KEPT_MS`), and the summaries of usage pools no login has saved to in those
 * days, so the folder holds the sessions of the last 8 days,
 * not every session ever run, and every reader's walk of it stays bounded. It sweeps at most once an hour per
 * folder, claimed by stamping the marker file first (two status lines that sweep together remove the same files,
 * which is harmless); in between it reads only the marker. Other files, damaged snapshots among them, are left
 * alone. Returns how many files it removed: 0 when no sweep was due.
 */
export async function pruneSnapshots(files: Pick<Files, 'list' | 'read' | 'write' | 'remove' | 'modifiedAt'>, dir: string, now: number): Promise<number> {
  const marker = join(dir, SNAPSHOT_PRUNED_FILE);
  if (sweptRecently(await files.read(marker), now)) {
    return 0;
  }
  await files.write(marker, new Date(now).toISOString());
  return (await removeOldSnapshots(files, dir, now)) + (await removeLeftTemporaries(files, dir, now)) + (await removeIdlePoolSummaries(files, dir, now));
}

/** Removes the folder's snapshots written more than `SNAPSHOT_DAYS_KEPT` days before `now`; returns how many. */
async function removeOldSnapshots(files: Pick<Files, 'list' | 'read' | 'remove'>, dir: string, now: number): Promise<number> {
  const oldest = now - SNAPSHOT_DAYS_KEPT * MS_PER_DAY;
  let removed = 0;
  for (const { path, snapshot } of await readSnapshotFiles(files, dir)) {
    if (Date.parse(snapshot.ts) < oldest && (await files.remove(path))) {
      removed += 1;
    }
  }
  return removed;
}

/** Removes the folder's temporary siblings last changed more than `SNAPSHOT_TEMPORARY_KEPT_MS` before `now`; returns how many. */
function removeLeftTemporaries(files: AgedFiles, dir: string, now: number): Promise<number> {
  return removeUnchanged(files, dir, isTemporaryName, now - SNAPSHOT_TEMPORARY_KEPT_MS);
}

/**
 * Removes the summaries of usage pools last changed more than `SNAPSHOT_DAYS_KEPT` days before `now`; returns how many.
 * Both windows a pool's summary holds have reset by then, and while it stands the folder's readings that name no pool
 * count for no other login (`countedPoolsIn`), so a login no longer used would hold them out for good.
 */
function removeIdlePoolSummaries(files: AgedFiles, dir: string, now: number): Promise<number> {
  return removeUnchanged(files, dir, (name) => poolOfSummary(name) !== undefined, now - SNAPSHOT_DAYS_KEPT * MS_PER_DAY);
}

type AgedFiles = Pick<Files, 'list' | 'modifiedAt' | 'remove'>;

/** Removes the folder's files `picked` by name that last changed before `oldest`; returns how many. */
async function removeUnchanged(files: AgedFiles, dir: string, picked: (name: string) => boolean, oldest: number): Promise<number> {
  let removed = 0;
  for (const name of (await files.list(dir)).filter(picked)) {
    const path = join(dir, name);
    const changedAt = await files.modifiedAt(path);
    if (changedAt !== undefined && changedAt < oldest && (await files.remove(path))) {
      removed += 1;
    }
  }
  return removed;
}
