import type { TeamPaths } from '../core/home.ts';
import { endAndWait, endTab } from '../open/end-tab.ts';
import { launchedRunsOf, type LaunchedRun } from '../open/launched-runs.ts';
import { sessionProcessCheckOf } from './host.ts';
import { enderOf } from './idle-check.ts';
import { liveRunOf } from './live-run.ts';
import type { CliRuntime } from './runtime.ts';

/** What finding a session's second tabs reads: its record, the processes and the hosts' programs. */
type SecondTabRuntime = Parameters<typeof liveRunOf>[0];

/**
 * Every tab of session `id`, of team `paths.team` whose sessions are `ids`, beyond the one it runs in (`liveRunOf`):
 * each a launcher whose AI CLI runs outside that run's tree (T7569). None while the system cannot tell whether the
 * session runs, so no tab is taken for a second one by a look that failed; undefined when the processes cannot be
 * listed.
 */
export async function secondTabsOf(runtime: SecondTabRuntime, paths: Pick<TeamPaths, 'sessions' | 'team'>, ids: readonly string[], id: string): Promise<readonly LaunchedRun[] | undefined> {
  const listed = await runtime.sessionProcesses.list();
  if (listed === undefined) {
    return undefined;
  }
  const tabs = launchedRunsOf(listed, { session: id, team: paths.team }, sessionProcessCheckOf(runtime));
  // With no launched tab, nothing is second: the record's run is left unread, as close reads it later or not at all.
  if (tabs.length === 0) {
    return [];
  }
  const look = await liveRunOf(runtime, paths, ids, id);
  if (look.kind !== 'running') {
    return [];
  }
  const { run } = look;
  return tabs.filter((tab) => tab.host.pid !== run.pid && !run.tree.has(tab.host.pid));
}

/**
 * Ends a second tab: its keep-shell (`open.tabShell`) when it has one, then its launcher, asked then forced (`endTab`), which on Windows ends the tab's whole tree; then its AI CLI if it
 * outlived that, as where an end reaches the launcher alone. Why it failed, or undefined once both are gone.
 */
export async function endSecondTab(runtime: CliRuntime, tab: LaunchedRun): Promise<string | undefined> {
  const ender = enderOf(runtime);
  const launcher = await endTab(ender, tab.launcher.pid, tab.launcher.pid);
  if (launcher !== undefined) {
    return launcher;
  }
  return runtime.sessionProcesses.alive(tab.host.pid) ? endAndWait(ender, tab.host.pid, tab.host.pid) : undefined;
}

/** How a second tab reads in close's lines: its launcher and the AI CLI it runs. */
export function secondTabText(tab: LaunchedRun): string {
  return `launcher ${tab.launcher.pid} (AI CLI process ${tab.host.pid})`;
}
