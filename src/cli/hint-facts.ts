import type { DayPlan } from '../budget/pause.ts';
import type { WeekReading } from '../budget/week.ts';
import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import type { SessionProcesses } from '../open/session-processes.ts';
import { closedOf, SessionLog, type SessionLogFiles } from '../sessions/log.ts';
import { TabNeedStore, type TabNeed } from '../tabs/need.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The facts the feature hints read (src/composition/feature-hints.ts) that `check` does not hold for another flag
 * (T4584): each costs little, as `check` runs at every work block's start.
 */

/** The team's tabs whose AI CLI still runs: a tab file outlives a tab that was killed, and one with no process known tells nothing. */
export async function openTabsOf(
  runtime: Pick<CliRuntime, 'files'> & { readonly sessionProcesses: Pick<SessionProcesses, 'alive'> },
  paths: Pick<TeamPaths, 'tabs' | 'tabAsks'>,
): Promise<TabNeed[]> {
  const tabs = await new TabNeedStore(runtime.files, paths).readAll();
  return tabs.filter((tab) => tab.pid !== null && runtime.sessionProcesses.alive(tab.pid));
}

/**
 * The account's day, for the hint of the short day's pause; undefined while the week's readings do not give it. The
 * reading opens every session's usage store, so it is made only where that hint can show: with the budget on and the
 * pause off.
 */
export async function hintDayOf(
  config: Pick<KitConfig, 'budget'>,
  readWeek: () => Promise<Pick<WeekReading, 'allowancePct' | 'plannedPct'>>,
): Promise<DayPlan | undefined> {
  if (!config.budget.enabled || config.budget.pauseByPriority) {
    return undefined;
  }
  const { allowancePct, plannedPct } = await readWeek();
  return allowancePct === undefined || plannedPct === undefined ? undefined : { allowancePct, plannedPct };
}

/**
 * When teamrig closed each of the team's sessions that is still closed, in ms, for the hint of the reopen for a task due
 * today. The log is read only where that hint can show: with the team's wakes on, which that reopen needs, and the
 * reopen off.
 */
export async function closedSinceOf(
  files: SessionLogFiles,
  sessionLog: string,
  config: Pick<KitConfig, 'sessions' | 'wake' | 'open'>,
): Promise<ReadonlyMap<string, number>> {
  if (!config.wake.enabled || config.open.idle.reopenForDueToday) {
    return new Map();
  }
  const { records } = await new SessionLog(files, sessionLog).read();
  return new Map(
    config.sessions.flatMap((session): [string, number][] => {
      const close = closedOf(records, session);
      return close === undefined ? [] : [[session, Date.parse(close.at)]];
    }),
  );
}
