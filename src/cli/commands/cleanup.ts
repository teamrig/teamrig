import { join, resolve } from 'node:path';
import { TimeZone } from '../../core/zone.ts';
import { claimsDirOf, listClaims } from '../../delivery/claims.ts';
import { parseRunRecord, RUN_RECORD_SUFFIX } from '../../delivery/detached-runs.ts';
import { detachedDirOf } from '../../delivery/places.ts';
import { launchOf, type Launcher } from '../../open/launcher-census.ts';
import { lineageOf, type EndOutcome, type ListedProcess } from '../../open/session-processes.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf } from '../kit.ts';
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
  const yours = (row: CensusRow): boolean => inScope(row, scope);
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
