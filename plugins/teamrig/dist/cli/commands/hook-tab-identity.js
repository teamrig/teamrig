import { errorMessage } from "../../core/guards.js";
import { rosterOf } from "../kit.js";
import { teamSessionOf } from "./hook-input.js";
/**
 * Who this tab runs as, for the exec guard and the handover write guard: its team session and the roster to read a
 * `--session` word with. Its own module, so the pass record hook reads it without loading the exec guard's code
 * (T6807). It never throws: a config or roster it cannot read leaves the tab unbound, saying why.
 */
export async function tabIdentityOf(runtime, kit, hostSession) {
    if (kit === undefined || kit.load.status !== 'loaded') {
        return { kind: 'unbound', why: 'the team config did not load' };
    }
    const { config } = kit.load;
    try {
        const roster = await rosterOf(runtime, kit, config);
        const session = await teamSessionOf(runtime, kit, roster, hostSession);
        if (session === undefined) {
            return { kind: 'unbound', why: 'this tab is not bound to a session of the team' };
        }
        const idOf = (name) => {
            const found = roster.lookup(name);
            return found.ok ? found.id : undefined;
        };
        return { kind: 'bound', session, owner: config.register.ownerSource, idOf };
    }
    catch (error) {
        return { kind: 'unbound', why: `the guard could not read the roster (${errorMessage(error)})` };
    }
}
