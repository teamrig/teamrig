import { formatIssue } from "../../config/reader.js";
import { policyLines } from "../../model-range/show.js";
import { readUserPolicy, userPolicyPath } from "../../model-range/user-policy.js";
import { noPositionals } from "../args.js";
import { modelsIfKnown } from "../host.js";
import { openTeamKit, requireConfig } from "../kit.js";
import { EXIT } from "../runtime.js";
/**
 * `policy`: each session's model and effort band from the team config's `policy` rules and the person's own
 * `<kit home>/policy.json`, with the rule each end comes from (T391, slice P2a). Read only: nothing enforces the band
 * yet. What the person's file refuses prints as WARN lines first, as the rules it kept still show.
 */
export async function policy(args, runtime) {
    noPositionals(args);
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    const user = await readUserPolicy(runtime.files, kit.paths.kitHome);
    const path = userPolicyPath(kit.paths.kitHome);
    for (const issue of user.issues) {
        runtime.out.stdout(`WARN ${path}: ${formatIssue(issue)}`);
    }
    const lines = policyLines({
        team: kit.paths.team,
        sessions: config.sessions,
        teamRules: config.policy.rules,
        userRules: user.rules,
        models: modelsIfKnown(runtime),
    });
    for (const line of lines) {
        runtime.out.stdout(line);
    }
    return EXIT.ok;
}
