import type { Files } from '../core/files.ts';
import type { LimitSpan } from '../register/stats.ts';
import type { WeekWindow } from './pace.ts';
import { teamShareOf, type TeamsOnAccount } from './parts.ts';
import type { UsageState } from './store.ts';
import { keepSummaryFile, summaryMinute, summaryPct } from './summary-file.ts';
import { formatTeamWeek, parseTeamWeek, TEAM_WEEK_FORMAT, type NamedTeamWeek, type TeamWeekSummary } from './team-week-summary.ts';
import { wSince } from './week.ts';

/** What the team's week summary is read from: the week as the budget hooks read it, and the team's own stores. */
export interface TeamWeekInput {
  /** The team's Claude account (src/budget/account.ts `accountsOf`), which the summary names. */
  readonly account: string;
  readonly window: WeekWindow | undefined;
  /** The account's use of the week, in percent. */
  readonly usedPct: number | undefined;
  /** The account's use as the week's stop reads it (src/budget/week.ts `WeekReading.stopUsedPct`); undefined with `usedPct`. */
  readonly stopUsedPct: number | undefined;
  /** W per percent of the week's use so far (src/budget/week.ts `WeekReading.usedWPerPct`), so the teams' parts add up to the account's use. */
  readonly wPerPct: number | undefined;
  readonly targetPct: number;
  /** This home's part of what the account has left of the week, in % (`budget.homePartPct`): the teams split only that part of what is left. */
  readonly homePartPct: number;
  /** The team's sessions' usage stores only, never the outside one. */
  readonly states: readonly UsageState[];
  /** The team and the other teams on its account, which split what the account has left (`teamShareOf`). */
  readonly teams: TeamsOnAccount;
  /** The stretches the account's week sat at its usage limit (budget/team-week.ts `TeamWeekReading`). */
  readonly limits: readonly LimitSpan[];
  readonly now: number;
}

/**
 * The team's week summary (src/budget/team-week-summary.ts): its sessions' W since the week began at the week's used
 * rate (`wPerPct`), and that plus its part of what the account has left to the target (the split as is, as a surplus reads it: no day's
 * funding), on the team's account; undefined while the week, its use or the rate is unknown.
 */
export function teamWeekSummaryOf(input: TeamWeekInput): NamedTeamWeek | undefined {
  const { window, usedPct, wPerPct, now } = input;
  if (window === undefined || usedPct === undefined || wPerPct === undefined || wPerPct <= 0) {
    return undefined;
  }
  const teamUsedPct = wSince(input.states, window.start, now) / wPerPct;
  const leftPct = teamShareOf((Math.max(0, input.targetPct - usedPct) * input.homePartPct) / 100, input.teams.split, input.teams.others);
  return {
    account: input.account,
    usedPct: summaryPct(teamUsedPct),
    plannedPct: summaryPct(teamUsedPct + leftPct),
    accountUsedPct: summaryPct(usedPct),
    stopUsedPct: summaryPct(input.stopUsedPct ?? usedPct),
    resetsAt: window.reset,
    start: window.start,
    startPct: summaryPct(window.startPct),
    at: summaryMinute(now),
    limits: input.limits,
  };
}

/** Writes the team's week summary at `path` when that changes it, as every week summary is kept (`keepSummaryFile`); returns whether it wrote. */
export async function keepTeamWeek(files: Pick<Files, 'read' | 'write'>, path: string, summary: NamedTeamWeek): Promise<boolean> {
  return keepSummaryFile(files, path, formatTeamWeek(summary), TEAM_WEEK_FORMAT);
}

/** The team's week summary at `path`; undefined with no file, or one damaged or in a format this teamrig cannot read. */
export async function readTeamWeek(files: Pick<Files, 'read'>, path: string): Promise<TeamWeekSummary | undefined> {
  const text = await files.read(path);
  return text === undefined ? undefined : parseTeamWeek(text);
}

/**
 * Whether the week's stop (`weekStopOf`, src/budget/holds.ts, T5393) may hold the team now, from its kept week summary
 * at `path`: the account's use as the stop reads it (`stopUsedPct`, T6258) at or past `targetPct` before the summary's
 * reset. It is the one-file check that spares a p0 wake the full budget reading, which takes thousands of file reads;
 * with no summary it cannot tell, so it says true and the full reading decides.
 */
export async function mayWeekStopHold(files: Pick<Files, 'read'>, path: string, targetPct: number, now: number): Promise<boolean> {
  const summary = await readTeamWeek(files, path);
  return summary === undefined || ((summary.stopUsedPct ?? summary.accountUsedPct) >= targetPct && now < summary.resetsAt);
}
