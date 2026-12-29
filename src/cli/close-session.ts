import type { Roster } from '../config/roster.ts';
import type { KitConfig } from '../config/types.ts';
import { errorMessage } from '../core/guards.ts';
import { resolveKitHome, type TeamPaths } from '../core/home.ts';
import { plainLine } from '../core/printable.ts';
import { endAndWait, tabProcessOf } from '../open/end-tab.ts';
import { closeHosted } from '../open/host-open.ts';
import type { HostSession } from '../open/host-panes.ts';
import { RestoreRegistry, restoreSessionsDir } from '../restore/registry.ts';
import { CloseMarks } from '../sessions/close-mark.ts';
import { SessionLog, type CloseRecord } from '../sessions/log.ts';
import { TabNeedStore } from '../tabs/need.ts';
import { hostPanesOf } from './host-panes.ts';
import { hostOpenDepsOf } from './host-sessions.ts';
import { enderOf, type Closable } from './idle-check.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';
import { secondTabsOf } from './second-tabs.ts';

/** One close: the session, who closes it, and what its verdict found closable. */
export interface Closing {
  readonly id: string;
  readonly by: string;
  readonly closable: Closable;
}

/**
 * Ends a closable session's Claude Code and its tab (asked, then forced: up to about 20 s) and logs the close in
 * `state/session-log.jsonl`, which `teamrig open` resumes from; why it was not closed, or undefined once it is. It
 * drops the session's restore entry too, as an end Claude Code records itself does: ending the tab leaves Claude Code
 * no time to record one, so a reboot's restore would take the closed session for one the shutdown killed (T1425).
 *
 * It marks the close before the end (src/sessions/close-mark.ts), so the tab's launcher, which sees the AI CLI gone
 * first, closes the tab instead of leaving it on screen as failed (T8281). An end reported failed whose AI CLI is gone
 * all the same is a close like any other.
 *
 * A pane it has in an outside terminal host is closed by the team's record once its process is gone.
 */
export async function closeSession(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, config: KitConfig, roster: Pick<Roster, 'ids'>, closing: Closing): Promise<string | undefined> {
  const { id, closable } = closing;
  const { claude: cli } = closable;
  const { paths } = kit;
  const hosted = await hostedBeforeClose(runtime, paths, roster.ids, id);
  const ender = enderOf(runtime);
  const target = await tabProcessOf(ender, cli);
  const marks = new CloseMarks(runtime.files, paths);
  await markClose(runtime, marks, closeRecordOf(runtime, closing));
  const problem = await endAndWait(ender, target, cli.pid);
  if (problem !== undefined && runtime.sessionProcesses.alive(cli.pid)) {
    await dropMark(runtime, marks, id);
    return problem;
  }
  await new SessionLog(runtime.files, paths.sessionLog).append(closeRecordOf(runtime, closing));
  await dropMark(runtime, marks, id);
  await dropRestoreEntry(runtime, id, closable.record.hostSession);
  await dropTabFile(runtime, paths, id, cli.pid);
  await closeHostPane(runtime, paths, config, id, hosted);
  return undefined;
}

/** The close as the session log says it, stamped now. */
function closeRecordOf(runtime: CliRuntime, { id, by, closable }: Closing): CloseRecord {
  return {
    kind: 'close',
    session: id,
    by,
    at: new Date(runtime.clock.now()).toISOString(),
    hostSession: closable.record.hostSession,
    idleMinutes: closable.idleMinutes,
    freedMb: closable.heldMb,
    folder: closable.folder,
    ...(closable.resumeStalled ? { resumeStalled: true } : {}),
  };
}

/** Marks the close to come; a failure only warns, as the launcher still looks for the logged close. */
async function markClose(runtime: CliRuntime, marks: CloseMarks, close: CloseRecord): Promise<void> {
  try {
    await marks.write(close);
  } catch (error) {
    runtime.out.stderr(`WARN the close of ${close.session} was not marked, so its tab may stay open as failed: ${errorMessage(error)}`);
  }
}

/** Drops the mark; a failure only warns, as a mark left behind explains no end once it is old. */
async function dropMark(runtime: CliRuntime, marks: CloseMarks, id: string): Promise<void> {
  try {
    await marks.drop(id);
  } catch (error) {
    runtime.out.stderr(`WARN the close mark of ${id} was not dropped: ${errorMessage(error)}`);
  }
}

/** What the record of host panes says of a session about to close: nothing, what it holds, or why its pane is left. */
type HostedClose = { readonly kind: 'none' } | { readonly kind: 'held'; readonly held: HostSession } | { readonly kind: 'left'; readonly why: string };

/**
 * Read before the session's process ends, while a second run of it can still be told from the one that ends: such a run
 * may be the one in the recorded pane, and closing that pane would end it.
 */
async function hostedBeforeClose(runtime: CliRuntime, paths: TeamPaths, ids: readonly string[], id: string): Promise<HostedClose> {
  const record = await hostPanesOf(runtime, paths).read();
  if (record.kind === 'unreadable') {
    return { kind: 'left', why: plainLine(record.why) };
  }
  const held = record.sessions.get(id);
  if (held === undefined) {
    return { kind: 'none' };
  }
  const seconds = await secondTabsOf(runtime, paths, ids, id);
  if (seconds === undefined) {
    return { kind: 'left', why: "this computer's processes could not be listed, so whether it runs a second time, in that pane, is not known" };
  }
  return seconds.length === 0 ? { kind: 'held', held } : { kind: 'left', why: 'it runs a second time, which may be in that pane' };
}

/** Closes a closed session's pane in its host; what did not go only warns, as the session is closed and logged by then. */
async function closeHostPane(runtime: CliRuntime, paths: TeamPaths, config: KitConfig, id: string, hosted: HostedClose): Promise<void> {
  if (hosted.kind === 'left') {
    runtime.out.stderr(`WARN a pane of ${id} may still stand in a terminal host: ${hosted.why}`);
  }
  if (hosted.kind === 'held') {
    const notes = await closeHosted(hostOpenDepsOf(runtime, paths, config), { team: paths.team, session: id }, hosted.held);
    notes.forEach((note) => runtime.out.stderr(`WARN ${id} is closed; ${plainLine(note)}`));
  }
}

/**
 * Removes the closed session's tab file, as its session's end would: the end leaves the AI CLI no time to run that
 * hook, so the file went on naming the ended process as working or ready, and the pane drew a closed session as live
 * (T7746). A failure only warns, as the session is closed and logged by then.
 */
async function dropTabFile(runtime: CliRuntime, paths: Pick<TeamPaths, 'tabs'>, id: string, pid: number): Promise<void> {
  try {
    await new TabNeedStore(runtime.files, paths).removeOf(id, pid);
  } catch (error) {
    runtime.out.stderr(`WARN the tab file of ${id} was not dropped, so the pane may still show it open: ${errorMessage(error)}`);
  }
}

/** Takes a closed session off the restore registry; a failure only warns, as the session is closed and logged by then. */
async function dropRestoreEntry(runtime: CliRuntime, id: string, hostSession: string): Promise<void> {
  try {
    await new RestoreRegistry(runtime.files, restoreSessionsDir(resolveKitHome(runtime.env, runtime.userHome))).remove(hostSession);
  } catch (error) {
    runtime.out.stderr(`WARN the restore entry of ${id} was not dropped, so a reboot's restore may reopen it: ${errorMessage(error)}`);
  }
}
