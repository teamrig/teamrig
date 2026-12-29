import { SecretScanner } from '../../core/secrets.ts';
import type { KitConfig } from '../../config/types.ts';
import { hostKindOf, type HostKind } from '../../issues/host.ts';
import { insideWordsOf } from '../../issues/voice.ts';
import { postGate, type Post, type PostGate } from '../../outside-text/post-gate.ts';
import { publicWordsOf } from '../../public-text/words.ts';
import { RegisterPolicy } from '../../register/policy.ts';
import type { ParsedArgs } from '../args.ts';
import { CONNECTOR_OFF } from '../connector-off.ts';
import { callerOf } from '../inputs.ts';
import { connectorTeamOf, hostsOf, type Hosts } from '../issue-hosts.ts';
import { sessionIdOf } from '../kit.ts';
import { RefusedError, type CliRuntime } from '../runtime.ts';
import { githubOffBy } from './issue-sync-auto.ts';
import { openTeam, type Team } from './register-team.ts';

/** The caller's team and id, and the host kind of a repository of the team's that the caller may write to. */
export interface CheckedRepo {
  readonly team: Team;
  readonly caller: string;
  readonly config: KitConfig;
  readonly kind: HostKind;
  /** The team's repositories on that host (`owner/name`), whose owners and names every post there may name. */
  readonly repos: readonly string[];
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
  const kind = hostKindOf(repo, team.config);
  const repos = team.config.github.repos;
  if (kind === undefined) {
    const listed = repos.join(', ');
    throw new RefusedError(`${repo} is not one of the team's repositories: list it under github.repos in the team config${listed === '' ? '' : ` (now ${listed})`}`);
  }
  return { team, caller, config: team.config, kind, repos };
}

/**
 * The check of everything `checked`'s team posts: it knows the team's sessions (T6877) and the owner's own list
 * (`publicText.words`, less `publicText.allow`), the one list the exec guard's public-text check reads too (#3599).
 */
function postGateOf({ team: { roster }, repos, config }: CheckedRepo, scanner: SecretScanner): PostGate {
  return postGate({
    scanner,
    sessions: insideWordsOf(roster.ids.map((id) => ({ id, name: roster.nameOf(id) })), repos),
    owner: publicWordsOf([], repos, config.publicText),
    // Nothing records yet what a held back text names: T7895 fills this set.
    withheld: new Set(),
  });
}

/** What the writer of `posts` is to weigh; the first of them that may not be posted is refused. */
function notesOn(posts: readonly Post[], gate: PostGate): readonly string[] {
  return posts.flatMap((post) => {
    const gated = gate(post);
    if (gated.kind === 'refused') {
      throw new RefusedError(gated.reason);
    }
    return gated.notes;
  });
}

/** Whether a command reads its host or writes to it, which the OFF line says it did not do. */
export type HostEffect = 'read' | 'write';

/**
 * The hosts of a checked repository once each of `posts` may be posted, a NOTE line said for what its writer is to
 * weigh; undefined, after an OFF line saying nothing was read or written (as `effect` says), while GitHub is off.
 */
export async function hostsAfter(checked: CheckedRepo, runtime: CliRuntime, posts: readonly Post[], effect: HostEffect = 'write'): Promise<Hosts | undefined> {
  const { config, kind } = checked;
  const scanner = new SecretScanner(config.register.secretPatterns);
  const notes = notesOn(posts, postGateOf(checked, scanner));
  const offBy = githubOffBy(runtime.env);
  if (offBy !== undefined) {
    runtime.out.stdout(`OFF ${offBy}=${CONNECTOR_OFF} turns GitHub off on this machine; nothing was ${effect === 'read' ? 'read' : 'written'}`);
    return undefined;
  }
  notes.forEach((note) => runtime.out.stderr(`NOTE ${note}`));
  return hostsOf(kind, runtime, scanner, connectorTeamOf(checked.team.paths.team, config));
}
