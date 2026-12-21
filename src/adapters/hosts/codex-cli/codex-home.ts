import { posix, win32 } from 'node:path';
import type { HostDeps } from '../../../plugin-api/index.ts';

/** Moves Codex's own folder (config, hooks, skills, login) away from `~/.codex`. */
export const HOME_VAR = 'CODEX_HOME';
const DEFAULT_HOME = '.codex';

/** Codex's config file, in its own folder and in a project's `.codex` folder. */
export const CODEX_CONFIG_FILE = 'config.toml';
/** The folder a project's own Codex config sits in. */
export const CODEX_PROJECT_FOLDER = '.codex';

/**
 * Codex 0.171's named profiles: `$CODEX_HOME/<name>.config.toml`, picked by `--profile <name>` and layered over
 * config.toml, so a key a profile sets beats the root's (T5361 results.md, case C).
 */
export const CODEX_PROFILE_FILE_END = `.${CODEX_CONFIG_FILE}`;

/** Whether a file name in Codex's own folder is a named profile's config. */
export function isCodexProfileFile(name: string): boolean {
  return name.length > CODEX_PROFILE_FILE_END.length && name.endsWith(CODEX_PROFILE_FILE_END);
}

/**
 * Codex's own folder for the person whose home folder is `userHome`: the folder `CODEX_HOME` names, else
 * `~/.codex`. A blank `CODEX_HOME` counts as unset, as Codex reads it.
 */
export function codexHomeOf(env: HostDeps['env'], platform: HostDeps['platform']): (userHome: string) => string {
  const path = platform === 'win32' ? win32 : posix;
  return (userHome) => {
    const moved = env[HOME_VAR]?.trim();
    return moved ? moved : path.join(userHome, DEFAULT_HOME);
  };
}
