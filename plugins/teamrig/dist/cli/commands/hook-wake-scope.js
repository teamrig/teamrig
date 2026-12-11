import { openKit, rosterOf } from "../kit.js";
import { sessionTeam, teamSessionOf } from "./hook-input.js";
/** The scope of the call `origin` names: the hook event's, or the mod's own request; undefined when the input was no JSON record. */
export async function wakeScopeOf(runtime, origin, needsWake) {
    const tab = origin?.session;
    if (origin === undefined || tab === undefined) {
        return { kind: 'off', why: 'no session id' };
    }
    const found = await sessionTeam(origin.cwd, runtime);
    if (found.kind !== 'team') {
        return { kind: 'off', why: 'not in a team' };
    }
    const kit = await openKit(runtime, found.team);
    if (kit.load.status !== 'loaded') {
        return { kind: 'off', why: 'the team config does not load' };
    }
    const { config } = kit.load;
    if (needsWake && !config.wake.enabled) {
        return { kind: 'off', why: 'wake.enabled is false' };
    }
    const roster = await rosterOf(runtime, kit, config);
    const id = await teamSessionOf(runtime, kit, roster, tab);
    return id === undefined ? { kind: 'off', why: 'this tab is not a team session' } : { kind: 'found', kit, config, roster, id, tab, from: found.from };
}
