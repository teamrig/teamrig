import { chatWritePlacesOf } from "../../chat/places.js";
import { ID_PATTERN } from "../../core/ids.js";
import { deliveryWritePlacesOf } from "../../delivery/write-places.js";
import { handoverWriteGuardReply } from "../../hooks/handover-write-guard.js";
import { passRecordGuardReply } from "../../hooks/pass-record-guard.js";
import { stateWriteGuardReply, writesAFile } from "../../hooks/state-write-guard.js";
import { fileRoutesOf } from "../host.js";
import { openKit } from "../kit.js";
import { teamsFolderOf } from "../tree.js";
import { teamGuardHook } from "./hook-guard-command.js";
import { guardLoadOf } from "./hook-guard-load.js";
import { tabIdentityOf } from "./hook-tab-identity.js";
/**
 * Every team under the kit home, the tab's own first. A team whose config does not load still has its folders, so a
 * broken config is no way around a guard.
 */
async function guardedTeamsOf(runtime, kit) {
    const own = kit?.paths.team;
    const others = (await runtime.files.list(teamsFolderOf(runtime))).filter((team) => ID_PATTERN.test(team) && team !== own);
    const teams = await Promise.all(others.map(async (team) => ({ paths: (await openKit(runtime, team)).paths, own: false })));
    return kit === undefined ? teams : [{ paths: kit.paths, own: true }, ...teams];
}
/**
 * The state write guard's reply for the tab's own team: a refusal of a file tool writing one of the delivery queue's own
 * files or a file of the team's chat folder (#2806); none when it lets the call go. The queue's places come from the
 * team's delivery config, its defaults when the config did not load, so a broken config is no way around it; a team
 * whose folders could not be opened has no places to guard.
 */
function ownStateWriteGuardReplyOf(guard, event) {
    if (guard?.kit === undefined) {
        return undefined;
    }
    const delivery = guard.load?.status === 'loaded' ? guard.load.config.delivery : { queue: {} };
    return stateWriteGuardReply(event, deliveryWritePlacesOf(delivery, guard.kit.paths), chatWritePlacesOf(guard.kit.paths));
}
/**
 * The handover write guard's reply (T6385): a refusal of a file tool's write in any team's handover folder but the
 * tab's own `<id>/<id>.md` in its own team's; none when it lets the call go. The tab's session is read only for a write
 * that lands in a handover folder.
 */
async function handoverWriteGuardReplyOf(runtime, kit, teams, event) {
    return handoverWriteGuardReply(event, {
        cwd: runtime.cwd,
        platform: runtime.platform,
        canonical: (path) => runtime.worktrees.files.canonical(path),
        folders: teams.map(({ paths, own }) => ({ folder: paths.handover, own })),
        session: async () => {
            const identity = await tabIdentityOf(runtime, kit, event.session ?? null);
            return identity.kind === 'bound' ? identity.session : undefined;
        },
        fileRoutes: fileRoutesOf(runtime),
    });
}
/**
 * The pass record guard's reply, as `hook pass-record-guard` and its member of `hook guards` both give it: a refusal
 * of a session's own write of a tree's pass record, else of a file tool's write of the delivery queue's own files or of
 * a team's chat folder (#2806), whose outbox speaks as that team's lead, else of a file tool's write of a handover not
 * the tab's own. Only a file tool's call opens the team configs. The tab's own team is answered before any other team
 * is opened, so another team that cannot be opened never takes its refusal away.
 */
export async function passRecordGuardReplyOf(runtime, event, guard) {
    const passRecord = passRecordGuardReply(event, runtime.userHome, fileRoutesOf(runtime));
    if (passRecord !== undefined || !writesAFile(event)) {
        return passRecord;
    }
    const load = await guard();
    const own = ownStateWriteGuardReplyOf(load, event);
    if (own !== undefined) {
        return own;
    }
    const teams = await guardedTeamsOf(runtime, load?.kit);
    const chats = teams.map(({ paths }) => chatWritePlacesOf(paths));
    return stateWriteGuardReply(event, ...chats) ?? (await handoverWriteGuardReplyOf(runtime, load?.kit, teams, event));
}
/**
 * PreToolUse on Bash, PowerShell and the file-writing tools: refuses a session's own write of a tree's pass record,
 * a file tool's write of the delivery queue's own files or of a team's chat folder (#2806), files only teamrig's
 * tools write, and a file tool's write of a handover not the tab's own. The state and handover checks ride this
 * hook, already on the file tools, so an edit starts no extra hook process; only a file tool's call opens the team
 * configs.
 */
export const passRecordGuard = teamGuardHook((runtime, event) => passRecordGuardReplyOf(runtime, event, () => guardLoadOf(event.cwd, runtime)));
