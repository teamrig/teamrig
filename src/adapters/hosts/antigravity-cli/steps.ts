import type { HostSteps } from '../../../plugin-api/index.ts';

/** The program a person types in a terminal to run Antigravity CLI. */
const PROGRAM = 'agy';

/**
 * Antigravity CLI's commands in a session and its `agy` program's commands. agy's `/skills reload` reloads skills
 * and slash commands only, not hooks or the PATH a plugin's CLI needs, so a reload ends the session and continues the
 * folder's latest one. A plugin's command runs through agy's `!` prefix, which runs a line in the local shell.
 */
export const hostSteps: HostSteps = {
  reloadPlugins: `/exit, then ${PROGRAM} --continue in the same folder`,
  exit: '/exit',
  pluginCommand: (name) => `!${name}`,
  resume: (id) => `${PROGRAM} --resume ${id}`,
  updatePlugin: (plugin, marketplace) => `${PROGRAM} plugin install ${plugin}@${marketplace}`,
  updateHost: `${PROGRAM} update`,
};
