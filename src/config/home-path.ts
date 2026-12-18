// No node: import here: parse.ts checks these forms, and the read entry (src/read) parses the config without Node's
// modules.
import type { KitConfig } from './types.ts';

/** `~` alone, or `~/` or `~\` and the rest: a path from the user's home folder, as a shell writes one. */
const HOME_PATH = /^~(?:[\\/]|$)/;

/** Whether `text` names a path from the user's home folder (`~`, `~/notes`, `~\notes`); `~user` does not. */
export function isHomePath(text: string): boolean {
  return HOME_PATH.test(text);
}

/**
 * `text` with a leading `~` read as `home`, and any other path as written. A config names a place under the home
 * folder this way so it holds on another machine or for another OS user.
 */
export function expandHomePath(text: string, home: string): string {
  return isHomePath(text) ? `${home.replace(/[\\/]+$/, '')}${text.slice(1)}` : text;
}

function expandOptional(text: string | undefined, home: string): string | undefined {
  return text === undefined ? undefined : expandHomePath(text, home);
}

/** The given keys of `record`, each read with {@link expandOptional}, the rest as they are. */
function withPaths<T extends object, K extends keyof T>(record: T, keys: readonly K[], home: string): T {
  const next = { ...record };
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      Object.assign(next, { [key]: expandHomePath(value, home) });
    }
  }
  return next;
}

/**
 * `config` with every path-valued key that may start with `~` read from `home`: the team's and each session's
 * project, the page webhook file, the delivery folder, the host lock, each repository's checkout, docs
 * and worktree folders, the status line snapshots, the handover folder and each plugin folder. The file keeps the
 * `~`; only the loaded config holds the full path.
 */
export function expandConfigHomePaths(config: KitConfig, home: string): KitConfig {
  const project = expandOptional(config.team?.project, home);
  return {
    ...config,
    ...(config.team === undefined ? {} : { team: { ...config.team, ...(project === undefined ? {} : { project }) } }),
    pluginDirs: config.pluginDirs.map((dir) => expandHomePath(dir, home)),
    launch: Object.fromEntries(Object.entries(config.launch).map(([id, entry]) => [id, withPaths(entry, ['project'], home)])),
    alerts: withPaths(config.alerts, ['pageWebhookFile'], home),
    budget: withPaths(config.budget, ['statusSnapshotDir'], home),
    refresh: withPaths(config.refresh, ['handoverDir'], home),
    delivery: {
      ...withPaths(config.delivery, ['dir'], home),
      queue: withPaths(config.delivery.queue, ['lockPath'], home),
      repos: Object.fromEntries(
        Object.entries(config.delivery.repos).map(([name, repo]) => [name, withPaths(repo, ['mainCheckout', 'docsFolder', 'worktreeFolder'], home)]),
      ),
    },
  };
}
