import { resolveKitHome } from '../../core/home.ts';
import { resolveTeam } from '../../core/team.ts';
import { defaultSnapshotDir, snapshotDirOf, type StatusSnapshot } from '../../budget/snapshot.ts';
import { storeSnapshot, type SnapshotSaving } from '../../budget/snapshot-save.ts';
import { usagePoolOf } from '../../budget/usage-pool.ts';
import { hostIdOf } from '../host.ts';
import { openKit, teamFolders } from '../kit.ts';
import { loginFolderOf } from '../login-folder.ts';
import type { LoadedTeam } from '../root-team.ts';
import type { CliRuntime } from '../runtime.ts';

/**
 * The team a session in `cwd` works in, its config loaded; undefined outside a team or with its config unreadable.
 * `cwd` is read before the run's own folder, and an empty one is passed over.
 */
export async function teamAt(runtime: CliRuntime, cwd: string): Promise<LoadedTeam | undefined> {
  const found = await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [cwd === '' ? undefined : cwd, runtime.cwd]));
  if (found.kind !== 'team') {
    return undefined;
  }
  const kit = await openKit(runtime, found.team);
  return kit.load.status === 'loaded' ? { kit, config: kit.load.config } : undefined;
}

/** The snapshot folder of `team` (`snapshotDirOf`), else, outside a team, the kit's default one. */
export function snapshotDirOfTeam(runtime: CliRuntime, team: LoadedTeam | undefined): string {
  return team === undefined ? defaultSnapshotDir(resolveKitHome(runtime.env, runtime.userHome)) : snapshotDirOf(team.config.budget, team.kit.paths);
}

/** The snapshot folder of the team a session in `cwd` works in (`teamAt`, `snapshotDirOfTeam`). */
export async function snapshotDirAt(runtime: CliRuntime, cwd: string): Promise<string> {
  return snapshotDirOfTeam(runtime, await teamAt(runtime, cwd));
}

/** `storeSnapshot` (budget/snapshot-save.ts) over the run's files, clock and login (`loginFolderOf`), telling a failed fold or prune on stderr. */
export function saveSnapshot(runtime: CliRuntime, dir: string, snapshot: StatusSnapshot, who: string): Promise<StatusSnapshot> {
  return storeSnapshot(savingOf(runtime), dir, snapshot, usagePoolOf(hostIdOf(runtime), loginFolderOf(runtime)), who);
}

/** What `storeSnapshot` needs, from the run. */
export function savingOf(runtime: Pick<CliRuntime, 'files' | 'clock' | 'out'>): SnapshotSaving {
  return { files: runtime.files, now: () => runtime.clock.now(), warn: (line) => runtime.out.stderr(line) };
}
