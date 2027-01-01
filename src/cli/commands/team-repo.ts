import { SecretScanner } from '../../core/secrets.ts';
import type { KitConfig } from '../../config/types.ts';
import { hostKindOf, type HostKind } from '../../issues/host.ts';
import type { Gated, Post, PostGate } from '../../outside-text/post-gate.ts';
import { RegisterPolicy } from '../../register/policy.ts';
import type { ParsedArgs } from '../args.ts';
import { CONNECTOR_OFF } from '../connector-off.ts';
import { callerOf } from '../inputs.ts';
import { connectorTeamOf, hostsOf, type Hosts } from '../issue-hosts.ts';
import { sessionIdOf } from '../kit.ts';
import { RefusedError, type CliRuntime } from '../runtime.ts';
import { teamPostGate } from '../team-post-gate.ts';
import { githubOffBy } from './issue-sync-auto.ts';
import { openTeam, type Team } from './register-team.ts';

/** The caller's team and id, the host kind of a repository of the team's that the caller may write to, and the check of what is posted there. */
export interface CheckedRepo {
  readonly team: Team;
  readonly caller: string;
  readonly config: KitConfig;
  readonly kind: HostKind;
  readonly gate: PostGate;
}

/**
 * The team, the caller and `repo`'s host kind once the caller is on the team and the repository is one of the team's:
 * the checks every `issue` and `pr` write to a host takes first (T2679, T4817).
 */
export async function checkedRepo(args: ParsedArgs, runtime: CliRuntime, repo: string): Promise<CheckedRepo> {
  const team = await openTeam(runtime, 'read');
  const caller = sessionIdOf(team.roster, callerOf(args.flags, runtime.env));
  const notOnTeam = new RegisterPolicy(team.config, team.above).checkCaller(caller);
  if (notOnTeam !== undefined) {
    throw new RefusedError(notOnTeam);
  }
  const kind = repoKindOf(team.config, repo);
  return { team, caller, config: team.config, kind, gate: await teamPostGate(runtime, team) };
}

/** `repo`'s host kind; refused when it is not one of the team's repositories. */
export function repoKindOf(config: KitConfig, repo: string): HostKind {
  const kind = hostKindOf(repo, config);
  if (kind === undefined) {
    const listed = config.github.repos.join(', ');
    throw new RefusedError(`${repo} is not one of the team's repositories: list it under github.repos in the team config${listed === '' ? '' : ` (now ${listed})`}`);
  }
  return kind;
}

/** A post the gate passed: its text as a host takes it, and what its writer is to weigh. */
export type CheckedPost = Extract<Gated, { readonly kind: 'post' }>;

/** `post` once the team's gate has passed it; refused when it may not be posted. */
export function checkedPost({ gate }: Pick<CheckedRepo, 'gate'>, post: Post): CheckedPost {
  const gated = gate(post);
  if (gated.kind === 'refused') {
    throw new RefusedError(gated.reason);
  }
  return gated;
}

/** Whether a command reads its host or writes to it, which the OFF line says it did not do. */
export type HostEffect = 'read' | 'write';

/**
 * The hosts of a checked repository, a NOTE line said for what the writer of `posts` is to weigh; undefined, after an
 * OFF line saying nothing was read or written (as `effect` says), while GitHub is off.
 */
export async function hostsAfter(checked: Pick<CheckedRepo, 'team' | 'config' | 'kind'>, runtime: CliRuntime, posts: readonly CheckedPost[], effect: HostEffect = 'write'): Promise<Hosts | undefined> {
  const { config, kind } = checked;
  const offBy = githubOffBy(runtime.env);
  if (offBy !== undefined) {
    runtime.out.stdout(`OFF ${offBy}=${CONNECTOR_OFF} turns GitHub off on this machine; nothing was ${effect === 'read' ? 'read' : 'written'}`);
    return undefined;
  }
  posts.flatMap(({ notes }) => notes).forEach((note) => runtime.out.stderr(`NOTE ${note}`));
  return hostsOf(kind, runtime, new SecretScanner(config.register.secretPatterns), connectorTeamOf(checked.team.paths.team, config));
}
