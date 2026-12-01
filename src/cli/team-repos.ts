import { resolve } from 'node:path';
import type { DeliveryRepoConfig, KitConfig } from '../config/types.ts';
import { teamPlace } from '../delivery/places.ts';
import { samePath } from '../core/paths.ts';
import { resolveTeam } from '../core/team.ts';
import { openKit, requireConfig, teamFolders, type Kit } from './kit.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';

/**
 * The team a repository command runs in and the repository it acts on, shared by `teamrig worktree` and
 * `teamrig branch`: a repository is the one `--repo` names in the team's delivery.repos, else the one the folder the
 * command runs in belongs to.
 */

/** The team the command runs in, with its kit and config. */
export interface TeamAt {
  readonly name: string;
  readonly kit: Kit;
  readonly config: KitConfig;
}

/** A delivery.repos entry with its main checkout resolved. */
export interface TeamRepo {
  readonly name: string;
  readonly config: DeliveryRepoConfig;
  readonly mainDir: string;
}

/** A repository a command acts on: its main checkout, and its delivery.repos entry when the team lists one. */
export interface RepoAt {
  readonly mainDir: string;
  readonly config: DeliveryRepoConfig | undefined;
}

/** The team the folder the command runs in belongs to, with its kit and config; undefined outside a team. */
export async function teamAt(runtime: CliRuntime): Promise<TeamAt | undefined> {
  const found = await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd]));
  if (found.kind === 'none') {
    return undefined;
  }
  if (found.kind === 'broken') {
    throw new RefusedError(`${found.from} ${found.problem}`);
  }
  const kit = await openKit(runtime, found.team);
  return { name: found.team, kit, config: requireConfig(kit, runtime, 'read') };
}

/** The team's delivery.repos entries, each with its main checkout resolved; none outside a team. */
export function reposOf(team: TeamAt | undefined): TeamRepo[] {
  return team === undefined ? [] : Object.entries(team.config.delivery.repos).map(([name, config]) => ({ name, config, mainDir: teamPlace(team.kit.paths, config.mainCheckout) }));
}

/**
 * The repository `repo` names in the team's delivery.repos, else the one the command runs in, with the entry that lists
 * its main checkout. REFUSED for a `--repo` outside a team or not listed, and for a folder in no git repository.
 */
export function repoAt(repo: string | undefined, runtime: CliRuntime, team: TeamAt | undefined): RepoAt {
  const repos = reposOf(team);
  if (repo !== undefined) {
    if (team === undefined) {
      throw new RefusedError(`--repo names a repository in a team's delivery.repos, and ${runtime.cwd} is in no team: run it in the repository instead`);
    }
    const listed = repos.find((entry) => entry.name === repo);
    if (listed === undefined) {
      const names = repos.map((entry) => entry.name);
      throw new RefusedError(`team ${team.name} has no delivery.repos.${repo}${names.length === 0 ? '' : `: it lists ${names.join(', ')}`}`);
    }
    return { mainDir: resolve(listed.mainDir), config: listed.config };
  }
  const [main] = runtime.worktrees.git.worktrees(runtime.cwd) ?? [];
  if (main === undefined) {
    throw new RefusedError(`${runtime.cwd} is in no git repository: run it in one, or give --repo <name>`);
  }
  return { mainDir: resolve(main.path), config: repos.find((entry) => samePath(entry.mainDir, main.path, runtime.platform))?.config };
}
