import { SecretScanner } from "../../core/secrets.js";
import { hostKindOf } from "../../issues/host.js";
import { RegisterPolicy } from "../../register/policy.js";
import { CONNECTOR_OFF } from "../connector-off.js";
import { callerOf } from "../inputs.js";
import { connectorTeamOf, hostsOf } from "../issue-hosts.js";
import { sessionIdOf } from "../kit.js";
import { RefusedError } from "../runtime.js";
import { teamPostGate } from "../team-post-gate.js";
import { githubOffBy } from "./issue-sync-auto.js";
import { openTeam } from "./register-team.js";
/**
 * The team, the caller and `repo`'s host kind once the caller is on the team and the repository is one of the team's:
 * the checks every `issue` and `pr` write to a host takes first (T2679, T4817).
 */
export async function checkedRepo(args, runtime, repo) {
    const team = await openTeam(runtime, 'read');
    const caller = sessionIdOf(team.roster, callerOf(args.flags, runtime.env));
    const notOnTeam = new RegisterPolicy(team.config, team.above).checkCaller(caller);
    if (notOnTeam !== undefined) {
        throw new RefusedError(notOnTeam);
    }
    const kind = hostKindOf(repo, team.config);
    const repos = team.config.github.repos;
    if (kind === undefined) {
        const listed = repos.join(', ');
        throw new RefusedError(`${repo} is not one of the team's repositories: list it under github.repos in the team config${listed === '' ? '' : ` (now ${listed})`}`);
    }
    return { team, caller, config: team.config, kind };
}
/** The check of what is posted to a checked repository. */
export function postGateOf({ team, config }) {
    return teamPostGate(team.roster, config, new SecretScanner(config.register.secretPatterns));
}
/** `post` once the team's gate has passed it; refused when it may not be posted. */
export function checkedPost(checked, post) {
    const gated = postGateOf(checked)(post);
    if (gated.kind === 'refused') {
        throw new RefusedError(gated.reason);
    }
    return gated;
}
/**
 * The hosts of a checked repository, a NOTE line said for what the writer of `posts` is to weigh; undefined, after an
 * OFF line saying nothing was read or written (as `effect` says), while GitHub is off.
 */
export async function hostsAfter(checked, runtime, posts, effect = 'write') {
    const { config, kind } = checked;
    const offBy = githubOffBy(runtime.env);
    if (offBy !== undefined) {
        runtime.out.stdout(`OFF ${offBy}=${CONNECTOR_OFF} turns GitHub off on this machine; nothing was ${effect === 'read' ? 'read' : 'written'}`);
        return undefined;
    }
    posts.flatMap(({ notes }) => notes).forEach((note) => runtime.out.stderr(`NOTE ${note}`));
    return hostsOf(kind, runtime, new SecretScanner(config.register.secretPatterns), connectorTeamOf(checked.team.paths.team, config));
}
