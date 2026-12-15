import type { Env, HostSteps, HostVersion } from '../../../plugin-api/index.ts';

/** Claude Code's program, as a terminal runs it. */
const PROGRAM = 'claude';

/** Set by Claude Code 2.1.120 and later for the processes it starts, as `claude-code_2-1-300_harness`. */
export const AI_AGENT = 'AI_AGENT';

/** The running Claude Code's version as `2.1.300`, from `$AI_AGENT`; undefined when it is missing or not Claude Code's. */
export function claudeCodeVersion(env: Env): string | undefined {
  const match = /^claude-code_(\d+)-(\d+)-(\d+)(?:_|$)/.exec(env[AI_AGENT] ?? '');
  return match === null ? undefined : `${match[1]}.${match[2]}.${match[3]}`;
}

/**
 * The oldest Claude Code teamrig runs on: every hook in hooks.json uses the exec form (`args`), which Claude Code
 * added in 2.1.139. Below it the hooks never start, so only a command run by hand says so.
 */
export const CLAUDE_CODE_VERSION: HostVersion = { minimum: '2.1.139', running: claudeCodeVersion };

/**
 * Claude Code's slash commands and its `claude` program's commands. By hand, Claude Code asks a person to sign in and,
 * at a folder's first session, to trust the folder.
 */
export const hostSteps: HostSteps = {
  reloadPlugins: '/reload-plugins',
  exit: '/exit',
  pluginCommand: (name) => `/${name}`,
  resume: (id) => `${PROGRAM} --resume ${id}`,
  updatePlugin: (plugin, marketplace) => `${PROGRAM} plugin update ${plugin}@${marketplace}`,
  updateHost: `${PROGRAM} update`,
  version: CLAUDE_CODE_VERSION,
  byHand: () => [
    `sign in to Claude Code: run ${PROGRAM}, then type /login if it says you are not signed in`,
    `trust each project folder when ${PROGRAM} asks at its first session there`,
  ],
};
