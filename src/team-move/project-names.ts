import { resolve } from 'node:path';

/**
 * The names a team move gives the teams' projects (T6608): a bundle names a project's files and its path token by
 * this name, so the export that writes them and the import that places them must name each project alike.
 */

/** One team's repos, as its config names them, with the folder their main checkouts resolve against. */
export interface TeamRepos {
  readonly team: string;
  /** The team's folder: a config's relative main checkout is relative to it. */
  readonly folder: string;
  readonly repos: Readonly<Record<string, { readonly mainCheckout: string }>>;
}

/**
 * Each project by its name, to its main checkout's folder: the repo's name, or `<team>.<repo>` when an earlier team
 * already named that repo for another folder, so two teams naming one repo name for two folders keep both.
 */
export function projectNames(teams: readonly TeamRepos[]): ReadonlyMap<string, string> {
  const projects = new Map<string, string>();
  for (const { team, folder, repos } of teams) {
    for (const [repo, { mainCheckout }] of Object.entries(repos)) {
      const path = resolve(folder, mainCheckout);
      const held = projects.get(repo);
      const name = held === undefined || held === path ? repo : `${team}.${repo}`;
      projects.set(name, path);
    }
  }
  return projects;
}
