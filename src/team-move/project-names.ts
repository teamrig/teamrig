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

/** A named project's main checkout folder, and the first team whose config names it there. */
export interface NamedProject {
  readonly folder: string;
  readonly team: string;
}

/**
 * Each project by its name, to its main checkout's folder and the team that named it first: the repo's name, or
 * `<team>.<repo>` when an earlier team already named that repo for another folder, so two teams naming one repo name
 * for two folders keep both. Teams come parent first, so a folder of a whole tree is its topmost team's (T6842).
 */
export function namedProjects(teams: readonly TeamRepos[]): ReadonlyMap<string, NamedProject> {
  const projects = new Map<string, NamedProject>();
  for (const { team, folder, repos } of teams) {
    for (const [repo, { mainCheckout }] of Object.entries(repos)) {
      const path = resolve(folder, mainCheckout);
      const held = projects.get(repo);
      if (held === undefined) {
        projects.set(repo, { folder: path, team });
      } else if (held.folder !== path) {
        projects.set(`${team}.${repo}`, { folder: path, team });
      }
    }
  }
  return projects;
}

/** Each project by its name ({@link namedProjects}), to its main checkout's folder. */
export function projectNames(teams: readonly TeamRepos[]): ReadonlyMap<string, string> {
  return new Map([...namedProjects(teams)].map(([name, project]) => [name, project.folder]));
}
