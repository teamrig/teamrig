import { restrictionOf } from "../config/launch.js";
import { errorCode } from "../core/guards.js";
import { KIT_NAME } from "../core/home.js";
import { resolveTeam } from "../core/team.js";
import { isHookCommand } from "./args.js";
import { hostIdOf } from "./host.js";
import { envSession } from "./commands/hook-input.js";
import { openKit, rosterOf, teamFolders } from "./kit.js";
/** The codes a refused write ends with, which a sandbox's refusal shares with a Windows file hold (src/core/retry.ts). */
const REFUSED_WRITE_CODES = new Set(['EPERM', 'EACCES']);
/** The sandboxes whose shell writes nothing outside the workspace, so the team folder is refused unless granted. */
const WRITE_RESTRICTING = new Set(['read-only', 'workspace-write']);
/**
 * The clause a failed command's line gains when its write was refused and the session it ran as is declared under a
 * sandbox that refuses writes outside the workspace (`open.restriction`, T6012), or undefined otherwise (T6110). The
 * retry of EPERM and EACCES stays, as a granted session can still meet a real Windows hold; only the line, once the
 * retry gave up, says which one it most likely was and how to grant the folder. A hook gets none: its own reply
 * speaks to the host, not the model. `runtime` is the run's, in the host it chose. It never throws: a team or config it cannot read gives no clause.
 */
export async function sandboxWriteHint(runtime, error, run) {
    const code = errorCode(error);
    if (code === undefined || !REFUSED_WRITE_CODES.has(code) || run.command === undefined || isHookCommand(run.command)) {
        return undefined;
    }
    const named = run.session ?? envSession(runtime);
    if (named === undefined) {
        return undefined;
    }
    try {
        const found = await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd]));
        if (found.kind !== 'team') {
            return undefined;
        }
        const kit = await openKit(runtime, found.team);
        if (kit.load.status !== 'loaded') {
            return undefined;
        }
        const lookup = (await rosterOf(runtime, kit, kit.load.config)).lookup(named);
        if (!lookup.ok) {
            return undefined;
        }
        const { sandbox } = restrictionOf(kit.load.config, lookup.id);
        if (sandbox === undefined || !WRITE_RESTRICTING.has(sandbox)) {
            return undefined;
        }
        return `${lookup.id} runs under the ${sandbox} sandbox open.restriction sets, which refuses a write outside the workspace: run ${KIT_NAME} setup hooks --host ${hostIdOf(runtime)} so the host grants the team folder, then start a new session`;
    }
    catch {
        return undefined;
    }
}
