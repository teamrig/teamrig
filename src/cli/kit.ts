import { basename, dirname } from 'node:path';
import { activeRush, type Rush } from '../budget/burst-record.ts';
import { BurstLog } from '../budget/burst-log.ts';
import { rushOverlay } from '../budget/rush.ts';
import { ConfigLock } from '../config/config-lock.ts';
import { formatConfig, loadConfig, type ConfigLoad } from '../config/load.ts';
import { SHIPPED_CONFIG_FORMAT } from '../config/migrate.ts';
import type { ConfigIssue } from '../config/reader.ts';
import { Roster } from '../config/roster.ts';
import { blocksWrites } from '../config/gates.ts';
import { parseConfigText } from '../config/text.ts';
import type { KitConfig } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { ENV, KIT_NAME, resolveKitHome, teamConfigFile, teamPaths, type PathOverrides, type TeamPaths } from '../core/home.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { resolveTeam, TEAM_POINTER, type TeamResolution } from '../core/team.ts';
import { TimeZone } from '../core/zone.ts';
import { JsonlRenameLog } from '../names/log.ts';
import type { RenameDeps } from '../names/record.ts';
import type { RulesClock } from '../rules/pack.ts';
import { CONFIG_FORMAT_STEP, stepCommandOf } from '../steps/pending.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import { fileLockOf } from './file-locks.ts';
import { identityOf, pathsIfKnown } from './host.ts';

export interface Kit {
  readonly paths: TeamPaths;
  /** The config as commands read it: under a rush, with `rushOverlay`; a config write reads the file (`reloadTeamConfig`). */
  readonly load: ConfigLoad;
  /** The rush in force when the kit was opened, whose overlay `load` carries. */
  readonly rush?: Rush;
}

/**
 * What reading a team's config, roster and register takes, with the clock that tells whether a rush runs: a tool
 * outside the CLI (tools/ship) builds one from its own process without a whole `CliRuntime`. A reader that names its
 * host opens a team with that host's skills folder as the default one; one that names none, as that tool does since
 * it reads no skill, opens it with the team's own (`teamPaths`).
 */
export type KitReader = Pick<CliRuntime, 'env' | 'userHome' | 'files' | 'configFormat' | 'clock'> & Partial<Pick<CliRuntime, 'host' | 'platform'>>;

/** The folder the reader's host loads a person's skills from: none for a reader with no host, or a host that tells no folder. */
function hostSkillsOf(reader: KitReader): string | undefined {
  const { host, platform, env, userHome } = reader;
  return host === undefined || platform === undefined ? undefined : pathsIfKnown({ host, platform, env })?.skills(userHome);
}

/** The lock every change to the team's config is read and written under (config-lock.ts). */
export function configLockOf(runtime: CliRuntime, kit: Kit, config: KitConfig): ConfigLock {
  const place = { configPath: kit.load.path, backupsDir: kit.paths.backups };
  return new ConfigLock(fileLockOf(runtime, kit.paths.configLock, config.lock), runtime.files, runtime.clock, place);
}

/** The rename log, its lock and the roster it gives, for recording a rename. */
export function renameDepsOf(runtime: CliRuntime, kit: Kit, config: KitConfig): RenameDeps {
  const { files, clock } = runtime;
  return {
    log: new JsonlRenameLog(files, kit.paths.renames),
    mutex: fileLockOf(runtime, kit.paths.renamesLock, config.lock),
    clock,
    rosterOf: (renames) => new Roster(config, kit.paths.team, renames),
  };
}

/**
 * The team's sessions with every rename applied, so a name any session has had resolves. A damaged
 * or newer line in the rename log is skipped here; `doctor` reports it.
 */
export async function rosterOf(runtime: Pick<CliRuntime, 'files'>, kit: Kit, config: KitConfig): Promise<Roster> {
  const { renames } = await new JsonlRenameLog(runtime.files, kit.paths.renames).read();
  return new Roster(config, kit.paths.team, renames);
}

/** The id of the session a command line names by id, current name or former name; anything else is refused. */
export function sessionIdOf(roster: Roster, text: string): string {
  const found = roster.lookup(text);
  if (!found.ok) {
    throw new RefusedError(found.error);
  }
  return found.id;
}

/** The caller's id when it leads the team; anyone else is refused, naming the lead and `what` only the lead does. */
export function leadOnly(roster: Roster, caller: string, what: string): string {
  const by = sessionIdOf(roster, caller);
  const lead = roster.holderOf('lead');
  if (by !== lead) {
    throw new RefusedError(`only the lead${lead === undefined ? '' : ` (${roster.nameOf(lead) ?? lead})`} ${what}`);
  }
  return by;
}

/**
 * The caller's id when it leads the team or holds its delivery owner role; anyone else is refused, naming them and
 * `what` only they do.
 */
export function leadOrDeliveryOwnerOnly(roster: Roster, caller: string, what: string): string {
  const by = sessionIdOf(roster, caller);
  const holders = [...new Set([roster.holderOf('lead'), roster.holderOf('deliveryOwner')].flatMap((id) => id ?? []))];
  if (!holders.includes(by)) {
    const named = holders.map((id) => roster.nameOf(id) ?? id);
    throw new RefusedError(`only the lead or the delivery owner${named.length === 0 ? '' : ` (${named.join(', ')})`} ${what}`);
  }
  return by;
}

/**
 * For a filter or a status: the id when the text names a session, and the id of a session no longer
 * on the team, given as its id or a name it had, so a past session's records stay reachable.
 * Anything else is refused.
 */
export function pastOrPresentIdOf(roster: Roster, text: string): string {
  const found = roster.lookup(text);
  if (found.ok) {
    return found.id;
  }
  if (found.pastId !== undefined) {
    return found.pastId;
  }
  if (!ID_PATTERN.test(text)) {
    throw new RefusedError(found.error);
  }
  return text;
}

/** The folders a config moves: its `paths`, and the handover folder from `refresh`. */
function overridesOf(config: KitConfig): PathOverrides {
  const { handoverDir } = config.refresh;
  return { ...config.paths, ...(handoverDir === undefined ? {} : { handover: handoverDir }) };
}

/**
 * The team's folder under the kit home, its config and the paths the config moves. A team under another takes the
 * budget keys of the account's week it leaves unset from the team above (`AccountBudget`).
 */
export async function openKit(runtime: KitReader, team: string): Promise<Kit> {
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const load = await teamConfigOf(runtime, team, []);
  const paths = teamPaths(kitHome, team, hostSkillsOf(runtime), load.status === 'loaded' ? overridesOf(load.config) : {});
  if (load.status !== 'loaded') {
    return { load, paths };
  }
  // The week's use is not read here: it opens every kit of the tree (accountWeekOn), which would open this one again.
  // A rush past its stop % ends by the end record the budget hook writes (hook-budget.ts), so the log alone is enough.
  const rush = activeRush((await new BurstLog(runtime.files, paths.bursts).read()).records, runtime.clock.now(), undefined);
  return rush === undefined ? { load, paths } : { load: { ...load, config: rushOverlay(load.config) }, paths, rush };
}

/** Another team's config as `openKit` reads it, over the team above's, without a rush's overlay: for a read of a team's settings. */
export function readTeamConfig(runtime: KitReader, team: string): Promise<ConfigLoad> {
  return teamConfigOf(runtime, team, []);
}

/** The team's config as its file reads now, read the way `openTeamKit` read it: for a change made under the config lock. */
export function reloadTeamConfig(runtime: KitReader, kit: Kit): Promise<ConfigLoad> {
  return teamConfigOf(runtime, kit.paths.team, []);
}

/**
 * A team's config over the team above's (`openKit`); `below` holds the teams it is read for, so parent links that go
 * round in a loop end at the first team met again, which `doctor` names (tree-loop).
 */
async function teamConfigOf(runtime: KitReader, team: string, below: readonly string[]): Promise<ConfigLoad> {
  const format = runtime.configFormat ?? SHIPPED_CONFIG_FORMAT;
  const path = teamConfigFile(resolveKitHome(runtime.env, runtime.userHome), team);
  const chain = [...below, team];
  return loadConfig(runtime.files, path, runtime.userHome, format.migrations, format.version, async (own) => {
    const parent = own.team?.parent;
    if (parent === undefined || chain.includes(parent)) {
      return undefined;
    }
    const above = await teamConfigOf(runtime, parent, chain);
    return above.status === 'loaded' ? above.config.budget : undefined;
  });
}

/**
 * Where to look for a team pointer: the given folders in order, then the folder the run's host says it started
 * the session in, so a command run from a subfolder or a temp folder still finds its team. A host telling no such
 * folder adds none.
 */
export function teamFolders(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>, first: readonly (string | undefined)[]): string[] {
  return [...first, identityOf(runtime).projectDir].flatMap((folder) => (folder?.trim() ? [folder] : []));
}

/** A command's team, and where it was found: `$TEAMRIG_TEAM`, or the path of the pointer file. */
export interface FoundTeam {
  readonly team: string;
  readonly from: string;
}

/** A command's team: `$TEAMRIG_TEAM`, else the nearest pointer. Without one the command refuses. */
export async function findTeam(runtime: CliRuntime): Promise<FoundTeam> {
  return foundTeamOf(await lookForTeam(runtime));
}

/** Where {@link findTeam} looks, refusing nothing: for a command that also answers a run with no team. */
export function lookForTeam(runtime: Pick<CliRuntime, 'files' | 'env' | 'cwd' | 'host' | 'platform'>): Promise<TeamResolution> {
  return resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd]));
}

/** The team a look found; with none, or with a pointer that names none, the command refuses. */
export function foundTeamOf(found: TeamResolution): FoundTeam {
  switch (found.kind) {
    case 'none':
      throw new RefusedError(
        `no team here: create one with ${KIT_NAME} team create <team> --sessions <id,id>, set $${ENV.team}, or put ${TEAM_POINTER} {"team": "<id>"} in the project folder`,
      );
    case 'broken':
      throw new RefusedError(`${found.from} ${found.problem}`);
    case 'team':
      return { team: found.team, from: found.from };
  }
}

/**
 * The team's project folder, where its CLAUDE.md and rule files sit: `team.project`, else the folder of its pointer
 * file; for a team named by `$TEAMRIG_TEAM` alone, the folder the host started the session in, else the working folder.
 */
export async function projectFolder(runtime: CliRuntime, config: KitConfig): Promise<string> {
  const { from } = await findTeam(runtime);
  return teamProjectOf(config, from) ?? teamFolders(runtime, [])[0] ?? runtime.cwd;
}

/**
 * The team's project folder by its config and the pointer it was found by (`FoundTeam.from`): `team.project`,
 * else the pointer's folder; none for a team named by `$TEAMRIG_TEAM` alone.
 */
export function teamProjectOf(config: KitConfig, from: string): string | undefined {
  return config.team?.project ?? (basename(from) === TEAM_POINTER ? dirname(from) : undefined);
}

/** The kit of a command's team (see `findTeam`). */
export async function openTeamKit(runtime: CliRuntime): Promise<Kit> {
  return openKit(runtime, (await findTeam(runtime)).team);
}

/** What a command does with team state: a write refuses on a config a read only warns about. */
export type Access = 'read' | 'write';

export function issueText(issue: ConfigIssue): string {
  return `${issue.path === '' ? '(top level)' : issue.path}: ${issue.message}`;
}

/**
 * The config a command is about to write, read back as every later command will read it; refused, so nothing
 * is written, when it would not load or would load with a problem; `home` is the user's home folder its `~` paths read
 * from.
 */
export function checkedNextConfig(json: JsonRecord, home: string): KitConfig {
  return checkedRead(json, home).config;
}

/**
 * The config a command rewrites from what this tab reads of it, refused when that read has a warning (#1478): the
 * tab reads a value only a newer teamrig knows as left out, so a write built from that read would delete it.
 */
export function checkedWholeConfig(json: JsonRecord, home: string): KitConfig {
  const { config, warnings } = checkedRead(json, home);
  const [warning] = warnings;
  if (warning !== undefined) {
    throw new RefusedError(`nothing written: ${issueText(warning)}; a write from this tab would drop it`);
  }
  return config;
}

function checkedRead(json: JsonRecord, home: string): { readonly config: KitConfig; readonly warnings: readonly ConfigIssue[] } {
  const next = parseConfigText(formatConfig(json), home);
  if (next.status !== 'loaded') {
    throw new RefusedError(`the new config cannot be read: ${issueText(next.issue)}`);
  }
  const [problem] = next.issues;
  if (problem !== undefined) {
    throw new RefusedError(`nothing written: ${issueText(problem)}`);
  }
  return next;
}

/** The zone the team's people read and type times in: the config's `timeZone`, else the machine's. */
export function teamZone(config: Pick<KitConfig, 'timeZone'>, runtime: Pick<CliRuntime, 'timeZone'>): TimeZone {
  return TimeZone.resolve(config.timeZone, runtime.timeZone);
}

/** The clock the start rules are read on: this moment, and the machine's zone a team without `timeZone` reads them in. */
export function rulesClockOf(runtime: Pick<CliRuntime, 'clock' | 'timeZone'>): RulesClock {
  return { now: new Date(runtime.clock.now()), machineZone: runtime.timeZone };
}

/**
 * The team config. A config with problems still loads, each bad field on its default: reads go
 * on with a warning, and so do writes, unless a problem sits on a permissions key (`blocksWrites`),
 * when writes are refused until it is fixed. A config from a newer teamrig is read best-effort and
 * never written through.
 */
export function requireConfig(kit: Kit, runtime: CliRuntime, access: Access): KitConfig {
  const load = loadedConfig(kit);
  const newer = newerConfigText(load);
  if (access === 'write') {
    if (newer !== undefined) {
      throw new RefusedError(`${newer} before writing`);
    }
    const blocking = load.issues.filter(blocksWrites);
    const [first] = blocking;
    if (first !== undefined) {
      throw new RefusedError(`the team config has ${blocking.length} problem(s) on a permissions key (first: ${issueText(first)}); run: teamrig config validate`);
    }
  }
  for (const warning of configWarnings(load)) {
    runtime.out.stderr(`WARN ${warning}`);
  }
  const [warning] = load.warnings;
  if (warning !== undefined) {
    runtime.out.stderr(`WARN config: ${load.warnings.length} warning(s) (first: ${issueText(warning)}); run: teamrig config validate`);
  }
  return load.config;
}

/** A team config that could be read, with the path it was read from. */
export type LoadedConfig = Extract<ConfigLoad, { readonly status: 'loaded' }>;

/** A team config file that exists on disk could not be parsed (such as halfway through a write). */
export class UnreadableConfigError extends RefusedError {}

/** The kit's config as it loaded; refused when the team has none, or it cannot be read at all. */
export function loadedConfig(kit: Kit): LoadedConfig {
  const { load } = kit;
  switch (load.status) {
    case 'missing':
      throw new RefusedError(`no team config at ${load.path}; create it with: ${KIT_NAME} team create ${kit.paths.team} --sessions <id,id>`);
    case 'unreadable':
      throw new UnreadableConfigError(`the team config at ${load.path} cannot be read: ${issueText(load.issue)}`);
    case 'loaded':
      return load;
  }
}

/**
 * The kit's config as it loaded, for a command that rewrites the file itself: refused, beside what loadedConfig
 * refuses, when the file is from a newer teamrig, whose keys a rewrite would drop, or in an older layout, which the
 * config-format step updates first with a backup.
 */
export function rewritableConfig(kit: Kit): LoadedConfig {
  const load = loadedConfig(kit);
  if (load.newerVersion !== undefined) {
    throw new RefusedError(`${load.path} is config version ${load.newerVersion}, from a newer teamrig; update teamrig before writing`);
  }
  if (load.pending !== undefined) {
    throw new RefusedError(
      `${load.path} is config version ${load.pending.fromVersion}, an older layout, so a setting cannot change until it is updated; to update it, with a backup kept first, type: ${stepCommandOf(CONFIG_FORMAT_STEP.id)}`,
    );
  }
  return load;
}

/**
 * What a read through `load` must tell its reader, one line each: the file is from a newer teamrig, some fields are
 * on their defaults. A command printing for a person writes them as `WARN` lines (`requireConfig`); one answering
 * as data carries them in its answer, so its output stays data.
 */
export function configWarnings(load: LoadedConfig): string[] {
  const [first] = load.issues;
  const newer = newerConfigText(load);
  return [
    ...(newer === undefined ? [] : [`${newer}; reading it best-effort`]),
    ...(first === undefined ? [] : [`config: ${load.issues.length} problem(s), defaults used (first: ${issueText(first)}); run: teamrig config validate`]),
  ];
}

/** What to say of a config a newer teamrig wrote, or undefined for one this teamrig knows whole. */
function newerConfigText(load: LoadedConfig): string | undefined {
  return load.newerVersion === undefined ? undefined : `${load.path} is config version ${load.newerVersion}, from a newer teamrig; update teamrig`;
}

/** The config file's own JSON, not the copy migrated in memory, so nothing else in it changes, its version included. */
export async function configFileJson(runtime: CliRuntime, path: string): Promise<JsonRecord> {
  const text = await runtime.files.read(path);
  let raw: unknown;
  try {
    raw = text === undefined ? undefined : JSON.parse(text);
  } catch {
    raw = undefined;
  }
  if (!isRecord(raw)) {
    throw new RefusedError(`${path} changed while it was read; run the command again`);
  }
  return raw;
}
