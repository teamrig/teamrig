import { lookForTeam, openTeamKit, requireConfig } from "../kit.js";
import { RefusedError } from "../runtime.js";
export async function installTeam(runtime) {
    const found = await lookForTeam(runtime);
    switch (found.kind) {
        case 'none':
            return { why: 'no team here' };
        case 'broken':
            return { why: `${found.from} ${found.problem}` };
        case 'team':
            try {
                const kit = await openTeamKit(runtime);
                return { name: found.team, config: requireConfig(kit, runtime, 'read'), paths: kit.paths };
            }
            catch (error) {
                if (error instanceof RefusedError) {
                    return { why: `team ${found.team} is left out (${error.message})` };
                }
                throw error;
            }
    }
}
