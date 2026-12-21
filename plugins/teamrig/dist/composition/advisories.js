import { githubAdvisoriesOf } from "../adapters/connectors/github/advisories.js";
/**
 * The private security advisories `advisory collaborators` changes (T7373). Only GitHub's adapter keeps them, so this
 * picks it here rather than in the command: the command reaches the port, never the adapter.
 */
export function advisoriesOf(run, credentials, env, scanner) {
    return githubAdvisoriesOf(run, credentials, env, scanner);
}
