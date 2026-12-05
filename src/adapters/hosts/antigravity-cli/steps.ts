import type { HostSteps } from '../../../plugin-api/index.ts';

/** The program a person types in a terminal to run Antigravity CLI. */
const PROGRAM = 'agy';

/**
 * Antigravity CLI's commands in a session and its `agy` program's commands. agy's `/skills reload` reloads skills
 * and slash commands only, not hooks or the PATH a plugin's CLI needs, so a reload ends the session and continues the
 * folder's latest one. A plugin's command runs through agy's `!` prefix, which runs a line in the local shell. A
 * resume names `--conversation`, the flag every studied agy version has; `--resume` is only an alias of it on 1.5.22.
 */
export const hostSteps: HostSteps = {
  reloadPlugins: `/exit, then ${PROGRAM} --continue in the same folder`,
  exit: '/exit',
  pluginCommand: (name) => `!${name}`,
  resume: (id) => `${PROGRAM} --conversation ${id}`,
  updatePlugin: (plugin, marketplace) => `${PROGRAM} plugin install ${plugin}@${marketplace}`,
  updateHost: `${PROGRAM} update`,
};
