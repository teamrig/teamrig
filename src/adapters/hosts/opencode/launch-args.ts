import type { SessionStart } from '../../../plugin-api/index.ts';

/** OpenCode's program as npm installs it on PATH: `opencode` on Linux and macOS, `opencode.exe` on Windows. */
export const PROGRAM = 'opencode';

/** A start OpenCode would read as another flag, refused before the program runs. */
export class OpenCodeLaunchRefusedError extends Error {
  override readonly name = 'OpenCodeLaunchRefusedError';
}

/** The resume flag with its session id; an id starting with `-` would read as a flag and is refused. */
function sessionArgs(resume: string | undefined): readonly string[] {
  if (resume === undefined) {
    return [];
  }
  if (resume.startsWith('-')) {
    throw new OpenCodeLaunchRefusedError(`the OpenCode session id to resume, ${JSON.stringify(resume)}, starts with "-" and would read as a flag; give the id OpenCode printed`);
  }
  return ['--session', resume];
}

/**
 * The `opencode` arguments that start a session as `start` says. The full-screen TUI takes `--session` and `--prompt`
 * and no flag for a model, effort, settings file or title. The model and effort are left to OpenCode: setting them
 * needs the launcher port to return an environment (`OPENCODE_CONFIG_CONTENT`), which passes arguments only today.
 * `pluginDirs` passes nothing: a start naming one is refused for OpenCode before it runs (no `pluginManifest`).
 * The launcher never passes `--auto`: that approves every permission not denied, wider than any teamrig mode.
 */
export function launchArgs(start: SessionStart): readonly string[] {
  return [...sessionArgs(start.resume), ...(start.prompt === undefined ? [] : ['--prompt', start.prompt])];
}
