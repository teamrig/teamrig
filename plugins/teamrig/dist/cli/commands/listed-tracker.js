import { SecretScanner } from "../../core/secrets.js";
import { GITHUB_REPOS_HOST } from "../../issues/host.js";
import { CONNECTOR_OFF } from "../connector-off.js";
import { connectorTeamOf, hostsOf, reposOf } from "../issue-hosts.js";
import { githubOffBy } from "./issue-sync-auto.js";
/**
 * The tracker the commands that work through the team's repository list reach, built once, with the repositories a run
 * reads: every one listed, or the one `asked` (`--repo`) names, refused when it is not listed. Off, with the line to
 * print, when this machine turned the host's connector off or the list is empty; `purpose` words that second line
 * ("no repository to <purpose>"). The tracker posts as `team`. Each such command checked these in the same order, so
 * they live here once.
 */
export async function listedTracker(runtime, team, config, purpose, asked, load) {
    const offBy = githubOffBy(runtime.env);
    if (offBy !== undefined) {
        return { kind: 'off', line: `OFF ${offBy}=${CONNECTOR_OFF} turns GitHub off on this machine; nothing was read or written` };
    }
    const { repos } = config.github;
    if (repos.length === 0) {
        return { kind: 'off', line: `OFF no repository to ${purpose}: list them as "owner/name" under github.repos in the team config; nothing was read or written` };
    }
    const picked = reposOf(repos, asked);
    const { tracker } = await hostsOf(GITHUB_REPOS_HOST, runtime, new SecretScanner(config.register.secretPatterns), connectorTeamOf(team, config), load);
    return { kind: 'ready', tracker, repos: picked };
}
