import { posix, win32 } from 'node:path';
import type { Env, HostDeps, HostPaths } from '../../../plugin-api/index.ts';

/** An XDG folder: `$NAME` when it is an absolute path, else the home folder's own default, as the spec says. */
function xdg(env: Env, name: string, home: string, fallback: readonly string[]): string {
  const set = env[name];
  if (set !== undefined && (set.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(set))) {
    return set;
  }
  return [home, ...fallback].join('/').replaceAll('\\', '/');
}

/**
 * OpenCode's folders on `platform`, for the environment `env` the run was handed.
 *
 * `OPENCODE_CONFIG_DIR` moves the config folder on its own; the other folders follow the XDG variables. The live read
 * on 2.5.1 showed the same layout on Windows and Linux: `~/.config/opencode` for config, `~/.local/share/opencode`
 * for data, `~/.cache/opencode` for cache and `~/.local/state/opencode` for state. No place is guessed: the port
 * answers undefined where teamrig has not verified the host's own.
 */
export function hostPaths(env: Env, platform: HostDeps['platform']): HostPaths {
  const path = platform === 'win32' ? win32 : posix;
  const home = (userHome: string): string => {
    const moved = env['OPENCODE_CONFIG_DIR'];
    if (moved !== undefined && moved.trim() !== '') {
      return moved;
    }
    const xdgConfig = env['XDG_CONFIG_HOME'];
    return xdgConfig !== undefined && (xdgConfig.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(xdgConfig))
      ? path.join(xdgConfig, 'opencode')
      : path.join(userHome, '.config', 'opencode');
  };
  const data = (userHome: string): string => path.join(xdg(env, 'XDG_DATA_HOME', userHome, ['.local', 'share']), 'opencode');
  return {
    home,
    userSettings: (userHome) => path.join(home(userHome), 'opencode.json'),
    folderSettings: (folder) => [
      { path: path.join(folder, 'opencode.json'), kind: 'shared' },
      { path: path.join(folder, 'opencode.jsonc'), kind: 'shared' },
      { path: path.join(folder, '.opencode', 'opencode.json'), kind: 'shared' },
      { path: path.join(folder, '.opencode', 'opencode.jsonc'), kind: 'shared' },
    ],
    worktrees: () => undefined,
    worktreeRepo: () => undefined,
    userInstructions: (userHome) => path.join(home(userHome), 'AGENTS.md'),
    folderInstructions: (folder) => [path.join(folder, 'AGENTS.md'), path.join(folder, 'CLAUDE.md')],
    userRules: (userHome) => path.join(home(userHome), 'rules'),
    projectRules: (project) => path.join(project, '.opencode', 'rules'),
    skills: (userHome) => path.join(home(userHome), 'skills'),
    projectSkills: (project) => path.join(project, '.opencode', 'skills'),
    userAgents: (userHome) => path.join(home(userHome), 'agents'),
    projectAgents: (project) => path.join(project, '.opencode', 'agents'),
    // The JSONC config beside the JSON one, commands (and its legacy singular folder), the project's discovered
    // plugins and its compatibility skills.
    userSetupExtras: (userHome) => [
      path.join(home(userHome), 'opencode.jsonc'),
      path.join(home(userHome), 'commands'),
      path.join(home(userHome), 'command'),
    ],
    projectSetupExtras: (project) => [
      path.join(project, '.opencode', 'plugins'),
      path.join(project, '.opencode', 'commands'),
      path.join(project, '.opencode', 'command'),
      path.join(project, '.claude', 'skills'),
    ],
    memoryFolder: () => undefined,
    memoryIndex: () => undefined,
    memoryFolders: () => undefined,
    scratchpads: () => undefined,
    scratchpadOf: () => undefined,
    planFile: () => undefined,
    shellSnapshots: () => undefined,
    transcriptsFolder: () => undefined,
    pluginsFolder: (userHome) => path.join(home(userHome), 'plugins'),
    loginFile: (userHome) => path.join(data(userHome), 'auth.json'),
  };
}
