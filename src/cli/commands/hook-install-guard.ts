import { basename, dirname, join } from 'node:path';
import { HOST_PANES_FILE, HOST_PANES_LOCK, HOST_TOKENS_LOCK, KIT_CLONES_FOLDER, KIT_INSTALL_ENTRIES, KIT_OVERLAY_FOLDER, KIT_SECRET_ENTRIES, resolveKitHome } from '../../core/home.ts';
import { takeoverOf } from '../../core/lock.ts';
import { installGuardReply, type GuardedPlace } from '../../hooks/install-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { IMPORT_RECORD_PATH, STAGING_FOLDER } from '../../team-move/import-places.ts';
import { fileRoutesOf, hookFilePlacesOf, skillFolderPlacesOf } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';
import { teamsFolderOf } from '../tree.ts';
import { rawPluginDirsOf } from '../../config/parse.ts';
import { teamGuardHook } from './hook-guard-command.ts';
import { guardLoadOf, type GuardLoad } from './hook-guard-load.ts';

/** The record of host panes and its lock: teamrig closes and focuses the panes it names, so no session writes it. */
const HOST_PANES_ENTRIES: readonly string[] = [HOST_PANES_FILE, HOST_PANES_LOCK, takeoverOf(HOST_PANES_LOCK)];

/**
 * The records each team in the kit's teams folder keeps in its state folder, one place a team: the import
 * record, as an undo removes the files it lists at the sha256 it names, and the record of host panes.
 */
async function teamRecordPlacesOf(runtime: CliRuntime): Promise<GuardedPlace[]> {
  const teamsFolder = teamsFolderOf(runtime);
  const [folder, name] = [dirname(IMPORT_RECORD_PATH), basename(IMPORT_RECORD_PATH)];
  return (await runtime.files.list(teamsFolder)).map((team) => ({
    folder: join(teamsFolder, team, folder),
    entries: [name, ...HOST_PANES_ENTRIES],
    copies: true,
    what: `team ${team}'s import record or record of host panes`,
    writer: '`teamrig team import --write` writes the first, the commands that open and close a session the second',
    why: 'what teamrig undoes an import or closes a pane by',
  }));
}

/** The tab's own team's record of host panes where its config moves the state folder; none where it is the usual one. */
function movedHostPanesPlacesOf(runtime: CliRuntime, guard: GuardLoad | undefined): GuardedPlace[] {
  const paths = guard?.kit?.paths;
  if (paths === undefined || paths.state === join(teamsFolderOf(runtime), paths.team, dirname(IMPORT_RECORD_PATH))) {
    return [];
  }
  return [
    {
      folder: paths.state,
      entries: HOST_PANES_ENTRIES,
      copies: true,
      what: `team ${paths.team}'s record of host panes`,
      writer: 'the commands that open and close a session write it',
      why: 'what teamrig closes a pane by',
    },
  ];
}

/**
 * The plugin folders the team's config names: the loaded ones, or for a config that does not load, those its raw JSON
 * names (`rawPluginDirsOf`), so a broken config is no way around them. A team whose kit could not be opened at all is
 * read the same way, from its config file's path, so a failed open fails closed too. None with no config, or none that
 * reads as JSON.
 */
async function pluginDirsOf(runtime: CliRuntime, guard: GuardLoad | undefined): Promise<readonly string[]> {
  const load = guard?.load;
  if (load?.status === 'loaded') {
    return load.config.pluginDirs;
  }
  const path = load === undefined ? guard?.configPath : load.status === 'missing' ? undefined : load.path;
  return path === undefined ? [] : rawPluginDirsOf((await runtime.files.read(path)) ?? '', runtime.userHome);
}

/** Each plugin folder the team's config names, kept whole: its hooks run in every session. */
async function pluginDirPlacesOf(runtime: CliRuntime, guard: GuardLoad | undefined): Promise<GuardedPlace[]> {
  return (await pluginDirsOf(runtime, guard)).map((folder) => ({
    folder,
    entries: [],
    whole: true,
    what: 'a plugin folder every session loads (pluginDirs)',
    writer: 'the owner updates it outside the sessions',
  }));
}

/**
 * The places the install guard keeps: teamrig's install in the kit home (its versions, `current`, bin and records, its
 * release clones and the overlay's packages) and its secret files, a shipped host's hook files, each team's
 * import record and record of host panes, and every plugin folder the team's config loads. Its kit places read no team
 * config, so a broken or missing one is no way around them; the plugin folders and a moved state folder come from
 * `guard`'s config.
 */
export async function installPlacesOf(runtime: CliRuntime, guard: GuardLoad | undefined): Promise<GuardedPlace[]> {
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const install: GuardedPlace = {
    folder: kitHome,
    entries: KIT_INSTALL_ENTRIES,
    what: 'the teamrig install',
    writer: 'run `teamrig` from PATH, whose install and upgrade write it',
  };
  // A session's file or link there would ride into a team folder with the import's teams (T6023 C1).
  const staging: GuardedPlace = {
    folder: kitHome,
    entries: [STAGING_FOLDER],
    what: "teamrig team import's staging folder",
    writer: '`teamrig team import --write` writes it',
  };
  // Every wrapped AI CLI session loads the overlay's native packages from there (T6118 D6).
  const overlay: GuardedPlace = {
    folder: kitHome,
    entries: [KIT_OVERLAY_FOLDER],
    what: "the task view overlay's packages",
    writer: '`teamrig overlay install --yes` writes it',
  };
  // A clone there becomes the installed version, and an older install still runs its bin from PATH (T5714).
  const clones: GuardedPlace = {
    folder: kitHome,
    entries: [KIT_CLONES_FOLDER],
    what: "teamrig's release clones",
    writer: '`node install-teamrig.ts` in your own terminal, or `teamrig kit update --yes`, writes it',
  };
  const secrets: GuardedPlace = {
    folder: kitHome,
    entries: [...KIT_SECRET_ENTRIES, HOST_TOKENS_LOCK, takeoverOf(HOST_TOKENS_LOCK)],
    copies: true,
    what: "one of teamrig's own secret files, the serve record, its hook key or the wake tokens",
    writer: '`teamrig serve` writes the first two, the commands that open and close a session the third',
    why: 'what teamrig answers a client or wakes a session in a terminal host by',
    secret: true,
  };
  return [
    install,
    clones,
    staging,
    overlay,
    secrets,
    ...hookFilePlacesOf(runtime),
    ...skillFolderPlacesOf(runtime),
    ...(await teamRecordPlacesOf(runtime)),
    ...movedHostPanesPlacesOf(runtime, guard),
    ...(await pluginDirPlacesOf(runtime, guard)),
  ];
}

/**
 * The install guard's reply (T5278): a refusal of a session's own write of a place `installPlacesOf` names; none when
 * it lets the call go. `guard` opens the team's config (the standalone hook loads it on each call; `hook guards` hands
 * over the load it already has).
 */
export async function installGuardReplyOf(runtime: CliRuntime, event: HookEvent, guard: () => Promise<GuardLoad | undefined>): Promise<HookReply | undefined> {
  return installGuardReply(event, {
    cwd: runtime.cwd,
    home: runtime.userHome,
    platform: runtime.platform,
    variables: runtime.env,
    places: await installPlacesOf(runtime, await guard()),
    canonical: (path) => runtime.worktrees.files.canonical(path),
    fileRoutes: fileRoutesOf(runtime),
  });
}

/**
 * PreToolUse on Bash, PowerShell and the file-writing tools: refuses a session's own write of teamrig's install in the
 * kit home, of the hook files a host starts every guard from and of the plugin folders the team's config loads
 * (`pluginDirs`), which it opens on each call.
 */
export const installGuard = teamGuardHook((runtime, event) => installGuardReplyOf(runtime, event, () => guardLoadOf(event.cwd, runtime)));
