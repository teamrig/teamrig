import { readFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { Env, HostSteps, HostVersion } from '../../../plugin-api/index.ts';
import { readLoadStamp } from './load-stamp.ts';
import { hostPaths } from './paths.ts';

/** The oldest OpenCode build teamrig supports: 2.5.1 carries the shell session id, the CLAUDE.md fallback and idle. */
export const OPENCODE_MINIMUM = '2.5.1';

/** The person's home folder as the run environment names it, on Windows or Unix-like shells. */
function homeOf(env: Env): string | undefined {
  const home = env['USERPROFILE'] ?? env['HOME'];
  return home !== undefined && home.trim() !== '' ? home.trim() : undefined;
}

/** Reads a stamp file's text, or undefined when the file cannot be read. */
export type StampReader = (path: string) => string | undefined;

/** The real reader: readFileSync as text, or undefined when the file cannot be read. */
function readStampFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * OpenCode's running server version from the load stamp its plugin writes at `<config>/plugins/teamrig/load-stamp.json`.
 * The hook process gets no version variable from OpenCode 2.5.1, so the stamp is the running server's own word
 * (`ctx.app.version`). A missing, unreadable, blank or newer-format stamp tells no version. `reader` is injectable so
 * specs can pass the platform and the exact expected path without touching a real file on the host OS.
 */
export function opencodeVersion(env: Env, platform: NodeJS.Platform, reader: StampReader = readStampFile): string | undefined {
  const home = homeOf(env);
  const moved = (env['OPENCODE_CONFIG_DIR'] ?? env['XDG_CONFIG_HOME'] ?? '').trim() !== '';
  if (home === undefined && !moved) {
    return undefined;
  }
  const path = platform === 'win32' ? win32 : posix;
  const file = path.join(hostPaths(env, platform).home(home ?? ''), 'plugins', 'teamrig', 'load-stamp.json');
  const text = reader(file);
  if (text === undefined) {
    return undefined;
  }
  const read = readLoadStamp(text);
  if (read.kind !== 'read') {
    return undefined;
  }
  const version = read.stamp.serverVersion.trim();
  return version === '' ? undefined : version;
}

/**
 * OpenCode 2.5.1's steps. `opencode --help` and the TUI command list confirm `/exit`, `opencode --session <id>` and
 * `opencode reload` (CLI, not an in-tab command), `opencode plugin update <target>`, and `opencode upgrade`. Reload
 * resumes this session by id, not the folder's latest, since several sessions can share a folder. The TUI has no
 * in-tab plugin command yet, and `!` runs a shell line, so `pluginCommand` names the terminal instead of pretending
 * `!name` is a plugin command.
 */
export function hostSteps(platform: NodeJS.Platform): HostSteps {
  const version: HostVersion = { minimum: OPENCODE_MINIMUM, running: (env) => opencodeVersion(env, platform, readStampFile) };
  return {
    reloadPlugins: "/exit, then opencode --session <this session's id, OPENCODE_SESSION_ID>",
    exit: '/exit',
    pluginCommand: (name) => `run ${name} in a terminal: OpenCode has no in-tab plugin command yet`,
    resume: (id) => `opencode --session ${id}`,
    updatePlugin: (plugin) => `opencode plugin update ${plugin}`,
    updateHost: 'opencode upgrade',
    version,
  };
}
