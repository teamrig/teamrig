import { join, resolve } from 'node:path';
import { TimeZone } from '../../core/zone.ts';
import { claimsDirOf, listClaims } from '../../delivery/claims.ts';
import { parseRunRecord, RUN_RECORD_SUFFIX } from '../../delivery/detached-runs.ts';
import { detachedDirOf } from '../../delivery/places.ts';
import { launchOf, type Launcher } from '../../open/launcher-census.ts';
import type { Runaway } from '../../open/runaway-census.ts';
import { lineageOf, type EndOutcome, type ListedProcess } from '../../open/session-processes.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf } from '../kit.ts';
import { leftBecause, readRunaways, runawayOwner, runawayText } from '../runaway-reading.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { loadTree, type KitTree } from '../tree.ts';
import { cleanupCensus, dispatcherStand, inScope, ownerText, scopeOf, type CensusRow, type FolderFacts } from './cleanup-census.ts';
import { DISPATCHER_NEXT, DISPATCHER_RECORD, isDispatcherLine, parseDispatcher } from './queue-dispatch.ts';

const STATE_WORD = { live: 'LIVE', stale: 'STALE', holds: 'HOLDS' } as const;

/** One census line: its state, kind, pid, whose it is, its start and why it stands so; "(not yours)" outside the caller's scope. */
export function censusLine(row: CensusRow, zone: TimeZone, yours: boolean): string {
  const started = row.startedMs === undefined ? 'start unknown' : `started ${zone.minute(new Date(row.startedMs))}`;
  return `${STATE_WORD[row.state]} ${row.kind} pid ${row.pid} ${ownerText(row.owner)}, ${started}: ${row.reason}${yours ? '' : ' (not yours)'}`;
}

/** How a stop went: the end's own outcome, or kept when its re-check found it no longer one to stop. */
type StopOutcome = EndOutcome | { readonly kind: 'kept'; readonly why: string };

function stopLine(row: CensusRow, outcome: StopOutcome): string {
  const who = `pid ${row.pid} ${ownerText(row.owner)} ${row.kind}`;
  switch (outcome.kind) {
    case 'ended':
      return `ENDED ${who} and the processes it started`;
    case 'gone':
      return `GONE ${who}: it had ended already`;
    case 'failed':
      return `FAILED ${who}: ${outcome.error}`;
    case 'kept':
      return `KEPT ${who}: ${outcome.why}`;
  }
}

/** The dispatcher pid a record in the detached folder names, or undefined: a torn or missing record names none. */
async function namedPid(runtime: CliRuntime, dir: string, name: string): Promise<number | undefined> {
  const text = await runtime.files.read(join(dir, name));
  return text === undefined ? undefined : parseDispatcher(text)?.pid;
}

/** The pids holding a step of the detached folder: each run record's, and each claim's. */
async function stepHolders(runtime: CliRuntime, dir: string): Promise<Set<number>> {
  const holders = new Set<number>();
  for (const name of await runtime.files.list(dir)) {
    if (name.endsWith(RUN_RECORD_SUFFIX)) {
      const text = await runtime.files.read(join(dir, name));
      const record = text === undefined ? undefined : parseRunRecord(text);
      if (record !== undefined) {
        holders.add(record.pid);
      }
    }
  }
  for (const { claim } of await listClaims(runtime.files, claimsDirOf(dir))) {
    holders.add(claim.pid);
  }
  return holders;
}

/** What each detached folder of the kit home's teams says of the dispatchers; teams sharing a folder read it once. */
async function foldersOf(runtime: CliRuntime, loaded: KitTree): Promise<FolderFacts[]> {
  const shared = new Map<string, { readonly dir: string; readonly teams: string[] }>();
  for (const [team, { kit, config }] of loaded.teams) {
    const dir = detachedDirOf(config.delivery, kit.paths);
    const place = shared.get(resolve(dir)) ?? { dir, teams: [] };
    place.teams.push(team);
    shared.set(resolve(dir), place);
  }
  const facts: FolderFacts[] = [];
  for (const { dir, teams } of shared.values()) {
    const named = [await namedPid(runtime, dir, DISPATCHER_RECORD), await namedPid(runtime, dir, DISPATCHER_NEXT)].filter((pid) => pid !== undefined);
    facts.push({ dir, teams, named: new Set(named), holders: await stepHolders(runtime, dir) });
  }
  return facts;
}

/**
 * Whether the id still holds the very process the census saw, by its listed start where the listing gives one
 * (Windows): `gone` when another process took it, undefined when it does.
 */
function startChanged(row: CensusRow, listed: readonly ListedProcess[]): StopOutcome | undefined {
  return row.startedMs === undefined || listed.find((entry) => entry.info.pid === row.pid)?.startedMs === row.startedMs ? undefined : { kind: 'gone' };
}

/**
 * The launcher's re-check before its end: its id still runs the same session's launch under the same starter, so an
 * id another process, even a reopened tab of that session, took is left alone.
 */
async function launcherChanged(runtime: CliRuntime, launcher: Launcher): Promise<StopOutcome | undefined> {
  const now = await runtime.sessionProcesses.describe(launcher.pid);
  const same = now !== undefined && now.parentPid === launcher.parentPid && launchOf(now.name, now.commandLine)?.session === launcher.session;
  return same ? undefined : { kind: 'gone' };
}

/**
 * The dispatcher's re-check before its end: its id still runs a dispatcher, and the folders, read again, still let it
 * be stopped: never once it holds a step or runs a process; for a stale one, only while no folder names it.
 */
async function dispatcherChanged(runtime: CliRuntime, loaded: KitTree, row: CensusRow, own: ReadonlySet<number>, listed: readonly ListedProcess[]): Promise<StopOutcome | undefined> {
  const now = await runtime.sessionProcesses.describe(row.pid);
  if (now === undefined || !isDispatcherLine(now.commandLine)) {
    return { kind: 'gone' };
  }
  const stand = dispatcherStand(row.pid, row.startedMs, { listed, own, folders: await foldersOf(runtime, loaded), unread: [...loaded.leftOut.keys()], nowMs: runtime.clock.now() });
  return stand.state === 'holds' || (row.state === 'stale' && stand.state !== 'stale') ? { kind: 'kept', why: stand.reason } : undefined;
}

/** Ends one row by force, with what it started, once its re-checks pass. */
async function stop(runtime: CliRuntime, loaded: KitTree, row: CensusRow, own: ReadonlySet<number>): Promise<StopOutcome> {
  const listed = await runtime.sessionProcesses.list();
  if (listed === undefined) {
    return { kind: 'failed', error: 'the processes could not be listed again, so it was left running' };
  }
  const changed = row.launcher === undefined ? await dispatcherChanged(runtime, loaded, row, own, listed) : await launcherChanged(runtime, row.launcher);
  return changed ?? startChanged(row, listed) ?? (await runtime.sessionProcesses.end(row.pid, 'force'));
}

function pidOf(args: ParsedArgs): number | undefined {
  const text = args.flags.get('pid');
  if (text === undefined) {
    return undefined;
  }
  const pid = Number(text);
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new UsageError(`--pid "${text}" is not a process id`);
  }
  return pid;
}

/** Why the row --pid names is not the caller's to stop, or undefined when it is. */
function refusalOf(row: CensusRow, yours: boolean): string | undefined {
  if (row.own) {
    return `pid ${row.pid} runs this very command`;
  }
  if (row.state === 'holds') {
    return `pid ${row.pid}: ${row.reason}`;
  }
  return yours ? undefined : `pid ${row.pid} is ${ownerText(row.owner)}'s, not in your scope`;
}

function finish(runtime: CliRuntime, outcomes: readonly (readonly [CensusRow, StopOutcome])[]): ExitCode {
  for (const [row, outcome] of outcomes) {
    runtime.out.stdout(stopLine(row, outcome));
  }
  return outcomes.some(([, outcome]) => outcome.kind === 'failed') ? EXIT.failed : EXIT.ok;
}

/**
 * `cleanup [--yes] [--pid <n>]`: lists every teamrig process on this host, each launcher (a tab's root, stale once its
 * terminal ended) and each queue dispatcher (stale once no team's detached folder names it), whose each is, and which
 * are the caller's to stop: a team's lead its whole team's and the teams' below, a sub-lead its group's launchers,
 * anyone else its own. Without --yes it ends nothing; --yes ends each stale one in scope; --pid ends that one in scope
 * even when live. A dispatcher holding a step, and the caller's own lineage, are never ended. Every end re-checks
 * first. Exit 0, 1 when the processes cannot be listed or an end failed, 2 on a refused --pid.
 */
export async function cleanup(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const named = callerOf(args.flags, runtime.env);
  const pid = pidOf(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const caller = sessionIdOf(await rosterOf(runtime, kit, config), named);
  const loaded = await loadTree(runtime);
  const scope = scopeOf(caller, kit.paths.team, config, loaded.tree);
  const listed = await runtime.sessionProcesses.list();
  if (listed === undefined) {
    runtime.out.stderr("FAILED the host's processes could not be listed, so nothing was read or ended");
    return EXIT.failed;
  }
  const own = new Set(lineageOf(runtime.pid, listed).map((info) => info.pid));
  const rows = cleanupCensus({ listed, own, folders: await foldersOf(runtime, loaded), unread: [...loaded.leftOut.keys()], nowMs: runtime.clock.now() });
  const yours = (row: CensusRow): boolean => inScope(row.owner, scope);
  const zone = TimeZone.of(runtime.timeZone) ?? TimeZone.UTC;
  for (const row of rows) {
    runtime.out.stdout(censusLine(row, zone, yours(row)));
  }
  const stale = rows.filter((row) => row.state === 'stale' && !row.own);
  const toStop = stale.filter(yours);
  runtime.out.stdout(`${rows.length} teamrig process(es), ${stale.length} stale, ${toStop.length} of them yours to stop`);
  if (pid !== undefined) {
    const row = rows.find((candidate) => candidate.pid === pid);
    if (row === undefined) {
      throw new RefusedError(`pid ${pid} is no teamrig launcher or dispatcher of this host`);
    }
    const refusal = refusalOf(row, yours(row));
    if (refusal !== undefined) {
      throw new RefusedError(refusal);
    }
    return finish(runtime, [[row, await stop(runtime, loaded, row, own)]]);
  }
  if (!args.switches.has('yes')) {
    if (toStop.length > 0) {
      runtime.out.stdout(`DRY RUN ended nothing; run it again with --yes to end the ${toStop.length} stale`);
    }
    return EXIT.ok;
  }
  const outcomes: [CensusRow, StopOutcome][] = [];
  for (const row of toStop) {
    outcomes.push([row, await stop(runtime, loaded, row, own)]);
  }
  return finish(runtime, outcomes);
}

/**
 * Whether `now` is the very process `was` listed: the same program and command line, the same start where the listing
 * gives one (Windows), and an age that has not gone down where it gives that (`ps`), as a later process with its id is younger.
 */
function isSameProcess(was: ListedProcess, now: ListedProcess | undefined): boolean {
  return (
    now !== undefined &&
    now.info.name === was.info.name &&
    now.info.commandLine === was.info.commandLine &&
    now.startedMs === was.startedMs &&
    (was.ageMs === undefined || (now.ageMs !== undefined && now.ageMs >= was.ageMs))
  );
}

/** The processes below the runaway's root on the way to each hot one, topmost first: on POSIX an end signals one process, and any of them may be the loop. */
function belowRoot({ root, hot }: Runaway, listed: readonly ListedProcess[]): readonly ListedProcess[] {
  const byPid = new Map(listed.map((entry) => [entry.info.pid, entry]));
  const pids = new Set<number>();
  for (const { info } of hot) {
    const line = lineageOf(info.pid, listed).map(({ pid }) => pid);
    line.slice(0, line.indexOf(root.info.pid)).reverse().forEach((pid) => pids.add(pid));
  }
  return [...pids].flatMap((pid) => byPid.get(pid) ?? []);
}

/** Ends `target` once a fresh listing shows its id still holds it, and, with `sameStarter`, that it still has the starter it had. */
async function endListed(runtime: CliRuntime, target: ListedProcess, sameStarter: boolean): Promise<EndOutcome> {
  const { pid, parentPid } = target.info;
  const listed = await runtime.sessionProcesses.list();
  if (listed === undefined) {
    return { kind: 'failed', error: `pid ${pid} could not be re-read, so it was left running` };
  }
  const now = listed.find((entry) => entry.info.pid === pid);
  if (!isSameProcess(target, now) || (sameStarter && now?.info.parentPid !== parentPid)) {
    return { kind: 'gone' };
  }
  const outcome = await runtime.sessionProcesses.end(pid, 'force');
  return outcome.kind === 'failed' ? { kind: 'failed', error: `pid ${pid}: ${outcome.error}` } : outcome;
}

/**
 * Ends one runaway, its root first, so no loop above a hot process starts the next one. On Windows the root's end takes
 * the rest along; elsewhere each process below it is ended too, and its starter is not compared, as it changes once the
 * one above it ends. A root that is gone ends nothing: what it left is read afresh by the next run.
 */
async function endRunaway(runtime: CliRuntime, runaway: Runaway, listed: readonly ListedProcess[]): Promise<EndOutcome> {
  const ended = await endListed(runtime, runaway.root, true);
  if (ended.kind !== 'ended') {
    return ended;
  }
  for (const target of belowRoot(runaway, listed)) {
    const outcome = runtime.sessionProcesses.alive(target.info.pid) ? await endListed(runtime, target, false) : ended;
    if (outcome.kind === 'failed') {
      return outcome;
    }
  }
  return ended;
}

function runawayEndLine({ root: { info } }: Runaway, outcome: EndOutcome): string {
  switch (outcome.kind) {
    case 'ended':
      return `ENDED pid ${info.pid} ${info.name} and the processes it started`;
    case 'gone':
      return `GONE pid ${info.pid} ${info.name}: it had ended already`;
    case 'failed':
      return `FAILED pid ${info.pid} ${info.name}: ${outcome.error}`;
  }
}

/**
 * `cleanup runaway [--yes] [--session <id>]`: lists the processes on this host that used over `register.check.runawayCpuMinutes` of CPU
 * time and hang under an AI CLI, under a shell whose starter is gone or under no starter at all, no queued step among
 * them. Without --yes it ends nothing; with --yes it ends each one in the caller's scope, the one `cleanup` weighs, and what
 * that one started: a session's is the one whose launcher runs its AI CLI, an orphaned shell's the root lead's. One under
 * an AI CLI no launcher runs, or whose own starter is gone, is told and never ended. The line this command itself runs on is never offered. Exit 0, or 1 when the runaways cannot be told or an
 * end failed. A limit of 0 reads nothing.
 */
export async function cleanupRunaway(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const named = callerOf(args.flags, runtime.env);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const caller = sessionIdOf(await rosterOf(runtime, kit, config), named);
  const cpuMinutes = config.register.check.runawayCpuMinutes;
  if (cpuMinutes === 0) {
    runtime.out.stdout('register.check.runawayCpuMinutes is 0, so no process counts as a runaway: nothing was read or ended');
    return EXIT.ok;
  }
  const loaded = await loadTree(runtime);
  const reading = await readRunaways(runtime, loaded, cpuMinutes);
  if (reading.kind === 'failed') {
    runtime.out.stderr(`FAILED ${reading.why}, so nothing was ended`);
    return EXIT.failed;
  }
  const { runaways, listed } = reading;
  const scope = scopeOf(caller, kit.paths.team, config, loaded.tree);
  const yours = (runaway: Runaway): boolean => {
    const owner = runawayOwner(runaway);
    return owner !== undefined && inScope(owner, scope);
  };
  for (const runaway of runaways) {
    const left = leftBecause(runaway);
    runtime.out.stdout(`RUNAWAY ${runawayText(runaway)}${left === undefined ? (yours(runaway) ? '' : ' (not yours)') : `; left alone, as ${left}`}`);
  }
  const toEnd = runaways.filter((runaway) => runaway.endable && yours(runaway));
  runtime.out.stdout(`${runaways.length} runaway(s) over ${cpuMinutes} min of CPU, ${toEnd.length} of them yours to end`);
  if (!args.switches.has('yes')) {
    if (toEnd.length > 0) {
      runtime.out.stdout(`DRY RUN ended nothing; run it again with --yes to end the ${toEnd.length}`);
    }
    return EXIT.ok;
  }
  let failed = false;
  for (const runaway of toEnd) {
    const outcome = await endRunaway(runtime, runaway, listed);
    failed ||= outcome.kind === 'failed';
    runtime.out.stdout(runawayEndLine(runaway, outcome));
  }
  return failed ? EXIT.failed : EXIT.ok;
}
