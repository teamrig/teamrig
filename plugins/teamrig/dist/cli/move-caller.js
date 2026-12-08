import { ID_PATTERN, ID_RULE } from "../core/ids.js";
import { runBy } from "./agent-run.js";
import { UsageError } from "./args.js";
import { callerOf, namedCallerOf } from "./inputs.js";
import { leadOnly, openKit, openTeamKit, requireConfig, rosterOf } from "./kit.js";
/**
 * The caller of `team export` or `team import`, `what` naming what only the lead does. A named session takes the
 * lead's route, as every team command does; with none named, the person's own run needs no team or session, which an
 * agent's run or one on a host that tells the two apart by nothing never gets: those still need `--session`.
 */
export async function moveCallerOf(args, runtime, what) {
    const named = namedCallerOf(args.flags, runtime.env);
    if (named === undefined) {
        if (runBy(runtime).kind === 'person') {
            return { kind: 'person' };
        }
        callerOf(args.flags, runtime.env);
    }
    const kit = await kitOf(args, runtime);
    const config = requireConfig(kit, runtime, 'read');
    const id = leadOnly(await rosterOf(runtime, kit, config), named ?? callerOf(args.flags, runtime.env), what);
    return { kind: 'lead', id, kit, config };
}
/** The team a named session runs for: `--team` when given, else the one found here. */
async function kitOf(args, runtime) {
    const team = args.flags.get('team');
    if (team === undefined) {
        return openTeamKit(runtime);
    }
    if (!ID_PATTERN.test(team)) {
        throw new UsageError(`--team "${team}" is not a team name (${ID_RULE})`);
    }
    return openKit(runtime, team);
}
