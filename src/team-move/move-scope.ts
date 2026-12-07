import type { KitConfig } from '../config/types.ts';
import type { MoveScope } from '../ports/host/move-files.ts';
import { projectNames, type TeamRepos } from './project-names.ts';

/**
 * The scope a team move gives an AI CLI's move files port (T6608): the export on the old machine and the import on
 * the new one build it alike from the teams' configs, so the port names the same folders on both, each in its place.
 */

/** The keys of a team's config the scope reads: its sessions, its shared skill prefix and its repos. */
export interface ScopeConfig {
  readonly sessions: KitConfig['sessions'];
  readonly skills: { readonly sharedPrefix: string };
  readonly delivery: { readonly repos: TeamRepos['repos'] };
}

/** One team of the move: its name, its folder on this machine and the config keys the scope reads. */
export interface ScopeTeam {
  readonly team: string;
  readonly folder: string;
  readonly config: ScopeConfig;
}

/**
 * The starts of the names of the teams' own skills (rule 13): each session's area, and the shared prefix, each
 * followed by the dash a skill's name puts after it.
 */
export function skillPrefixesOf(teams: readonly ScopeTeam[]): string[] {
  const prefixes = teams.flatMap(({ config }) => [...config.sessions, config.skills.sharedPrefix]);
  return [...new Set(prefixes)].map((prefix) => `${prefix}-`);
}

/** The scope of the teams' move on this machine: the person's home, the teams' projects and their skills' names. */
export function moveScopeOf(userHome: string, teams: readonly ScopeTeam[]): MoveScope {
  const projects = projectNames(teams.map(({ team, folder, config }) => ({ team, folder, repos: config.delivery.repos })));
  return { userHome, projects, skillPrefixes: skillPrefixesOf(teams) };
}
