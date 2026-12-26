import { SecretScanner } from '../core/secrets.ts';
import { hostKindOf, repoPathOf } from '../issues/host.ts';
import type { PullLookup } from '../worktree/prune.ts';
import { CONNECTOR_OFF, connectorOffBy } from './connector-off.ts';
import { connectorTeamOf, hostsOf } from './issue-hosts.ts';
import type { CliRuntime } from './runtime.ts';
import type { TeamAt } from './team-repos.ts';

/**
 * How `branch prune` reads the pull requests the branches on a repository's origin head (T6932): through the code host
 * whose config list names the repository origin's URL ends on, by its codehost.branch-pulls capability. Not read, and
 * why, outside a team, for an origin no list names, while the host's connector is off on this machine, or when its
 * connector cannot read them: the planner then keeps every branch on the remote. A read posts nothing, so the host is
 * built with no stamp.
 */
export async function pullLookupOf(runtime: CliRuntime, team: TeamAt | undefined, originUrl: string): Promise<PullLookup> {
  if (team === undefined) {
    return { kind: 'none', why: 'outside a team no code host is read' };
  }
  const repo = repoPathOf(originUrl);
  const kind = repo === undefined ? undefined : hostKindOf(repo, team.config);
  if (repo === undefined || kind === undefined) {
    return { kind: 'none', why: `origin ${originUrl} is no repository the team config lists for a code host` };
  }
  const off = connectorOffBy(runtime.env, kind);
  if (off !== undefined) {
    return { kind: 'none', why: `${off}=${CONNECTOR_OFF} turns the ${kind} connector off on this machine` };
  }
  const { codeHost } = await hostsOf(kind, runtime, new SecretScanner(team.config.register.secretPatterns), { ...connectorTeamOf(team.name, team.config), stamp: false });
  const heads = codeHost.headPulls;
  if (heads === undefined) {
    return { kind: 'none', why: `the ${kind} connector cannot read the pull requests a branch heads` };
  }
  return { kind: 'host', read: (branches) => heads.branchPulls(repo, branches) };
}
