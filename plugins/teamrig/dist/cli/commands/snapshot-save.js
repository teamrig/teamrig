import { resolveKitHome } from "../../core/home.js";
import { resolveTeam } from "../../core/team.js";
import { defaultSnapshotDir, snapshotDirOf } from "../../budget/snapshot.js";
import { storeSnapshot } from "../../budget/snapshot-save.js";
import { openKit, teamFolders } from "../kit.js";
/**
 * The team a session in `cwd` works in, its config loaded; undefined outside a team or with its config unreadable.
 * `cwd` is read before the run's own folder, and an empty one is passed over.
 */
export async function teamAt(runtime, cwd) {
    const found = await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [cwd === '' ? undefined : cwd, runtime.cwd]));
    if (found.kind !== 'team') {
        return undefined;
    }
    const kit = await openKit(runtime, found.team);
    return kit.load.status === 'loaded' ? { kit, config: kit.load.config } : undefined;
}
/** The snapshot folder of `team` (`snapshotDirOf`), else, outside a team, the kit's default one. */
export function snapshotDirOfTeam(runtime, team) {
    return team === undefined ? defaultSnapshotDir(resolveKitHome(runtime.env, runtime.userHome)) : snapshotDirOf(team.config.budget, team.kit.paths);
}
/** The snapshot folder of the team a session in `cwd` works in (`teamAt`, `snapshotDirOfTeam`). */
export async function snapshotDirAt(runtime, cwd) {
    return snapshotDirOfTeam(runtime, await teamAt(runtime, cwd));
}
/** `storeSnapshot` (budget/snapshot-save.ts) over the run's files and clock, telling a failed fold or prune on stderr. */
export function saveSnapshot(runtime, dir, snapshot, who) {
    return storeSnapshot(savingOf(runtime), dir, snapshot, who);
}
/** What `storeSnapshot` needs, from the run. */
export function savingOf(runtime) {
    return { files: runtime.files, now: () => runtime.clock.now(), warn: (line) => runtime.out.stderr(line) };
}
