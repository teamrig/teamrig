import type { HostSteps } from '../../../plugin-api/index.ts';
import { PROGRAM } from './launch-args.ts';

/**
 * Codex CLI's commands in a session and its `codex` program's commands. Codex loads skills and plugins only when a
 * session starts and has no reload command, so a reload ends the session and reopens the folder's latest one. A
 * plugin's command runs through Codex's `!` prefix, which runs a line in the local shell. Codex runs no hook a person
 * has not trusted in its `/hooks` view, so a newly installed plugin's hooks wait for that trust.
 */
export const hostSteps: HostSteps = {
  reloadPlugins: `/exit, then ${PROGRAM} resume --last in the same folder`,
  exit: '/exit',
  pluginCommand: (name) => `!${name}`,
  resume: (id) => `${PROGRAM} resume ${id}`,
  updatePlugin: (plugin, marketplace) => `${PROGRAM} plugin add ${plugin}@${marketplace}`,
  updateHost: `${PROGRAM} update`,
  byHand: (plugin) => [
    `sign in to Codex CLI: ${PROGRAM} login`,
    `in a ${PROGRAM} session, type /hooks and trust each of ${plugin}'s hooks`,
  ],
};
