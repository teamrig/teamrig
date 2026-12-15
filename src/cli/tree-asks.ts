import type { AskSources, ExecLogFor } from '../budget/work.ts';
import type { TeamTree } from '../config/tree.ts';
import type { RolesConfig } from '../config/types.ts';
import { splitAddress } from '../core/address.ts';
import type { TeamPaths } from '../core/home.ts';
import type { KitTree } from './tree.ts';

/** A team of the kit home as `askSourcesOf` reads it: where its register and exec audit log are, and who reviews its exec requests. */
export interface AskTeam {
  readonly kit: { readonly paths: Pick<TeamPaths, 'events' | 'execAudit'> };
  readonly config: { readonly roles: Pick<RolesConfig, 'securityReviewer'> };
}

/** The team tree and its teams, as `askSourcesOf` reads them. */
export interface AskTree {
  readonly tree: Pick<TeamTree, 'descendantsOf'>;
  readonly teams: ReadonlyMap<string, AskTeam>;
}

/**
 * The exec audit log of team `holder` as `team`'s sessions review it: when `holder`'s roles.securityReviewer is one of
 * them, by a bare id when `holder` is `team` itself, or by `<team>/<id>` from a team below it.
 */
function execLogFor(team: string, holder: string, { kit, config }: AskTeam): ExecLogFor[] {
  const security = config.roles.securityReviewer;
  const address = security === undefined ? undefined : splitAddress(security);
  if (security === undefined || address === undefined || (address.team ?? holder) !== team) {
    return [];
  }
  return [{ team: holder, path: kit.paths.execAudit, security, reviewer: address.session }];
}

/**
 * Where `team`'s sessions are asked for answers besides its own register (T3143, src/budget/work.ts `AskSources`): the
 * register of every team below it, whose waits may name them by `<team>/<id>`, and the exec audit log of the team and
 * of each team below it whose security reviewer is one of them. A team with no config is left out, as the tree leaves
 * it out; a team that hangs in no tree has only its own log.
 */
export function askSourcesOf(loaded: AskTree, team: string): AskSources {
  const below = loaded.tree.descendantsOf(team).flatMap((each) => {
    const found = loaded.teams.get(each);
    return found === undefined ? [] : [{ team: each, found }];
  });
  const own = loaded.teams.get(team);
  const holders = [...(own === undefined ? [] : [{ team, found: own }]), ...below];
  return {
    team,
    below: below.map(({ team: each, found }) => ({ team: each, events: found.kit.paths.events })),
    execLogs: holders.flatMap(({ team: holder, found }) => execLogFor(team, holder, found)),
  };
}

/** The ask sources of each team of a loaded tree, for a reader of several teams' work (src/budget/account.ts `accountTeamsOf`). */
export function askSourcesIn(loaded: KitTree): (team: string) => AskSources {
  return (team) => askSourcesOf(loaded, team);
}
