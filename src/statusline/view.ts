import { basename } from 'node:path';
import { paceLineOfWeek, type WeekWindow } from '../budget/pace.ts';
import type { StatusLineView, StatusSnapshot } from '../budget/snapshot.ts';
import { parseTeamWeek } from '../budget/team-week-summary.ts';
import type { StatusLineConfig } from '../config/types.ts';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import type { StatusLineMeeting } from '../meeting/status-line.ts';
import type { PaceContext } from './context.ts';
import type { Checkout } from './head-file.ts';

/**
 * How the status line turns a snapshot and what it read from the team into its view, shared by `teamrig statusline`
 * and its lean entry (entry.ts, T6808) so both print the same line. It imports little on purpose: the entry runs on
 * every refresh.
 */

/** What the status line reads beside the snapshot: the session's effort level, where the team's pace line stands, and an open meeting's mark. */
export interface StatusLineReading {
  readonly host: string | undefined;
  readonly effort: string | undefined;
  readonly pacePct: number | undefined;
  readonly meeting: StatusLineMeeting | undefined;
  readonly rush: string | undefined;
  /** Whether the session runs with teamrig's hooks off (restore/hooks-off.ts). */
  readonly hooksOff: boolean;
}

/**
 * Where the team's hooks last said the week resetting at `resetsAt` counts from, and its use there; undefined with no
 * file, one of another week, or one that names no start. A failed read is told through `warn`, never breaking the
 * status bar: it is caught here so it cannot read as a snapshot that was not saved.
 */
export async function keptWeekStart(files: Pick<Files, 'read'>, warn: (line: string) => void, path: string, resetsAt: number): Promise<Pick<WeekWindow, 'start' | 'startPct'> | undefined> {
  try {
    const text = await files.read(path);
    const kept = text === undefined ? undefined : parseTeamWeek(text);
    return kept?.resetsAt === resetsAt && kept.start !== undefined ? { start: kept.start, startPct: kept.startPct } : undefined;
  } catch (error) {
    warn(`teamrig statusline: the team's week was not read: ${errorMessage(error)}`);
    return undefined;
  }
}

/**
 * Where the team's pace line stands at `now` in the week the snapshot reads, when `show` asks for it, from the start
 * the team's hooks keep, as `teamrig budget` counts: undefined outside a team (no `pace`), with no week reading, or
 * once that week reset. Only the team's week file is read, not every team's config: too much for each tick.
 */
export async function pacePctOf(
  files: Pick<Files, 'read'>,
  warn: (line: string) => void,
  now: number,
  snapshot: StatusSnapshot,
  show: StatusLineConfig,
  pace: PaceContext | undefined,
): Promise<number | undefined> {
  const week = snapshot.rateLimits?.sevenDay ?? null;
  if (!show.pace || pace === undefined || week === null) {
    return undefined;
  }
  return paceLineOfWeek(week.resetsAt, pace.budget, now, await keptWeekStart(files, warn, pace.teamWeekPath, week.resetsAt));
}

/**
 * The session's reading and where the session in `dir` works, as far as `show` asks: the checkout is read only for a
 * branch it shows, and for the commit only on a detached HEAD.
 */
export function statusLineView(git: Checkout, dir: string, show: StatusLineConfig, reading: StatusLineReading): StatusLineView {
  // A branch read git did not answer shows nothing: the status line only shows it, so it never judges by it (T3384).
  const read = show.branch ? git.branch(dir) : undefined;
  const branch = read?.ok === true ? read.value : undefined;
  const commit = read?.ok === true && branch === undefined ? git.head(dir) : undefined;
  return {
    ...(reading.host === undefined ? {} : { host: reading.host }),
    ...(reading.effort === undefined ? {} : { effort: reading.effort }),
    ...(show.folder ? { folder: basename(dir) } : {}),
    ...(branch === undefined ? {} : { branch }),
    ...(commit === undefined ? {} : { commit }),
    ...(reading.pacePct === undefined ? {} : { pacePct: reading.pacePct }),
    ...(reading.meeting === undefined ? {} : { meeting: reading.meeting }),
    ...(reading.rush === undefined ? {} : { rush: reading.rush }),
    ...(reading.hooksOff ? { hooksOff: true } : {}),
  };
}
