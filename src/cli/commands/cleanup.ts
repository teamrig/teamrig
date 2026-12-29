import { TimeZone } from '../../core/zone.ts';
import { launcherCensus, launchOf, type Launcher } from '../../open/launcher-census.ts';
import { lineageOf, type EndOutcome } from '../../open/session-processes.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { hostHoldsOf, type HostHold } from '../host-panes.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

const REASON_TEXT = { 'starter-gone': 'its terminal has ended', 'starter-reused': 'its terminal has ended and a later process holds its id' } as const;

/**
 * One census line: whether the launcher lost its tab, its session, when it started, what started it, and the terminal
 * host its session is recorded in. A host may start a pane through a process that ends, so there an ended starter
 * says nothing of the pane.
 */
function launcherLine(launcher: Launcher, hold: HostHold | undefined, zone: TimeZone): string {
  const started = launcher.startedMs === undefined ? 'start unknown' : `started ${zone.minute(new Date(launcher.startedMs))}`;
  const starter = `starter ${launcher.parentPid} ${launcher.parentName ?? '(gone)'}`;
  const facts = `pid ${launcher.pid} ${launcher.team ?? '?'}/${launcher.session}, ${started}, ${starter}`;
  if (launcher.orphaned === undefined) {
    return `LIVE ${facts}${hold?.kind === 'host' ? `, in the terminal host ${hold.host}` : ''}`;
  }
  switch (hold?.kind) {
    case undefined:
      return `ORPHANED ${facts}: ${REASON_TEXT[launcher.orphaned]}`;
    case 'host':
      return `HOSTED ${facts}: its starter has ended, but its pane is recorded in the terminal host ${hold.host}, so it is left running`;
    case 'unknown':
      return `KEPT ${facts}: its starter has ended, but whether a terminal host has its pane is not known (${hold.why}), so it is left running`;
  }
}

function endLine(launcher: Launcher, outcome: EndOutcome): string {
  switch (outcome.kind) {
    case 'ended':
      return `ENDED pid ${launcher.pid} ${launcher.session} and the processes it started`;
    case 'gone':
      return `GONE pid ${launcher.pid} ${launcher.session}: it had ended already`;
    case 'failed':
      return `FAILED pid ${launcher.pid} ${launcher.session}: ${outcome.error}`;
  }
}

/**
 * Ends one orphaned launcher, after checking that its id still holds the very process the census saw: the same
 * session's launch, the same starter, and, where the listing gives starts (Windows), the same start. Between the
 * census and the end the id may have gone to another process, even to a reopened tab of the same session, which is
 * then left alone (`gone`). A start that cannot be re-read ends nothing (`failed`).
 */
async function endOrphan(runtime: CliRuntime, launcher: Launcher): Promise<EndOutcome> {
  const now = await runtime.sessionProcesses.describe(launcher.pid);
  if (now === undefined || now.parentPid !== launcher.parentPid || launchOf(now.name, now.commandLine)?.session !== launcher.session) {
    return { kind: 'gone' };
  }
  if (launcher.startedMs !== undefined) {
    const listed = await runtime.sessionProcesses.list();
    if (listed === undefined) {
      return { kind: 'failed', error: 'its start could not be re-read, so it was left running' };
    }
    if (listed.find((entry) => entry.info.pid === launcher.pid)?.startedMs !== launcher.startedMs) {
      return { kind: 'gone' };
    }
  }
  return runtime.sessionProcesses.end(launcher.pid, 'force');
}

/**
 * `cleanup launchers [--yes]`: lists every `teamrig launch` process on this host (each tab's root, which runs and
 * restarts its Claude Code), and which lost their tab: the terminal that started them has ended. Without --yes it
 * only prints the census and ends nothing; with --yes it ends each orphaned one and what it started. Its own tab's
 * launcher is never offered, nor one whose session a team's record has in a terminal host, or may have where a record
 * does not read. Exit 0, or 1 when the processes cannot be listed or an end failed.
 */
export async function cleanupLaunchers(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const listed = await runtime.sessionProcesses.list();
  if (listed === undefined) {
    runtime.out.stderr("FAILED the host's processes could not be listed, so nothing was read or ended");
    return EXIT.failed;
  }
  const own = new Set(lineageOf(runtime.pid, listed).map((info) => info.pid));
  const census = launcherCensus(listed, own);
  const holdOf = await hostHoldsOf(runtime);
  const zone = TimeZone.of(runtime.timeZone) ?? TimeZone.UTC;
  for (const launcher of census.launchers) {
    runtime.out.stdout(launcherLine(launcher, holdOf(launcher), zone));
  }
  const orphans = census.launchers.filter((launcher) => launcher.orphaned !== undefined && holdOf(launcher) === undefined);
  const left = census.orphaned - orphans.length;
  runtime.out.stdout(`${census.launchers.length} launcher(s), ${orphans.length} orphaned${left === 0 ? '' : `, ${left} left running`}`);
  if (!args.switches.has('yes')) {
    if (orphans.length > 0) {
      runtime.out.stdout(`DRY RUN ended nothing; run it again with --yes to end the ${orphans.length} orphaned`);
    }
    return EXIT.ok;
  }
  let failed = false;
  for (const launcher of orphans) {
    const outcome = await endOrphan(runtime, launcher);
    failed ||= outcome.kind === 'failed';
    runtime.out.stdout(endLine(launcher, outcome));
  }
  return failed ? EXIT.failed : EXIT.ok;
}
