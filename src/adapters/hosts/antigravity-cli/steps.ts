import type { HostSteps } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';

/** The program a person types in a terminal to run Antigravity CLI. */
const PROGRAM = 'agy';

/**
 * Antigravity CLI's commands in a session and its `agy` program's commands. agy's `/skills reload` reloads skills
 * and slash commands only, not hooks or the PATH a plugin's CLI needs, so a reload ends the session and continues the
 * folder's latest one. A plugin's command runs through agy's `!` prefix, which runs a line in the local shell. A
 * resume names `--conversation`, the flag every studied agy version has; `--resume` is only an alias of it on 1.5.22.
 * agy has no marketplace to update a plugin from: the plugin's own kit updates its CLI, then copies its skills into
 * agy's plugin folder again, so the step names the plugin's program and leaves the marketplace out. By hand a person
 * only signs in; whether agy asks to trust a plugin's hooks is unproved (its declaration's `plugin.hook-trust`), so no
 * step names one.
 */
export const hostSteps: HostSteps = {
  reloadPlugins: `/exit, then ${PROGRAM} --continue in the same folder`,
  exit: '/exit',
  pluginCommand: (name) => `!${name}`,
  resume: (id) => `${PROGRAM} --conversation ${id}`,
  updatePlugin: (plugin) => `${plugin} kit update --yes, then ${plugin} setup skills --host ${declaration.id} --yes`,
  updateHost: `${PROGRAM} update`,
  byHand: () => [`sign in to Antigravity CLI when ${PROGRAM} asks at its first start`],
};
