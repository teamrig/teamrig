// No node: import here: parse.ts checks these names, and the read entry (src/read) parses the config without Node's
// modules.
import type { KitConfig, LaunchConfig, TeamLink } from './types.ts';

/** A `delivery.repos` name: lowercase letters, digits, `.`, `_` or `-`, from a letter or digit. */
export const DELIVERY_NAME = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * Whether a project folder key holds a repository's name (`delivery.repos`) rather than a path: a name has no
 * separator and no `~`, so no path a project key takes reads as one (T5943).
 */
export function isProjectName(text: string): boolean {
  return DELIVERY_NAME.test(text);
}

/** `project` as a folder: a repository's name read as its main checkout, any other value as written. */
function projectFolder(project: string, config: Pick<KitConfig, 'delivery'>): string {
  return isProjectName(project) ? (config.delivery.repos[project]?.mainCheckout ?? project) : project;
}

function withProject<T extends { readonly project?: string }>(entry: T, config: Pick<KitConfig, 'delivery'>): T {
  return entry.project === undefined ? entry : { ...entry, project: projectFolder(entry.project, config) };
}

/**
 * `config` with `team.project` and each `launch.<id>.project` that names a repository read as that repository's
 * `mainCheckout`, so a config names its project folder in a way that holds on another machine. Run after
 * `expandConfigHomePaths`, so a checkout written from `~/` comes in full. A name matching no repository never gets
 * here: parse reports it and leaves it out.
 */
export function resolveProjectNames(config: KitConfig): KitConfig {
  const team: TeamLink | undefined = config.team === undefined ? undefined : withProject(config.team, config);
  const launch: Record<string, LaunchConfig> = Object.fromEntries(Object.entries(config.launch).map(([id, entry]) => [id, withProject(entry, config)]));
  return { ...config, ...(team === undefined ? {} : { team }), launch };
}
