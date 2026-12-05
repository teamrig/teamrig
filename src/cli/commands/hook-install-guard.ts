import { basename, dirname, join } from 'node:path';
import { KIT_CLONES_FOLDER, KIT_INSTALL_ENTRIES, KIT_OVERLAY_FOLDER, resolveKitHome } from '../../core/home.ts';
import { installGuardReply, type GuardedPlace } from '../../hooks/install-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { STAGING_FOLDER } from '../../team-move/import-apply.ts';
import { IMPORT_RECORD_PATH } from '../../team-move/import-writes.ts';
import { hookFilePlacesOf, skillFolderPlacesOf } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';
import { teamsFolderOf } from '../tree.ts';
import { teamGuardHook } from './hook-guard-command.ts';

/**
 * The import record of each team in the kit's teams folder (T5950): an undo removes the files it lists at the sha256
 * it names, so only `team import` writes it, never a session.
 */
async function importRecordPlacesOf(runtime: CliRuntime): Promise<GuardedPlace[]> {
  const teamsFolder = teamsFolderOf(runtime);
  const [folder, name] = [dirname(IMPORT_RECORD_PATH), basename(IMPORT_RECORD_PATH)];
  return (await runtime.files.list(teamsFolder)).map((team) => ({
    folder: join(teamsFolder, team, folder),
    entries: [name],
    what: `team ${team}'s import record`,
    writer: '`teamrig team import --write` writes it',
  }));
}

/**
 * The install guard's reply (T5278): a refusal of a session's own write of teamrig's install in the kit home (its
 * versions, `current`, bin and records, its release clones and the overlay's packages), of a shipped host's hook files or of a team's
 * import record; none when it lets the call go. It reads no team config, so a broken or missing one is no way around
 * it.
 */
export async function installGuardReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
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
  return installGuardReply(event, {
    cwd: runtime.cwd,
    home: runtime.userHome,
    platform: runtime.platform,
    variables: runtime.env,
    places: [install, clones, staging, overlay, ...hookFilePlacesOf(runtime), ...skillFolderPlacesOf(runtime), ...(await importRecordPlacesOf(runtime))],
    canonical: (path) => runtime.worktrees.files.canonical(path),
  });
}

/**
 * PreToolUse on Bash, PowerShell and the file-writing tools: refuses a session's own write of teamrig's install in the
 * kit home and of the hook files a host starts every guard from (T5278).
 */
export const installGuard = teamGuardHook(installGuardReplyOf);
