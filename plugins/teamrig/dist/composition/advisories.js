import { githubAdvisoriesOf } from "../adapters/connectors/github/advisories.js";
import { heldAdvisories } from "../outside-text/held-advisories.js";
/**
 * The private security advisories `advisory collaborators` changes (T7373). Only GitHub's adapter keeps them, so this
 * picks it here rather than in the command: the command reaches the port, never the adapter. It is
 * handed on checked, as a tracker and a code host are: a summary that is not held fails the read.
 */
export function advisoriesOf(run, credentials, env, scanner) {
    return heldAdvisories('GitHub', githubAdvisoriesOf(run, credentials, env, scanner));
}
