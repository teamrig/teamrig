import { Roster } from "../config/roster.js";
import { envSession } from "./commands/hook-input.js";
import { findTeam, openKit } from "./kit.js";
import { RefusedError } from "./runtime.js";
import { readStatus, seatOf } from "./status.js";
export async function lookForKit(runtime) {
    try {
        const { team } = await findTeam(runtime);
        return { kind: 'found', team, kit: await openKit(runtime, team) };
    }
    catch (error) {
        if (error instanceof RefusedError) {
            return { kind: 'none', refusal: error };
        }
        throw error;
    }
}
function teamLookOf(look) {
    return look.kind === 'none' ? { kind: 'none', why: look.refusal.message } : { kind: 'found', team: look.team, load: look.kit.load };
}
/**
 * The status report doctor opens with (status/report.ts): the line a session opens with, from the same report, with
 * the install and setup steps' results. A tab's seat is told by `$TEAMRIG_SESSION`; a plain terminal names none, so its
 * seat is unknown, not a problem.
 */
export async function doctorStatus(runtime, look) {
    if (look.kind === 'none') {
        return readStatus(runtime, { kind: 'none' }, teamLookOf(look));
    }
    const { kit } = look;
    const session = envSession(runtime);
    const seat = kit.load.status !== 'loaded' || session === undefined ? { kind: 'unknown' } : seatOfNamed(kit.load.config, kit, session);
    return readStatus(runtime, { kind: 'team', team: look.team, seat }, teamLookOf(look), kit);
}
/** The seat `$TEAMRIG_SESSION` names: its session when the roster knows the name, else unbound. */
function seatOfNamed(config, kit, name) {
    const roster = new Roster(config, kit.paths.team, []);
    const found = roster.lookup(name);
    return seatOf(roster, config, found.ok ? found.id : undefined);
}
