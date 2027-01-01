import { LeadTree } from '../../config/lead-tree.ts';
import type { TeamTree } from '../../config/tree.ts';
import type { KitConfig } from '../../config/types.ts';
import { launcherCensus, type Launch, type Launcher, type OrphanReason } from '../../open/launcher-census.ts';
import type { ListedProcess } from '../../open/session-processes.ts';
import { isDispatcherLine } from './queue-dispatch.ts';

/**
 * A dispatcher started this long ago or less may not have written its record yet (it writes it once it holds the
 * folder, or waits to take it over), so the census never calls it stale.
 */
export const DISPATCHER_SETTLE_MS = 30_000;

/** What one detached folder says of the dispatchers: who holds it or waits to, and who holds a step of it. */
export interface FolderFacts {
  readonly dir: string;
  /** The teams whose `delivery.dir` puts their detached folder here: teams may share one. */
  readonly teams: readonly string[];
  /** The dispatchers its records name: the holder (`dispatcher.json`) and the one waiting to take over (`dispatcher.next.json`). */
  readonly named: ReadonlySet<number>;
  /** The dispatchers holding a step of it: a run record's or a claim's pid. */
  readonly holders: ReadonlySet<number>;
}

/** Whose a teamrig process is: one session's, its folder's teams', or none's, the root lead's (a legacy one). */
export type Owner =
  | { readonly kind: 'session'; readonly team: string; readonly session: string }
  | { readonly kind: 'teams'; readonly teams: readonly string[] }
  | { readonly kind: 'none' };

/** Live runs on; stale may be stopped; holds is a dispatcher holding a step, never stopped. */
export type RowState = 'live' | 'stale' | 'holds';

/** One teamrig process of this host, with whose it is and whether it may be stopped. */
export interface CensusRow {
  readonly pid: number;
  readonly kind: 'launcher' | 'dispatcher';
  readonly owner: Owner;
  readonly state: RowState;
  readonly reason: string;
  readonly startedMs: number | undefined;
  /** In the caller's own lineage: never stopped. */
  readonly own: boolean;
  /** The launcher the row is, for a launcher row: what its end re-checks. */
  readonly launcher?: Launcher;
}

const ORPHAN_TEXT: Record<OrphanReason, string> = {
  'starter-gone': 'its terminal has ended',
  'starter-reused': 'its terminal has ended and a later process holds its id',
};

/** The census's inputs: the host's processes, the caller's lineage, each detached folder's facts, and the time. */
export interface CensusInput {
  readonly listed: readonly ListedProcess[];
  readonly own: ReadonlySet<number>;
  readonly folders: readonly FolderFacts[];
  /** The teams whose config did not load: their folders are unread, so no dispatcher is stale for being unnamed. */
  readonly unread: readonly string[];
  readonly nowMs: number;
}

/** Whose what a launcher runs is: its session's, or none's where its command line names no team. */
export function ownerOfLaunch({ session, team }: Launch): Owner {
  return team === undefined ? { kind: 'none' } : { kind: 'session', team, session };
}

function launcherRow(launcher: Launcher, own: ReadonlySet<number>): CensusRow {
  return {
    pid: launcher.pid,
    kind: 'launcher',
    owner: ownerOfLaunch(launcher),
    state: launcher.orphaned === undefined ? 'live' : 'stale',
    reason: launcher.orphaned === undefined ? 'its tab is open' : ORPHAN_TEXT[launcher.orphaned],
    startedMs: launcher.startedMs,
    own: own.has(launcher.pid),
    launcher,
  };
}

function teamsOf(folders: readonly FolderFacts[]): readonly string[] {
  return [...new Set(folders.flatMap((folder) => folder.teams))].sort();
}

/** The console host Windows runs beside a console program: its child, but no step. */
const CONSOLE_HOST = /^conhost\.exe$/i;

/**
 * Whether a process the dispatcher started still runs. A dispatcher of another kit home on this host (a trial's) is
 * named by no folder read here, so only its step's process shows it busy. A listed child older than the dispatcher is
 * another's: Windows reuses ids.
 */
function runsAChild(pid: number, startedMs: number | undefined, listed: readonly ListedProcess[]): boolean {
  return listed.some(
    (entry) =>
      entry.info.parentPid === pid &&
      entry.info.pid !== pid &&
      !CONSOLE_HOST.test(entry.info.name) &&
      !(startedMs !== undefined && entry.startedMs !== undefined && entry.startedMs < startedMs),
  );
}

/** Where a dispatcher stands by the folders' facts, what it runs, its start and the caller's lineage. */
export function dispatcherStand(pid: number, startedMs: number | undefined, input: CensusInput): Pick<CensusRow, 'owner' | 'state' | 'reason'> {
  const holding = input.folders.filter((folder) => folder.holders.has(pid));
  if (holding.length > 0) {
    return { owner: { kind: 'teams', teams: teamsOf(holding) }, state: 'holds', reason: 'it holds a step: a newer dispatcher adopts its waiting steps, so it is never stopped' };
  }
  const naming = input.folders.filter((folder) => folder.named.has(pid));
  if (naming.length > 0) {
    return { owner: { kind: 'teams', teams: teamsOf(naming) }, state: 'live', reason: 'its detached folder names it' };
  }
  if (input.own.has(pid)) {
    return { owner: { kind: 'none' }, state: 'live', reason: 'this command runs under it' };
  }
  if (runsAChild(pid, startedMs, input.listed)) {
    return { owner: { kind: 'none' }, state: 'holds', reason: 'a process it started still runs, so it is never stopped' };
  }
  if (startedMs !== undefined && input.nowMs - startedMs < DISPATCHER_SETTLE_MS) {
    return { owner: { kind: 'none' }, state: 'live', reason: 'it started under 30 s ago, before its record' };
  }
  if (input.unread.length > 0) {
    return { owner: { kind: 'none' }, state: 'live', reason: `the folder of ${input.unread.join(', ')} could not be read, as its config did not load` };
  }
  return { owner: { kind: 'none' }, state: 'stale', reason: "no team's detached folder names it" };
}

/**
 * Every teamrig process on this host a cleanup weighs: each `teamrig launch` (a tab's root, stale once its terminal
 * ended) and each queue dispatcher (`queue --dispatch`). A dispatcher holding a step is never stale, as a newer
 * dispatcher adopts its waiting steps; one its folder names, or started in the last 30 s, is live; one no team's
 * folder names is stale, owned by none: the root lead's.
 */
export function cleanupCensus(input: CensusInput): readonly CensusRow[] {
  const launchers = launcherCensus(input.listed, input.own).launchers.map((launcher) => launcherRow(launcher, input.own));
  const dispatchers = input.listed
    .filter((entry) => isDispatcherLine(entry.info.commandLine))
    .map((entry): CensusRow => ({
      pid: entry.info.pid,
      kind: 'dispatcher',
      ...dispatcherStand(entry.info.pid, entry.startedMs, input),
      startedMs: entry.startedMs,
      own: input.own.has(entry.info.pid),
    }));
  return [...launchers, ...dispatchers];
}

/**
 * Whose processes a caller may stop: a team's lead every session's of its team and of the teams below it, their
 * folders' dispatchers, and on a root team the unowned ones too; a sub-lead its own and its group's launchers; anyone
 * else its own launchers.
 */
export type CleanupScope =
  | { readonly kind: 'tree'; readonly teams: ReadonlySet<string>; readonly unowned: boolean }
  | { readonly kind: 'sessions'; readonly team: string; readonly sessions: ReadonlySet<string> };

/** The caller's scope on its team: by its team's lead tree, and the team tree for a lead's teams below. */
export function scopeOf(caller: string, team: string, config: Pick<KitConfig, 'sessions' | 'roles' | 'leads'>, tree: Pick<TeamTree, 'descendantsOf' | 'parentOf'>): CleanupScope {
  if (config.roles.lead === caller) {
    return { kind: 'tree', teams: new Set([team, ...tree.descendantsOf(team)]), unowned: tree.parentOf(team) === undefined };
  }
  const leads = new LeadTree(config);
  return { kind: 'sessions', team, sessions: new Set([caller, ...(leads.isLeader(caller) ? leads.groupOf(caller) : [])]) };
}

/** Whether what `owner` has is the caller's to stop by its scope. */
export function inScope(owner: Owner, scope: CleanupScope): boolean {
  if (scope.kind === 'sessions') {
    return owner.kind === 'session' && owner.team === scope.team && scope.sessions.has(owner.session);
  }
  switch (owner.kind) {
    case 'session':
      return scope.teams.has(owner.team);
    case 'teams':
      return owner.teams.some((team) => scope.teams.has(team));
    case 'none':
      return scope.unowned;
  }
}

/** The owner as a census line says it. */
export function ownerText(owner: Owner): string {
  switch (owner.kind) {
    case 'session':
      return `${owner.team}/${owner.session}`;
    case 'teams':
      return owner.teams.join(',');
    case 'none':
      return '(no team)';
  }
}
