import { treeOf } from '../delivery/processes.ts';
import { launcherCensus, type Launcher } from './launcher-census.ts';
import type { ListedProcess, ProcessInfo, SessionProcessCheck } from './session-processes.ts';

/** A session's tab as its launcher tells it: the `teamrig launch` process `open` started, and the AI CLI it runs now. */
export interface LaunchedRun {
  readonly launcher: Launcher;
  /** The launcher's nearest descendant that is a host's session program (`isSessionProcess`). */
  readonly host: ProcessInfo;
}

/** The session a launcher must name: its id, and its team; a launcher naming no team (one before `--team`) counts for any. */
export interface LaunchedSession {
  readonly session: string;
  readonly team: string;
}

/**
 * Every tab of `who` that runs its AI CLI now, read from one process listing alone (T7569): each launcher of the
 * session, with the first host program in its tree, breadth first, so a `claude -p` the session ran is never taken for
 * the tab's own. Unlike the session's record, which the start hook writes, a launcher is there from the tab's first
 * moment, so a hook that timed out or never ran hides no tab. Earliest first: a start the listing does not give sorts
 * last, then by pid. A launcher whose AI CLI is not running (between two starts, or a step that refused) is left out.
 */
export function launchedRunsOf(listed: readonly ListedProcess[], who: LaunchedSession, isSessionProcess: SessionProcessCheck): readonly LaunchedRun[] {
  const rows = listed.map((entry) => ({ pid: entry.info.pid, parent: entry.info.parentPid, info: entry.info, ...(entry.startedMs === undefined ? {} : { startedMs: entry.startedMs }) }));
  const runs = launcherCensus(listed).launchers.flatMap((launcher): LaunchedRun[] => {
    if (launcher.session !== who.session || (launcher.team !== undefined && launcher.team !== who.team)) {
      return [];
    }
    const host = treeOf(launcher.pid, rows).find((row) => row.pid !== launcher.pid && isSessionProcess(row.info));
    return host === undefined ? [] : [{ launcher, host: host.info }];
  });
  return [...runs].sort(earliestFirst);
}

function earliestFirst(a: LaunchedRun, b: LaunchedRun): number {
  const at = (run: LaunchedRun): number => run.launcher.startedMs ?? Number.POSITIVE_INFINITY;
  return at(a) === at(b) ? a.launcher.pid - b.launcher.pid : at(a) - at(b);
}
