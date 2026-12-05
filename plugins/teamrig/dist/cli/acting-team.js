import { lookForTeam } from "./kit.js";
/** The team the run acts for: `--team`, else the one its folder or `$TEAMRIG_TEAM` names; undefined for none. */
export async function actingTeamOf(args, runtime) {
    const flag = args.flags.get('team') ?? args.common.get('team');
    if (flag !== undefined)
        return flag;
    const found = await lookForTeam(runtime);
    return found.kind === 'team' ? found.team : undefined;
}
